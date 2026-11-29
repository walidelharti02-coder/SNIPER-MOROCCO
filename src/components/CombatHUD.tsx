"use client";

// Assault-layer HUD: CoD-style crosshair + hit ticks, damage vignette with
// direction arc, teammate target pings, health / ammo panel and the
// "صقر 2" squad radio (Gemini Live subtitles, mic, quick orders).

import type { HudState } from "@/game/engine";
import type { RadioState, Teammate } from "@/game/ai/teammate";
import { TEAMMATE_CALLSIGN } from "@/game/ai/teamBrain";
import { GUNS, WEAPON_LABEL } from "@/game/weapons/guns";

const glass = "bg-black/50 backdrop-blur-md border border-white/10";

export function Crosshair({ hud }: { hud: HudState }) {
  const gun = hud.weapon !== "sniper";
  const tick = hud.hitTick;
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
      {gun ? (
        hud.ads ? (
          <div className="h-1.5 w-1.5 rounded-full bg-red-500 shadow-[0_0_6px_rgba(255,40,40,0.9)]" />
        ) : (
          <div className="relative h-10 w-10">
            {[0, 90, 180, 270].map((r) => (
              <div key={r} className="absolute left-1/2 top-1/2 h-[2px] w-3 bg-white/85 shadow-[0_0_2px_black]" style={{ transform: `translate(-50%,-50%) rotate(${r}deg) translateX(11px)` }} />
            ))}
            <div className="absolute left-1/2 top-1/2 h-[3px] w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/80" />
          </div>
        )
      ) : (
        <>
          <div className="h-6 w-6 rounded-full border border-white/70" />
          <div className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500" />
        </>
      )}
      {tick && (
        <div key={tick.id} className="absolute left-1/2 top-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2">
          {[45, 135, 225, 315].map((r) => (
            <div key={r} className={`absolute left-1/2 top-1/2 h-[2px] w-2.5 ${tick.kill ? "bg-red-500" : tick.head ? "bg-amber-300" : "bg-white"}`} style={{ transform: `translate(-50%,-50%) rotate(${r}deg) translateX(9px)` }} />
          ))}
        </div>
      )}
    </div>
  );
}

