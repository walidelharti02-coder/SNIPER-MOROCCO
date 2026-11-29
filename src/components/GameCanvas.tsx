"use client";

// WebGL lifecycle (client-only), resize handling and engine ⇄ React bridge.

import { useEffect, useRef, useState } from "react";
import type { ArmoryState } from "@/game/armory";
import type { TacticalAudio } from "@/game/audio/tacticalAudio";
import { AtlasHawkEngine, type HudState } from "@/game/engine";
import { missionById } from "@/game/missions/missions";
import type { MissionId, Quality } from "@/game/types";
import GameHUD from "./GameHUD";

export interface MissionResult {
  missionId: MissionId;
  success: boolean;
  earned: number;
  score: number;
  longest: number;
  headshots: number;
  stealth: boolean;
}

interface Props {
  missionId: MissionId;
  armory: ArmoryState;
  quality: Quality;
  audio: TacticalAudio;
  onExit: () => void;
  onResult: (r: MissionResult) => void;
  onNext: ((id: MissionId) => void) | null;
  nextId: MissionId | null;
}

export default function GameCanvas({ missionId, armory, quality, audio, onExit, onResult, onNext, nextId }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState<AtlasHawkEngine | null>(null);
  const [hud, setHud] = useState<HudState | null>(null);
  const [size, setSize] = useState({ w: 1, h: 1 });
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const [muted, setMuted] = useState(audio.muted);
  const reported = useRef(false);
  const init = useRef({ armory, quality });

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    reported.current = false;
    // fresh canvas per mount (a disposed WebGL context is never reused)
    const canvas = document.createElement("canvas");
    canvas.className = "absolute inset-0 block h-full w-full";
    el.prepend(canvas);
    let eng: AtlasHawkEngine | null = null;
    try {
      eng = new AtlasHawkEngine(canvas, { missionId, armory: init.current.armory, quality: init.current.quality, audio, onHud: setHud });
    } catch (e) {
      console.error(e);
      setError(e instanceof Error ? e.message : "WebGL indisponible");
      canvas.remove();
      return;
    }
    const resize = () => {
      const r = el.getBoundingClientRect();
      setSize({ w: r.width, h: r.height });
      eng?.resize(r.width, r.height);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    eng.start();
    setEngine(eng);
    (window as unknown as { __atlasHawk?: AtlasHawkEngine }).__atlasHawk = eng;
    return () => {
      ro.disconnect();
      eng?.dispose();
      canvas.remove();
      setEngine(null);
      setHud(null);
    };
  }, [missionId, audio, run]);

  useEffect(() => {
    if (!hud || hud.phase === "playing" || reported.current) return;
    reported.current = true;
    onResult({ missionId, success: hud.phase === "success", earned: hud.earned, score: hud.score, longest: hud.longest, headshots: hud.headshots, stealth: hud.stealth });
  }, [hud, missionId, onResult]);

  const mission = missionById(missionId);
  return (
    <div ref={wrap} className="fixed inset-0 overflow-hidden bg-black touch-none">
      {error ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-white">
          <p className="text-xl font-black">WebGL غير مدعوم</p>
          <p className="text-sm opacity-70">{error}</p>
          <button onClick={onExit} className="rounded-xl bg-red-600 px-5 py-2 font-bold">
            رجوع
          </button>
        </div>
      ) : (
        <GameHUD
          engine={engine}
          hud={hud}
          mission={mission}
          nickname={armory.nickname}
          city={armory.city}
          size={size}
          muted={muted}
          onMute={(m) => {
            setMuted(m);
            audio.setMuted(m);
          }}
          onExit={onExit}
          onRetry={() => setRun((r) => r + 1)}
          onNext={nextId && onNext ? () => onNext(nextId) : null}
        />
      )}
    </div>
  );
}
