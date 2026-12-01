"use client";

// Optical sniper scope: circular glass vignette, Mil-Dot reticle, live laser
// rangefinder, wind arrow, bullet-drop elevation ticks + predicted point of
// impact, vision-mode tint and a smooth zoom ring transition.
// The world sways under a fixed reticle (sway is applied to the camera).

import type { HudState } from "@/game/engine";

const VISION_LABEL = { optical: "عادي", thermal: "حراري", night: "ليلي" } as const;

export default function ScopeOverlay({ hud, width, height }: { hud: HudState; width: number; height: number }) {
  const R = Math.min(width, height) * 0.47;
  const cx = width / 2;
  const cy = height / 2;
  const mil = hud.pxPerMil;
  const ink = hud.vision === "thermal" ? "#f4f4f4" : hud.vision === "night" ? "#0b1a0d" : "#0a0a0a";
  const accent = hud.vision === "night" ? "#c8ffd2" : "#ff2a2a";
  const ticks: number[] = [];
  for (let m = -10; m <= 10; m++) if (m !== 0) ticks.push(m);
  // predicted point of impact (put this diamond on the target)
  const poiX = cx - hud.holdWindMil * mil;
  const poiY = cy + hud.holdElevMil * mil;
  const poiInside = Math.hypot(poiX - cx, poiY - cy) < R - 12;
  const windDeg = (hud.windScreenAngle * 180) / Math.PI;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <svg width={width} height={height} className="absolute inset-0" style={{ transition: "transform 160ms ease-out" }}>
        <defs>
          <radialGradient id="lens" cx="50%" cy="50%" r="50%">
            <stop offset="72%" stopColor="rgba(0,0,0,0)" />
            <stop offset="93%" stopColor="rgba(0,0,0,0.45)" />
            <stop offset="100%" stopColor="rgba(0,0,0,0.95)" />
          </radialGradient>
          <linearGradient id="glare" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="rgba(255,255,255,0.10)" />
            <stop offset="35%" stopColor="rgba(255,255,255,0)" />
          </linearGradient>
        </defs>
        {/* eyepiece: blurred world outside, rubber eye-cup + metal bezel rings */}
        <radialGradient id="cup" cx="50%" cy="50%" r="50%">
          <stop offset={`${(R / (R * 1.32)) * 100}%`} stopColor="#050505" />
          <stop offset={`${(R * 1.06 / (R * 1.32)) * 100}%`} stopColor="#1c1c1e" />
          <stop offset={`${(R * 1.2 / (R * 1.32)) * 100}%`} stopColor="#0b0b0c" />
          <stop offset="100%" stopColor="rgba(10,10,10,0)" />
        </radialGradient>
        <path d={`M0 0H${width}V${height}H0Z M${cx - R} ${cy} a${R} ${R} 0 1 0 ${R * 2} 0 a${R} ${R} 0 1 0 ${-R * 2} 0Z`} fill="rgba(0,0,0,0.28)" fillRule="evenodd" />
        <circle cx={cx} cy={cy} r={R * 1.16} fill="none" stroke="url(#cup)" strokeWidth={R * 0.34} />
        <circle cx={cx} cy={cy} r={R * 1.005} fill="none" stroke="#2c2d30" strokeWidth={4} />
        <circle cx={cx} cy={cy} r={R * 1.03} fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth={1.5} />
        {Array.from({ length: 72 }, (_, k) => {
          const a = (k / 72) * Math.PI * 2;
          const r1 = R * 1.2;
          const r2 = R * 1.27;
          return <line key={k} x1={cx + Math.cos(a) * r1} y1={cy + Math.sin(a) * r1} x2={cx + Math.cos(a) * r2} y2={cy + Math.sin(a) * r2} stroke="rgba(255,255,255,0.06)" strokeWidth={2} />;
        })}
        <circle cx={cx} cy={cy} r={R} fill="url(#lens)" />
        <circle cx={cx} cy={cy} r={R} fill="url(#glare)" />
        <circle cx={cx} cy={cy} r={R} fill="none" stroke="#1d1d1d" strokeWidth={10} />
        {/* thick posts */}
        {[0, 90, 180, 270].map((a) => {
          const rad = (a * Math.PI) / 180;
          const x1 = cx + Math.cos(rad) * R;
          const y1 = cy + Math.sin(rad) * R;
          const x2 = cx + Math.cos(rad) * Math.min(R * 0.55, mil * 10.5);
          const y2 = cy + Math.sin(rad) * Math.min(R * 0.55, mil * 10.5);
          return <line key={a} x1={x1} y1={y1} x2={x2} y2={y2} stroke={ink} strokeWidth={6} />;
        })}
        {/* fine crosshair */}
        <line x1={cx - R} y1={cy} x2={cx + R} y2={cy} stroke={ink} strokeWidth={1.2} />
        <line x1={cx} y1={cy - R} x2={cx} y2={cy + R} stroke={ink} strokeWidth={1.2} />
        {/* mil dots */}
        {ticks.map((m) =>
          Math.abs(m * mil) < R * 0.9 ? (
            <g key={m}>
              <circle cx={cx + m * mil} cy={cy} r={2.4} fill={ink} />
              <circle cx={cx} cy={cy + m * mil} r={2.4} fill={ink} />
            </g>
          ) : null,
        )}
        {/* bullet-drop elevation ticks (below centre) */}
        {[2, 4, 6, 8].map((m) =>
          m * mil < R * 0.9 ? (
            <g key={`e${m}`}>
              <line x1={cx - 10} y1={cy + m * mil} x2={cx + 10} y2={cy + m * mil} stroke={ink} strokeWidth={1.4} />
              <text x={cx + 14} y={cy + m * mil + 4} fill={ink} fontSize={11} fontWeight={700}>
                {m}
              </text>
            </g>
          ) : null,
        )}
        {/* centre dot */}
        <circle cx={cx} cy={cy} r={1.8} fill={accent} />
        {/* predicted point of impact */}
        {poiInside && hud.range !== null && (
          <g>
            <path d={`M${poiX} ${poiY - 6} L${poiX + 6} ${poiY} L${poiX} ${poiY + 6} L${poiX - 6} ${poiY}Z`} fill="none" stroke={accent} strokeWidth={1.8} />
            <line x1={cx} y1={cy} x2={poiX} y2={poiY} stroke={accent} strokeWidth={0.8} strokeDasharray="3 4" opacity={0.6} />
          </g>
        )}
      </svg>

      {/* scope data strip */}
      <div className="absolute left-1/2 -translate-x-1/2 font-black" style={{ top: cy + R * 0.62 }}>
        <div dir="ltr" className="flex items-center gap-3 rounded-lg bg-black/55 px-3 py-1 text-xs tabular-nums text-emerald-300 sm:text-sm">
          <span>📏 {hud.range !== null ? `${Math.round(hud.range)} m` : "— m"}</span>
          <span className="flex items-center gap-1">
            <svg width="14" height="14" viewBox="0 0 14 14" style={{ transform: `rotate(${windDeg}deg)` }} aria-label="wind">
              <path d="M7 1 L12 8 H8.5 V13 H5.5 V8 H2 Z" fill="currentColor" />
            </svg>
            {hud.windSpeed.toFixed(1)} m/s
          </span>
          <span>{hud.zoom}x</span>
          <span>{VISION_LABEL[hud.vision]}</span>
        </div>
        <div dir="ltr" className="mt-1 text-center text-[10px] text-white/70">
          ⬇ {hud.holdElevMil.toFixed(1)} mil · ↔ {hud.holdWindMil.toFixed(1)} mil
        </div>
      </div>
    </div>
  );
}
