"use client";

// Mobile-first tactical HUD: touch-drag aim anywhere (precision scales with
// zoom), right-thumb FIRE / ZOOM / HOLD BREATH / VISION, objectives, timer,
// detection & breath meters, hit markers, Bullet Cam letterbox, debrief with
// leaderboard submit + 1-tap share. Desktop: pointer-lock mouse aim,
// left-click fire, right-click / wheel zoom, Shift hold breath, V vision.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AtlasHawkEngine, HudState } from "@/game/engine";
import type { MissionDef } from "@/game/missions/missions";
import { shareScore, submitScore } from "@/game/social/leaderboard";
import type { Quality } from "@/game/types";
import ScopeOverlay from "./ScopeOverlay";
import { Crosshair, DamageLayer, RadioPanel, StatusPanel } from "./CombatHUD";
import type { RadioState, Teammate } from "@/game/ai/teammate";
import { WEAPON_LABEL } from "@/game/weapons/guns";

const VISION_AR = { optical: "عادي", thermal: "حراري", night: "ليلي" } as const;
const glass = "bg-black/50 backdrop-blur-md border border-white/10";

interface Props {
  engine: AtlasHawkEngine | null;
  hud: HudState | null;
  mission: MissionDef;
  nickname: string;
  city: string;
  size: { w: number; h: number };
  muted: boolean;
  radio: RadioState | null;
  teammate: Teammate | null;
  onMute: (m: boolean) => void;
  onExit: () => void;
  onRetry: () => void;
  onNext: (() => void) | null;
}

function HoldButton({ onChange, className, children, label }: { onChange: (d: boolean) => void; className: string; children: ReactNode; label: string }) {
  const [down, setDown] = useState(false);
  const set = (v: boolean) => {
    setDown(v);
    onChange(v);
  };
  return (
    <button
      aria-label={label}
      className={`${className} ${down ? "scale-95 brightness-125" : ""} touch-none select-none transition-transform`}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        set(true);
      }}
      onPointerUp={() => set(false)}
      onPointerCancel={() => set(false)}
      onLostPointerCapture={() => set(false)}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

