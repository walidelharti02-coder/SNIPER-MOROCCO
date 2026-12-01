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
import ScopeOverlay from "./ScopeOverlay";
import { Crosshair, DamageLayer, RadioPanel, StatusPanel } from "./CombatHUD";
import type { RadioState, Teammate } from "@/game/ai/teammate";
import { WEAPON_LABEL } from "@/game/weapons/guns";
import { BreathArc, Compass, frost, Icon, RoundButton } from "./HudKit";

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
      {hud.scoped && !hud.bulletCam && playing && (
        <div className="absolute left-5 top-1/2 flex -translate-y-1/2 flex-col items-center gap-2 text-white/85" dir="ltr">
          <TapButton label="zoom in" onTap={() => engine?.cycleZoom(1)} className="h-9 w-9 text-3xl font-light leading-none">
            +
          </TapButton>
          <div className="relative h-44 w-1.5 rounded-full bg-white/25">
            <div
              className="absolute left-1/2 h-5 w-5 -translate-x-1/2 translate-y-1/2 rounded-md border border-white/60 bg-white/70 shadow"
              style={{ bottom: `${(Math.max(0, hud.zooms.indexOf(hud.zoom)) / Math.max(1, hud.zooms.length - 1)) * 100}%` }}
            />
          </div>
          <TapButton label="zoom out" onTap={() => engine?.cycleZoom(-1)} className="h-9 w-9 text-3xl font-light leading-none">
            −
          </TapButton>
        </div>
      )}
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
                <div className="absolute inset-x-0" style={{ top: bar, bottom: bar }} dir="ltr">
                  {/* camera frame: corner brackets, bullet icon, compass ticks, range + result */}
                  {[
                    "left-4 top-4 border-l-2 border-t-2",
                    "right-4 top-4 border-r-2 border-t-2",
                    "left-4 bottom-4 border-b-2 border-l-2",
                    "right-4 bottom-4 border-b-2 border-r-2",
                  ].map((c) => (
                    <div key={c} className={`absolute h-[18%] w-[9%] border-white/45 ${c}`} />
                  ))}
                  <svg className="absolute left-8 top-8 opacity-80" width="54" height="16" viewBox="0 0 54 16">
                    <rect x="2" y="3" width="34" height="10" rx="1.5" fill="none" stroke="white" strokeWidth="1.5" />
                    <path d="M36 3h6c6 0 10 3 10 5s-4 5-10 5h-6z" fill="white" />
                  </svg>
                  <div className="absolute left-1/2 top-6 flex -translate-x-1/2 items-end gap-[7px] opacity-70">
                    {Array.from({ length: 31 }, (_, i) => (
                      <div key={i} className="w-px bg-white" style={{ height: i === 15 ? 12 : i % 5 === 0 ? 8 : 4 }} />
                    ))}
                  </div>
                  <div className="absolute left-1/2 top-2 -translate-x-1/2 text-[10px] text-white/80">▼</div>
                  {hud.bulletInfo && (
                    <div className="absolute right-10 top-8 text-2xl font-semibold tracking-wide text-white/90 drop-shadow-[0_2px_4px_black]" dir="rtl">
                      {hud.bulletInfo.label} · <span dir="ltr">{hud.bulletInfo.distance} m</span>
                    </div>
                  )}
                  <div className="absolute bottom-6 left-1/2 -translate-x-1/2 text-3xl font-semibold tracking-[0.12em] text-white/85 drop-shadow-[0_2px_6px_black]">BULLET CAM · 0.12x</div>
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

      {/* top-left: pause + mission chip with compass, objectives below */}
      {!hud.bulletCam && (
        <div className="absolute left-2 top-2 flex max-w-[52vw] flex-col items-start gap-1.5 sm:left-3 sm:top-3" dir="ltr">
          <div className="flex items-center gap-1.5">
            <button aria-label="pause" onPointerDown={(e) => (e.stopPropagation(), onExit())} className={`${frost} flex h-10 w-10 items-center justify-center rounded-lg`}>
              <Icon.pause />
            </button>
            <div className={`${frost} flex h-10 items-center gap-2 rounded-lg pl-2 pr-3`}>
              <Compass heading={hud.heading} />
              <div dir="rtl" className="truncate text-[15px] font-bold leading-none">
                {mission.titleAr.replace(" — ", " - ")}
              </div>
            </div>
            <div className={`${frost} flex h-10 items-center rounded-lg px-2.5 text-[15px] font-black tabular-nums ${hud.timeLeft < 20 ? "animate-pulse text-red-400" : ""}`}>{fmt(hud.timeLeft)}</div>
          </div>
          <ul dir="rtl" className="pointer-events-none space-y-0.5 rounded-lg bg-black/25 px-2.5 py-1.5 text-[11px] font-semibold backdrop-blur-sm sm:text-xs">
            {hud.objectives.map((o) => (
              <li key={o.id} className={`flex items-center justify-between gap-3 ${o.state === "done" ? "text-emerald-300" : o.state === "failed" ? "text-red-400 line-through" : "text-white/90"}`}>
                <span>
                  {o.state === "done" ? "✔" : o.state === "failed" ? "✖" : "◇"} {o.label}
                </span>
                {o.progress && <span className="tabular-nums opacity-75">{o.progress}</span>}
              </li>
            ))}
            {hud.detection > 0.01 && (
              <li className="pt-0.5">
                <div className="flex justify-between text-[10px] font-bold text-red-300">
                  <span>⚠ الكشف</span>
                  <span>{Math.round(hud.detection * 100)}%</span>
                </div>
                <div className="h-1 overflow-hidden rounded-full bg-white/15">
                  <div className="h-full bg-red-500" style={{ width: `${hud.detection * 100}%` }} />
                </div>
              </li>
            )}
          </ul>
        </div>
      )}

      {/* top-right: perf readout (tap = quality), score, sound */}
      {!hud.bulletCam && (
        <div className="absolute right-2 top-2 flex flex-col items-end gap-1 sm:right-3 sm:top-3" dir="ltr">
          <div className="flex items-center gap-1.5">
            <TapButton
              label="quality"
              onTap={() => engine?.setQuality(hud.quality === "Ultra" ? "High" : hud.quality === "High" ? "Medium" : "Ultra")}
              className="rounded-md px-1.5 py-0.5 text-[13px] font-semibold tabular-nums text-white/75 drop-shadow-[0_1px_2px_black]"
            >
              DC: {hud.drawCalls} | <span className={hud.fps < 45 ? "text-red-300" : ""}>{hud.fps} FPS</span> <span className="rounded bg-white/15 px-1.5 text-white">{hud.quality}</span>
            </TapButton>
            <TapButton label="mute" onTap={() => onMute(!muted)} className={`${frost} flex h-8 w-8 items-center justify-center rounded-lg`}>
              <Icon.sound muted={muted} />
            </TapButton>
          </div>
          <div className="text-right text-[11px] font-bold tabular-nums text-white/80 drop-shadow-[0_1px_2px_black]">
            <span className="text-amber-300">{hud.score.toLocaleString("fr-FR")}</span> · 🎯 {hud.kills} · 💀 {hud.headshots} · {hud.longest}m {hud.stealth ? "· 👻" : ""}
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

      {/* bottom-left: squad radio, health (assault), breath arc (sniper) */}
      {playing && !hud.bulletCam && (
        <div dir="ltr" className="pointer-events-none absolute bottom-3 left-3 flex flex-col items-start gap-1.5">
          <RadioPanel radio={radio} teammate={teammate} hud={hud} />
          {hud.mode === "assault" && (
            <div className="w-40 sm:w-52">
              <StatusPanel hud={hud} />
            </div>
          )}
          {hud.weapon === "sniper" && <BreathArc value={hud.breath} holding={hud.holding} heart={hud.heartRate} />}
        </div>
      )}

      {/* right-thumb controls: round icon buttons */}
      {playing && !hud.bulletCam && (
        <div className="absolute bottom-3 right-3 flex items-end gap-2.5" dir="ltr">
          {hud.mode === "assault" && (
            <div className="flex flex-col items-center gap-2.5">
              <RoundButton label="advance" size={54} tone={hud.canAdvance ? "green" : "glass"} onPointerDown={(e) => (e.stopPropagation(), engine?.advance())}>
                <Icon.run />
                <span className="text-[9px] font-black">{hud.canAdvance ? "تقدّم" : `${hud.zoneLeft} باقي`}</span>
              </RoundButton>
              <RoundButton label="cover" size={54} active={hud.inCover} onPointerDown={(e) => (e.stopPropagation(), engine?.toggleCover())}>
                <Icon.kneel />
                <span className="text-[9px] font-black">تخبّى</span>
              </RoundButton>
            </div>
          )}
          <div className="flex flex-col items-center gap-2.5">
            {hud.weapons.length > 1 && (
              <RoundButton label="switch weapon" size={54} onPointerDown={(e) => (e.stopPropagation(), engine?.switchWeapon())}>
                <Icon.rifle size={28} />
                <span className="text-[8px] font-black">{WEAPON_LABEL[hud.weapons[(hud.weapons.indexOf(hud.weapon) + 1) % hud.weapons.length]].fr}</span>
              </RoundButton>
            )}
            <RoundButton label="vision" size={54} active={hud.vision !== "optical"} onPointerDown={(e) => (e.stopPropagation(), engine?.cycleVision())}>
              {hud.vision === "night" ? <Icon.moon /> : <Icon.eye />}
              <span className="text-[9px] font-black">{VISION_AR[hud.vision]}</span>
            </RoundButton>
            {hud.weapon === "sniper" ? (
              <HoldButton label="hold breath" onChange={(d) => engine?.holdBreath(d)} className={`flex h-[58px] w-[58px] flex-col items-center justify-center rounded-full border ${hud.holding ? "border-sky-200/70 bg-sky-500/70" : `${frost}`}`}>
                <Icon.lungs />
                <span className="text-[9px] font-black">كتم النفس</span>
              </HoldButton>
            ) : (
              <RoundButton label="reload" size={58} tone={hud.reloading ? "amber" : "glass"} onPointerDown={(e) => (e.stopPropagation(), engine?.reload())}>
                <Icon.reload />
                <span className="text-[9px] font-black">عمّر</span>
              </RoundButton>
            )}
          </div>
          <div className="flex flex-col items-center gap-2.5">
            <RoundButton label="zoom" size={58} active={hud.weapon !== "sniper" && hud.ads} onPointerDown={(e) => (e.stopPropagation(), engine?.cycleZoom(1))}>
              {hud.weapon === "sniper" ? <span className="text-xl font-semibold tabular-nums">{hud.zoom}x</span> : <Icon.crosshair />}
            </RoundButton>
            <div className="flex items-end gap-2">
              {hud.ammo && (
                <div className="mb-1 text-right drop-shadow-[0_1px_3px_black]">
                  <div className="text-2xl font-semibold leading-none tabular-nums">
                    <span className={hud.ammo.mag <= Math.ceil(hud.ammo.size * 0.2) ? "text-red-300" : ""}>{hud.reloading ? "⟳" : hud.ammo.mag}</span>
                    <span className="text-base text-white/70"> / {hud.ammo.reserve}</span>
                  </div>
                  <div className="text-[11px] font-semibold text-amber-300/90">{hud.caliber}</div>
                </div>
              )}
              <HoldButton
                label="fire"
                onChange={(d) => engine?.trigger(d)}
                className={`flex h-[92px] w-[92px] flex-col items-center justify-center rounded-full border-2 ${hud.bolting || hud.reloading ? "border-white/25 bg-[#5a1512]/75" : "border-[#ffb0a8]/70 bg-[#c0281f]/80 shadow-[0_0_30px_rgba(220,38,38,0.55)]"}`}
              >
                <Icon.bullet size={34} />
                <span className="text-sm font-black">إطلاق</span>
              </HoldButton>
            </div>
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