export function DamageLayer({ hud, size }: { hud: HudState; size: { w: number; h: number } }) {
  const low = hud.mode === "assault" && hud.health < 40;
  const a = Math.max(hud.damage * 0.8, low ? (1 - hud.health / 40) * 0.55 : 0);
  return (
    <>
      {a > 0.01 && (
        <div
          className={`pointer-events-none absolute inset-0 ${low ? "animate-pulse" : ""}`}
          style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(150,0,0,${a}) 100%)` }}
        />
      )}
      {hud.damageDir !== null && (
        <div className="pointer-events-none absolute left-1/2 top-1/2" style={{ transform: `rotate(${hud.damageDir}rad)`, opacity: Math.min(1, hud.damage * 1.6) }}>
          <div className="absolute -translate-x-1/2 rounded-full" style={{ top: -Math.min(size.w, size.h) * 0.3, width: 110, height: 10, background: "radial-gradient(ellipse at center, rgba(255,40,30,0.95), rgba(255,0,0,0))" }} />
        </div>
      )}
      {hud.marks.map((m, i) => (
        <div key={i} className="pointer-events-none absolute -translate-x-1/2 -translate-y-full text-center" style={{ left: m.x, top: m.y }}>
          <div className={`mx-auto h-3 w-3 rotate-45 border-2 ${m.alerted ? "border-red-500 bg-red-500/40" : "border-amber-300 bg-amber-300/30"}`} />
          <div className="text-[10px] font-black tabular-nums text-white drop-shadow-[0_1px_2px_black]">{m.d}m</div>
        </div>
      ))}
    </>
  );
}

export function StatusPanel({ hud }: { hud: HudState }) {
  const lbl = WEAPON_LABEL[hud.weapon];
  const g = hud.weapon === "sniper" ? null : GUNS[hud.weapon];
  return (
    <div className={`${glass} rounded-xl px-3 py-2`}>
      {hud.mode === "assault" && (
        <>
          <div className="flex items-center justify-between text-[11px] font-bold">
            <span>❤️ الصحة</span>
            <span className={`tabular-nums ${hud.health < 35 ? "text-red-400" : ""}`}>{hud.health}</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/15">
            <div className={`h-full transition-[width] ${hud.health < 35 ? "bg-red-500" : "bg-emerald-400"}`} style={{ width: `${hud.health}%` }} />
          </div>
        </>
      )}
      <div className="mt-1 flex items-end justify-between gap-2">
        <div className="text-[10px] leading-tight opacity-80">
          {lbl.icon} {g ? g.name : lbl.fr}
          <div className="opacity-70">{hud.inCover ? "🛡 مخبّي" : hud.moving ? "🏃 كيتقدم" : hud.ads ? "🎯 ADS" : ""}</div>
        </div>
        {hud.ammo ? (
          <div className="text-right font-black tabular-nums">
            <span className={`text-2xl ${hud.ammo.mag <= hud.ammo.size * 0.2 ? "text-red-400" : ""}`}>{hud.reloading ? "⟳" : hud.ammo.mag}</span>
            <span className="text-xs opacity-70"> / {hud.ammo.reserve}</span>
          </div>
        ) : null}
      </div>
      {hud.mode === "assault" && (
        <div className="mt-1 flex gap-1">
          {Array.from({ length: hud.positions }, (_, i) => (
            <span key={i} className={`h-1.5 flex-1 rounded-full ${i < hud.position ? "bg-emerald-400" : i === hud.position ? "bg-amber-300" : "bg-white/15"}`} />
          ))}
        </div>
      )}
    </div>
  );
}

export function RadioPanel({ radio, teammate, hud }: { radio: RadioState | null; teammate: Teammate | null; hud: HudState }) {
  if (!radio) return null;
  const chip =
    radio.status === "live" ? "bg-emerald-500 text-black" : radio.status === "connecting" ? "bg-amber-400 text-black animate-pulse" : radio.status === "error" ? "bg-red-600" : "bg-white/15";
  const chipText = radio.status === "live" ? "GEMINI LIVE" : radio.status === "connecting" ? "…" : radio.status === "error" ? "ERROR" : "RADIO";
  return (
    <div className="pointer-events-auto w-[min(92vw,340px)]">
      <div className={`${glass} rounded-xl px-2.5 py-1.5`}>
        <div className="flex items-center gap-1.5 text-[10px] font-black">
          <span className={`rounded px-1.5 py-0.5 ${chip}`}>{chipText}</span>
          <span className="text-sky-300">📻 {TEAMMATE_CALLSIGN}</span>
          {radio.speaking && <span className="animate-pulse text-emerald-300">● كيهضر</span>}
          <span className="flex-1" />
          {radio.status === "live" && (
            <button
              onPointerDown={(e) => {
                e.stopPropagation();
                teammate?.setMic(!radio.mic);
              }}
              className={`relative rounded-full px-2 py-0.5 ${radio.mic ? "bg-emerald-600/80" : "bg-white/15"}`}
              aria-label="mic"
            >
              🎙️ {radio.mic ? "ON" : "OFF"}
              {radio.mic && <span className="absolute inset-x-1 bottom-0 h-0.5 rounded bg-lime-300" style={{ transform: `scaleX(${Math.min(1, radio.level * 3)})` }} />}
            </button>
          )}
          {(radio.status === "error" || radio.status === "closed") && (
            <button onPointerDown={(e) => (e.stopPropagation(), void teammate?.connect())} className="rounded-full bg-white/15 px-2 py-0.5">
              ↻
            </button>
          )}
        </div>
        {radio.detail && radio.status !== "live" && <div className="mt-0.5 truncate text-[9px] text-white/50">{radio.detail}</div>}
        <div dir="auto" className="mt-1 space-y-0.5 text-[12px] leading-snug">
          {radio.lines.slice(-3).map((l) => (
            <div key={l.id} className={l.who === "team" ? "text-sky-100" : "text-amber-200/90"}>
              <span className="font-black">{l.who === "team" ? "صقر 2: " : "نتا: "}</span>
              {l.text}
              {l.live && <span className="animate-pulse">▍</span>}
            </div>
          ))}
        </div>
        {hud.phase === "playing" && (
          <div className="mt-1.5 grid grid-cols-3 gap-1 text-[10px] font-black">
            {(
              [
                ["mark_targets", "📍 علّم", 1],
                ["engage_target", "🎯 غطيني", hud.team.engage],
                ["resupply", "🎒 رصاص", hud.team.supply],
              ] as const
            ).map(([id, label, ready]) => (
              <button
                key={id}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  e.preventDefault();
                  teammate?.action(id);
                }}
                className="relative overflow-hidden rounded-lg bg-sky-900/70 py-1.5"
              >
                <span className="absolute inset-y-0 left-0 bg-sky-500/35" style={{ width: `${Math.round(ready * 100)}%` }} />
                <span className="relative">{label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
