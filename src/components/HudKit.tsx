"use client";

// HUD 2.0 kit — frosted-glass chips, line icons and gauges matching the
// concept frames: title chip with compass, perf readout, breath arc, round
// icon buttons, ammo + calibre readout.

import type { ReactNode } from "react";

export const frost = "bg-[#0c1116]/55 backdrop-blur-md border border-white/15 shadow-[0_4px_24px_rgba(0,0,0,0.35)]";

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const Icon = {
  bullet: (p: { size?: number }) => (
    <svg width={p.size ?? 30} height={p.size ?? 30} viewBox="0 0 32 32">
      <g transform="rotate(-45 16 16)">
        <path d="M13 26V13c0-4 1.5-7.5 3-9.5 1.5 2 3 5.5 3 9.5v13z" fill="rgba(255,255,255,0.95)" />
        <rect x="12.2" y="25" width="7.6" height="3" rx="0.6" fill="rgba(255,255,255,0.95)" />
        <path d="M13 15h6" stroke="rgba(0,0,0,0.35)" strokeWidth="1" />
      </g>
    </svg>
  ),
  lungs: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <path d="M16 5v10M16 13c-2 1-3 3-3 5M16 13c2 1 3 3 3 5" />
      <path d="M12 10c-4 1-7 7-7 13 0 3 2 4 4 3l4-2c1-1 1-2 1-4v-7c0-2-1-3-2-3zM20 10c4 1 7 7 7 13 0 3-2 4-4 3l-4-2c-1-1-1-2-1-4v-7c0-2 1-3 2-3z" />
    </svg>
  ),
  crosshair: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <circle cx="16" cy="16" r="9" />
      <path d="M16 3v6M16 23v6M3 16h6M23 16h6" />
      <circle cx="16" cy="16" r="1.2" fill="currentColor" />
    </svg>
  ),
  rifle: (p: { size?: number }) => (
    <svg width={p.size ?? 30} height={p.size ?? 30} viewBox="0 0 40 24" {...S}>
      <path d="M2 13h21l3-2h8l4 1v2l-4 1h-4l-2 4h-3l1-4H12l-3 5H5l1-5H2z" />
      <path d="M14 9h9M15 9V7h7v2" />
    </svg>
  ),
  eye: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <path d="M3 16s5-8 13-8 13 8 13 8-5 8-13 8S3 16 3 16z" />
      <circle cx="16" cy="16" r="4" />
    </svg>
  ),
  kneel: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <circle cx="17" cy="6" r="2.5" />
      <path d="M17 9l-2 8 6 2 1 7M15 17l-6 3 1 6M16 11l7 2 5-1" />
    </svg>
  ),
  run: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <circle cx="19" cy="5.5" r="2.5" />
      <path d="M17 10l-4 7 5 3-2 8M13 17l-6 1M17 10l5 4 5-1M18 20l6 2" />
    </svg>
  ),
  reload: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <path d="M26 16a10 10 0 1 1-3-7.1M26 6v5h-5" />
    </svg>
  ),
  swap: (p: { size?: number }) => (
    <svg width={p.size ?? 26} height={p.size ?? 26} viewBox="0 0 32 32" {...S}>
      <path d="M6 11h18l-4-4M26 21H8l4 4" />
    </svg>
  ),
  pause: (p: { size?: number }) => (
    <svg width={p.size ?? 18} height={p.size ?? 18} viewBox="0 0 24 24" fill="currentColor">
      <rect x="5" y="4" width="5" height="16" rx="1" />
      <rect x="14" y="4" width="5" height="16" rx="1" />
    </svg>
  ),
  moon: (p: { size?: number }) => (
    <svg width={p.size ?? 22} height={p.size ?? 22} viewBox="0 0 32 32" {...S}>
      <path d="M22 20a9 9 0 0 1-10-12 9 9 0 1 0 10 12z" />
    </svg>
  ),
  sound: (p: { size?: number; muted?: boolean }) => (
    <svg width={p.size ?? 18} height={p.size ?? 18} viewBox="0 0 32 32" {...S}>
      <path d="M5 12h5l7-6v20l-7-6H5z" />
      {p.muted ? <path d="M22 12l6 8M28 12l-6 8" /> : <path d="M22 11c2 2 2 8 0 10M25 8c4 4 4 12 0 16" />}
    </svg>
  ),
};