function TapButton({ onTap, className, children, label }: { onTap: () => void; className: string; children: ReactNode; label: string }) {
  return (
    <button
      aria-label={label}
      className={`${className} touch-none select-none active:scale-95`}
      onPointerDown={(e) => {
        e.stopPropagation();
        e.preventDefault();
        onTap();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export default function GameHUD({ engine, hud, mission, nickname, city, size, muted, radio, teammate, onMute, onExit, onRetry, onNext }: Props) {
  const aimRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const lastToast = useRef(0);
  const [marker, setMarker] = useState<HudState["hitMarker"]>(null);
  const lastMarker = useRef(0);
  const [submitted, setSubmitted] = useState<string | null>(null);
  const [name, setName] = useState(nickname);
  const [shareMsg, setShareMsg] = useState<string | null>(null);

  useEffect(() => {
    if (hud?.toast && hud.toast.id !== lastToast.current) {
      lastToast.current = hud.toast.id;
      setToast(hud.toast.text);
    } else if (!hud?.toast) setToast(null);
    if (hud?.hitMarker && hud.hitMarker.id !== lastMarker.current) {
      lastMarker.current = hud.hitMarker.id;
      setMarker(hud.hitMarker);
    } else if (!hud?.hitMarker) setMarker(null);
  }, [hud?.toast, hud?.hitMarker]);

  // desktop: pointer-lock mouse aim + keys
  useEffect(() => {
    if (!engine) return;
    const onMove = (e: MouseEvent) => {
      if (document.pointerLockElement === aimRef.current) engine.aim(e.movementX, e.movementY);
    };
    const onKey = (e: KeyboardEvent, down: boolean) => {
      if (e.target instanceof HTMLInputElement) return;
      const k = e.key.toLowerCase();
      if (k === "shift") engine.holdBreath(down);
      if (!down || e.repeat) return;
      if (k === "v") engine.cycleVision();
      if (k === "z" || k === "e") engine.cycleZoom(1);
      if (k === "q") engine.cycleZoom(-1);
      if (k === "f" || k === " ") engine.fire();
      if (k === "r") engine.reload();
      if (k === "x") engine.switchWeapon();
      if (k === "1") engine.switchWeapon("sniper");
      if (k === "2") engine.switchWeapon("ar");
      if (k === "3") engine.switchWeapon("smg");
      if (k === "c") engine.toggleCover();
      if (k === "g") engine.advance();
      if (k === "t") teammate?.action("mark_targets");
      if (k === "y") teammate?.action("engage_target");
      if (k === "u") teammate?.action("resupply");
      if (k === "m") teammate?.setMic(!(radio?.mic ?? true));
    };
    const mup = (e: MouseEvent) => {
      if (e.button === 0) engine.trigger(false);
    };
    const kd = (e: KeyboardEvent) => onKey(e, true);
    const ku = (e: KeyboardEvent) => onKey(e, false);
    const wheel = (e: WheelEvent) => engine.cycleZoom(e.deltaY < 0 ? 1 : -1);
    const el = aimRef.current;
    document.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", mup);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    el?.addEventListener("wheel", wheel, { passive: true });
    return () => {
      document.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", mup);
      window.removeEventListener("keydown", kd);
      window.removeEventListener("keyup", ku);
      el?.removeEventListener("wheel", wheel);
      if (document.pointerLockElement) document.exitPointerLock();
    };
  }, [engine, teammate, radio?.mic]);

  useEffect(() => {
    if (hud && hud.phase !== "playing" && document.pointerLockElement) document.exitPointerLock();
  }, [hud]);

  if (!hud) return null;
  const playing = hud.phase === "playing";
  const acc = hud.shots ? Math.round((hud.hits / hud.shots) * 100) : 0;

  const share = async () => {
    const text = `🎯 Atlas Hawk: Sniper 2026 — ${mission.titleAr}\nأطول طلقة ${hud.longest}m · دقة ${acc}% · سكور ${hud.score}\nواش تقدر تغلبني؟ 🇲🇦`;
    const r = await shareScore(text, typeof window !== "undefined" ? window.location.origin : "");
    setShareMsg(r === "copied" ? "تنسخ ✓ — لصقو فتيك توك ولا واتساب" : r === "failed" ? "ما خدمش" : "✓");
  };

  return (
    <div className="absolute inset-0 select-none text-white" style={{ padding: "env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)" }}>
      {/* aim surface */}
      <div
        ref={aimRef}
        className="absolute inset-0 touch-none"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          if (!engine || !playing) return;
          if (e.pointerType === "mouse") {
            if (e.button === 2) engine.cycleZoom(1);
            else if (document.pointerLockElement !== aimRef.current) {
              const req = aimRef.current?.requestPointerLock() as unknown as Promise<void> | undefined;
              req?.catch?.(() => undefined);
              drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
            } else engine.trigger(true);
            return;
          }
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!engine || !d || d.id !== e.pointerId || document.pointerLockElement === aimRef.current) return;
          engine.aim(e.clientX - d.x, e.clientY - d.y);
          d.x = e.clientX;
          d.y = e.clientY;
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      />

      {hud.scoped && !hud.bulletCam && <ScopeOverlay hud={hud} width={size.w} height={size.h} />}
      {!hud.scoped && !hud.bulletCam && playing && <Crosshair hud={hud} />}
      {!hud.bulletCam && <DamageLayer hud={hud} size={size} />}

      {/* bullet cam letterbox */}
      {/* 2.39:1 anamorphic letterbox slides in during Bullet Cam */}
      <div className="pointer-events-none absolute inset-0">
        {(() => {
          const bar = Math.max(0, (size.h - size.w / 2.39) / 2);
          const shown = hud.bulletCam;
          return (
            <>
              <div className="absolute inset-x-0 top-0 bg-black transition-transform duration-500 ease-out" style={{ height: bar, transform: `translateY(${shown ? 0 : -bar - 2}px)` }} />
              <div className="absolute inset-x-0 bottom-0 bg-black transition-transform duration-500 ease-out" style={{ height: bar, transform: `translateY(${shown ? 0 : bar + 2}px)` }} />
              {shown && (
                <div className="absolute left-1/2 -translate-x-1/2 text-xs font-black tracking-[0.4em] text-amber-300/90" style={{ bottom: Math.max(8, bar - 26) }}>
                  BULLET CAM · 0.12x
                </div>
              )}
            </>
          );
        })()}
      </div>

      {/* thunder masking indicator */}
      {hud.thunderMask && playing && (
        <div className="pointer-events-none absolute left-1/2 top-16 -translate-x-1/2 rounded-full bg-sky-400/25 px-3 py-1 text-sm font-black text-sky-200">⚡ رعد — الطلقة مخفية</div>
      )}

      {/* top-left: mission & objectives */}
      {!hud.bulletCam && (
        <div className="pointer-events-none absolute left-2 top-2 max-w-[48vw] sm:left-3 sm:top-3">
          <div className={`${glass} rounded-xl px-3 py-2`}>
            <div className="flex items-center justify-between gap-3">
              <div className="truncate text-sm font-black text-amber-300">{mission.titleAr}</div>
              <div className={`text-lg font-black tabular-nums ${hud.timeLeft < 20 ? "animate-pulse text-red-400" : ""}`}>⏱ {fmt(hud.timeLeft)}</div>
            </div>
            <ul className="mt-1 space-y-0.5 text-xs sm:text-sm">
              {hud.objectives.map((o) => (
                <li key={o.id} className={`flex items-center justify-between gap-2 ${o.state === "done" ? "text-emerald-300" : o.state === "failed" ? "text-red-400 line-through" : ""}`}>
                  <span>{o.state === "done" ? "✔" : o.state === "failed" ? "✖" : "◆"} {o.label}</span>
                  {o.progress && <span className="tabular-nums opacity-80">{o.progress}</span>}
                </li>
              ))}
            </ul>
            {hud.detection > 0.01 && (
              <div className="mt-1.5">
                <div className="flex justify-between text-[10px] font-bold text-red-300">
                  <span>⚠ الكشف</span>
                  <span>{Math.round(hud.detection * 100)}%</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                  <div className="h-full bg-red-500" style={{ width: `${hud.detection * 100}%` }} />
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* top-right: score, fps, quality, exit */}
      {!hud.bulletCam && (
        <div className="absolute right-2 top-2 flex flex-col items-end gap-1.5 sm:right-3 sm:top-3">
          <div className={`${glass} rounded-xl px-3 py-1 text-right`}>
            <div className="text-lg font-black tabular-nums text-amber-300">{hud.score.toLocaleString("fr-FR")}</div>
            <div className="text-[10px] tabular-nums opacity-80">
              🎯 {hud.kills} · 💀 {hud.headshots} · 📏 {hud.longest}m {hud.stealth ? "· 👻" : ""}
            </div>
          </div>
          <div className={`${glass} flex items-center gap-1 rounded-xl p-1 text-[10px] font-bold`}>
            <span className={`px-1 tabular-nums ${hud.fps < 45 ? "text-red-400" : "text-lime-300"}`}>{hud.fps} FPS</span>
            <span className="px-1 tabular-nums opacity-60">{hud.drawCalls} DC</span>
            {(["Ultra", "High", "Medium"] as Quality[]).map((q) => (
              <TapButton key={q} label={q} onTap={() => engine?.setQuality(q)} className={`rounded px-1.5 py-0.5 ${hud.quality === q ? "bg-amber-400 text-black" : "bg-white/10"}`}>
                {q}
              </TapButton>
            ))}
          </div>
          <div className="flex gap-1">
            <TapButton label="mute" onTap={() => onMute(!muted)} className={`${glass} h-9 w-9 rounded-full`}>
              {muted ? "🔇" : "🔊"}
            </TapButton>
            <TapButton label="exit" onTap={onExit} className={`${glass} h-9 w-9 rounded-full`}>
              ✕
            </TapButton>
          </div>
        </div>
      )}

      {/* toast & hit marker */}
      {toast && !hud.bulletCam && (
        <div className="pointer-events-none absolute left-1/2 top-[22%] -translate-x-1/2">
          <div dir="auto" className={`${glass} hawk-pop rounded-2xl px-4 py-2 text-center text-sm font-bold sm:text-base`}>
            {toast}
          </div>
        </div>
      )}
      {marker && (
        <div className="pointer-events-none absolute left-1/2 top-[58%] -translate-x-1/2 text-center">
          <div className={`hawk-pop text-2xl font-black ${marker.headshot ? "text-red-400" : "text-amber-200"} drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]`}>
            {marker.headshot ? "💀 HEADSHOT · فالراس" : marker.kill ? "✔ HIT" : "✕ تقاس"}
          </div>
          <div className="text-sm font-bold tabular-nums">{marker.distance} m</div>
        </div>
      )}

      {/* bottom-left: squad radio, health / ammo, breath & heart */}
      {playing && !hud.bulletCam && (
        <div dir="ltr" className="pointer-events-none absolute bottom-3 left-3 flex flex-col items-start gap-1.5">
          <RadioPanel radio={radio} teammate={teammate} hud={hud} />
          <div className="w-40 sm:w-52">
            <StatusPanel hud={hud} />
          </div>
        </div>
      )}
      {playing && !hud.bulletCam && hud.weapon === "sniper" && (
        <div className="pointer-events-none absolute bottom-3 left-[calc(10rem+1.25rem)] w-40 sm:left-[calc(13rem+1.25rem)] sm:w-52">
          <div className={`${glass} rounded-xl px-3 py-2`}>
            <div className="flex items-center justify-between text-[11px] font-bold">
              <span>🫁 النفس</span>
              <span className={`tabular-nums ${hud.holding ? "text-sky-300" : ""}`}>❤️ {hud.heartRate}</span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/15">
              <div className={`h-full ${hud.breath < 0.25 ? "bg-red-500" : "bg-sky-400"}`} style={{ width: `${hud.breath * 100}%` }} />
            </div>
            <div className="mt-1 text-[10px] opacity-70">
              {hud.zoom}x · {VISION_AR[hud.vision]} · {hud.bolting ? "🔄 Bolt…" : "✅ جاهز"}
            </div>
          </div>
        </div>
      )}

      {/* right-thumb controls */}
      {playing && !hud.bulletCam && (
        <div className="absolute bottom-3 right-3 flex items-end gap-2">
          {hud.mode === "assault" && (
            <div className="flex flex-col gap-2">
              <TapButton
                label="advance"
                onTap={() => engine?.advance()}
                className={`h-14 w-20 rounded-2xl border text-xs font-black ${hud.canAdvance ? "animate-pulse border-emerald-200/70 bg-emerald-600/85" : "border-white/10 bg-black/50 opacity-50"}`}
              >
                🏃 تقدّم
                <span className="block text-[9px] opacity-80">{hud.canAdvance ? "GO" : `${hud.zoneLeft} باقي`}</span>
              </TapButton>
              <TapButton label="cover" onTap={() => engine?.toggleCover()} className={`h-16 w-20 rounded-2xl border text-xs font-black ${hud.inCover ? "border-sky-200/60 bg-sky-600/80" : "border-white/10 bg-black/50"}`}>
                🛡 تخبّى
                <span className="block text-[9px] opacity-80">COVER</span>
              </TapButton>
            </div>
          )}
          <div className="flex flex-col gap-2">
            {hud.weapons.length > 1 && (
              <TapButton label="switch weapon" onTap={() => engine?.switchWeapon()} className={`${glass} h-12 w-20 rounded-2xl text-xs font-black`}>
                🔁 {WEAPON_LABEL[hud.weapon].icon}
                <span className="block text-[9px] opacity-70">{WEAPON_LABEL[hud.weapons[(hud.weapons.indexOf(hud.weapon) + 1) % hud.weapons.length]].fr}</span>
              </TapButton>
            )}
            <TapButton label="vision" onTap={() => engine?.cycleVision()} className={`${glass} h-12 w-20 rounded-2xl text-xs font-black ${hud.visions.length < 2 ? "opacity-40" : ""}`}>
              👁 {VISION_AR[hud.vision]}
              <span className="block text-[9px] opacity-70">VISION</span>
            </TapButton>
            {hud.weapon === "sniper" ? (
              <HoldButton label="hold breath" onChange={(d) => engine?.holdBreath(d)} className={`h-14 w-20 rounded-2xl border border-sky-200/40 text-xs font-black ${hud.holding ? "bg-sky-500/80" : "bg-sky-700/60"}`}>
                🫁 كتم النفس
                <span className="block text-[9px] opacity-80">HOLD · 0.45x</span>
              </HoldButton>
            ) : (
              <TapButton label="reload" onTap={() => engine?.reload()} className={`h-14 w-20 rounded-2xl border border-amber-200/40 text-xs font-black ${hud.reloading ? "bg-amber-500/80" : "bg-amber-700/60"}`}>
                ⟳ عمّر
                <span className="block text-[9px] opacity-80">RELOAD</span>
              </TapButton>
            )}
          </div>
          <div className="flex flex-col items-center gap-2">
            <TapButton label="zoom" onTap={() => engine?.cycleZoom(1)} className={`${glass} h-14 w-20 rounded-2xl text-sm font-black ${hud.weapon !== "sniper" && hud.ads ? "bg-red-600/70" : ""}`}>
              {hud.weapon === "sniper" ? `🔭 ${hud.zoom}x` : "🎯 ADS"}
              <span className="block text-[9px] opacity-70">{hud.weapon === "sniper" ? "ZOOM" : `${hud.zoom}x`}</span>
            </TapButton>
            <HoldButton
              label="fire"
              onChange={(d) => engine?.trigger(d)}
              className={`h-24 w-24 rounded-full border-4 text-lg font-black shadow-[0_0_30px_rgba(220,38,38,0.6)] ${hud.bolting || hud.reloading ? "border-white/20 bg-red-900/60" : "border-red-200/60 bg-red-600/85"}`}
            >
              إطلاق
              <span className="block text-[10px] tracking-widest">{hud.weapon === "sniper" ? "FIRE" : "AUTO"}</span>
            </HoldButton>
          </div>
        </div>
      )}

      {/* debrief */}
      {!playing && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className={`${glass} hawk-pop w-full max-w-md rounded-3xl p-5 text-center`}>
            <div className={`text-3xl font-black ${hud.phase === "success" ? "text-emerald-300" : "text-red-400"}`}>
              {hud.phase === "success" ? "✔ المهمة نجحات" : "✖ المهمة فشلات"}
            </div>
            {hud.failReason && <div className="mt-1 text-sm text-white/80">{hud.failReason}</div>}
            <div className="mt-4 grid grid-cols-3 gap-2 text-sm">
              {[
                ["السكور", hud.score.toLocaleString("fr-FR")],
                ["أطول طلقة", `${hud.longest} m`],
                ["الدقة", `${acc}%`],
                ["قتلى", String(hud.kills)],
                ["فالراس", String(hud.headshots)],
                ["تخفي", hud.stealth ? "100% 👻" : "—"],
              ].map(([k, v]) => (
                <div key={k} className="rounded-xl bg-white/5 p-2">
                  <div className="text-[11px] opacity-70">{k}</div>
                  <div className="text-lg font-black tabular-nums">{v}</div>
                </div>
              ))}
            </div>
            <div className="mt-3 text-xl font-black text-amber-300">+{hud.earned.toLocaleString("fr-FR")} DH</div>
            <div className="mt-3 flex gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="سميتك · Pseudo"
                maxLength={24}
                className="min-w-0 flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm outline-none"
              />
              <button
                disabled={!!submitted}
                onClick={async () => {
                  const src = await submitScore({ nickname: name, city, country: "MA", longest: hud.longest, accuracy: acc, score: hud.score, mission: mission.id });
                  setSubmitted(src === "supabase" ? "✓ ترتيب وطني" : "✓ محلي");
                }}
                className="rounded-xl bg-amber-500 px-3 py-2 text-sm font-black text-black disabled:opacity-60"
              >
                {submitted ?? "🏆 سجّل"}
              </button>
            </div>
            <button onClick={share} className="mt-2 w-full rounded-xl bg-emerald-600 py-2 font-black">
              📲 بارطاجي اللقطة {shareMsg ? `· ${shareMsg}` : ""}
            </button>
            <div className="mt-2 grid grid-cols-3 gap-2">
              <button onClick={onRetry} className="rounded-xl bg-white/10 py-2 text-sm font-bold">
                ↻ عاود
              </button>
              <button onClick={onExit} className="rounded-xl bg-white/10 py-2 text-sm font-bold">
                القائمة
              </button>
              <button disabled={!onNext || hud.phase !== "success"} onClick={() => onNext?.()} className="rounded-xl bg-red-600 py-2 text-sm font-black disabled:opacity-40">
                التالي ←
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