/** compass needle chip next to the mission title */
export function Compass({ heading }: { heading: number }) {
  return (
    <div className="relative h-8 w-8 shrink-0">
      <svg viewBox="0 0 32 32" className="absolute inset-0">
        <circle cx="16" cy="16" r="14" fill="rgba(255,255,255,0.08)" stroke="rgba(255,255,255,0.35)" strokeWidth="1" />
        <g transform={`rotate(${-heading} 16 16)`}>
          <path d="M16 4l3.5 12h-7z" fill="#e8483d" />
          <path d="M16 28l-3.5-12h7z" fill="#e9eef2" />
        </g>
      </svg>
    </div>
  );
}

/** curved breath gauge (bottom-left), drains while holding */
export function BreathArc({ value, holding, heart }: { value: number; holding: boolean; heart: number }) {
  const r = 70;
  const start = Math.PI * 1.0;
  const end = Math.PI * 1.5;
  const a = start + (end - start) * value;
  const p = (ang: number) => `${80 + Math.cos(ang) * r} ${80 + Math.sin(ang) * r}`;
  return (
    <div className="relative h-[86px] w-[150px]">
      <svg viewBox="0 0 160 90" className="absolute inset-0 h-full w-full overflow-visible">
        <path d={`M${p(start)} A${r} ${r} 0 0 1 ${p(end)}`} stroke="rgba(255,255,255,0.18)" strokeWidth="9" fill="none" strokeLinecap="round" />
        <path d={`M${p(start)} A${r} ${r} 0 0 1 ${p(a)}`} stroke={value < 0.25 ? "#ef4444" : holding ? "#9be7ff" : "#4fc3f7"} strokeWidth="9" fill="none" strokeLinecap="round" />
      </svg>
      <div className="absolute bottom-0 left-[22px] text-[12px] font-black drop-shadow-[0_1px_2px_black]">كتم النفس</div>
      <div className="absolute bottom-0 right-1 text-[10px] font-bold tabular-nums opacity-80">❤ {heart}</div>
    </div>
  );
}

export function RoundButton({
  children,
  label,
  size = 56,
  active = false,
  tone = "glass",
  ring,
  ...ev
}: {
  children: ReactNode;
  label: string;
  size?: number;
  active?: boolean;
  tone?: "glass" | "red" | "green" | "amber";
  /** 0..1 progress ring (cool-downs) */
  ring?: number;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerUp?: () => void;
  onPointerCancel?: () => void;
  onLostPointerCapture?: () => void;
}) {
  const bg =
    tone === "red"
      ? active
        ? "bg-[#6b1a16]/80 border-white/25"
        : "bg-[#c0281f]/80 border-[#ffb0a8]/60 shadow-[0_0_28px_rgba(220,38,38,0.55)]"
      : tone === "green"
        ? "bg-emerald-600/80 border-emerald-200/60"
        : tone === "amber"
          ? "bg-amber-600/75 border-amber-200/50"
          : active
            ? "bg-white/30 border-white/50"
            : frost;
  return (
    <button
      aria-label={label}
      style={{ width: size, height: size }}
      className={`relative flex touch-none select-none flex-col items-center justify-center rounded-full border text-white transition-transform active:scale-95 ${bg}`}
      onContextMenu={(e) => e.preventDefault()}
      {...ev}
    >
      {ring !== undefined && ring < 1 && (
        <svg viewBox="0 0 40 40" className="pointer-events-none absolute inset-0 -rotate-90">
          <circle cx="20" cy="20" r="18.5" stroke="rgba(255,190,60,0.95)" strokeWidth="2" fill="none" strokeDasharray={`${ring * 116} 200`} />
        </svg>
      )}
      {children}
    </button>
  );
}
