"use client";

// Entry screen: story chapters with tactical intelligence briefings, the
// armory ("ورشة الأسلحة"), the national leaderboard + daily contract, and the
// client-only game launcher (three.js never runs during SSR).

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MissionResult } from "@/components/GameCanvas";
import {
  buyRifle,
  unlockAllArmory,
  buyUpgrade,
  dailyContract,
  defaultArmory,
  loadArmory,
  RIFLES,
  saveArmory,
  UPGRADES,
  type ArmoryState,
} from "@/game/armory";
import { TacticalAudio } from "@/game/audio/tacticalAudio";
import { MISSIONS, missionById, type MissionDef } from "@/game/missions/missions";
import { defaultGemini, GEMINI_MODELS, GEMINI_VOICES, loadGemini, saveGemini, type GeminiSettings } from "@/game/ai/geminiLive";
import { GUNS, WEAPON_LABEL } from "@/game/weapons/guns";
import { fetchLeaderboard, supabaseEnabled, type ScoreEntry } from "@/game/social/leaderboard";
import type { MissionId, Quality, RifleId, UpgradeId } from "@/game/types";

const GameCanvas = dynamic(() => import("@/components/GameCanvas"), {
  ssr: false,
  loading: () => (
    <div className="fixed inset-0 flex flex-col items-center justify-center gap-3 bg-black text-white">
      <div className="h-10 w-10 animate-spin rounded-full border-4 border-red-500 border-t-transparent" />
      <div className="text-lg font-bold">جاري التحميل…</div>
    </div>
  ),
});

type Tab = "missions" | "armory" | "squad" | "board";

function guessQuality(): Quality {
  const mobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  const cores = navigator.hardwareConcurrency || 4;
  if (!mobile && cores >= 8) return "Ultra";
  if (mobile && cores < 6) return "Medium";
  return "High";
}

export default function Home() {
  const [armory, setArmory] = useState<ArmoryState>(defaultArmory);
  const [tab, setTab] = useState<Tab>("missions");
  const [briefing, setBriefing] = useState<MissionDef | null>(null);
  const [playing, setPlaying] = useState<MissionId | null>(null);
  const [quality, setQuality] = useState<Quality>("High");
  const [board, setBoard] = useState<{ entries: ScoreEntry[]; source: string } | null>(null);
  const audio = useRef<TacticalAudio | null>(null);
  const [prefetch, setPrefetch] = useState(0);
  const [gemini, setGemini] = useState<GeminiSettings>(defaultGemini);
  const [showKey, setShowKey] = useState(false);
  const daily = dailyContract();
  const setG = (g: GeminiSettings) => {
    setGemini(g);
    saveGemini(g);
  };

  useEffect(() => {
    setArmory(loadArmory());
    setGemini(loadGemini());
    try {
      const q = window.localStorage.getItem("atlashawk:quality") as Quality | null;
      setQuality(q === "Ultra" || q === "High" || q === "Medium" ? q : guessQuality());
    } catch {
      setQuality(guessQuality());
    }
  }, []);

  useEffect(() => {
    if (tab === "board") void fetchLeaderboard().then(setBoard);
  }, [tab]);

  // lazy per-mission assets: only this chapter's HDRI / textures / models,
  // streamed while the player reads the briefing (never at menu load)
  useEffect(() => {
    if (!briefing) return;
    const ctrl = new AbortController();
    setPrefetch(0);
    void import("@/game/graphics/assetLibrary").then(({ prefetchMission }) =>
      prefetchMission(briefing.id, quality === "Medium" ? "1k" : "2k", setPrefetch, ctrl.signal, quality === "Ultra"),
    );
    return () => ctrl.abort();
  }, [briefing, quality]);

  const update = (next: ArmoryState | null) => {
    if (!next) return;
    setArmory(next);
    saveArmory(next);
    audio.current?.ui("select");
  };

  const setQ = (q: Quality) => {
    setQuality(q);
    try {
      window.localStorage.setItem("atlashawk:quality", q);
    } catch {
      /* ignore */
    }
  };

  const launch = (id: MissionId) => {
    if (!audio.current) audio.current = new TacticalAudio();
    audio.current.unlock();
    const el = document.documentElement;
    if (window.matchMedia("(pointer: coarse)").matches && el.requestFullscreen) {
      el.requestFullscreen()
        .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape"))
        .catch(() => undefined);
    }
    setBriefing(null);
    setPlaying(id);
  };

  const onResult = useCallback((r: MissionResult) => {
    setArmory((prev) => {
      const d = dailyContract();
      let bonus = 0;
      let dailyDone = prev.dailyDone;
      if (r.success && d.mission === r.missionId && prev.dailyDone !== d.date) {
        const ok = d.kind === "longshot" ? r.longest >= d.value : d.kind === "headshots" ? r.headshots >= d.value : r.stealth;
        if (ok) {
          bonus = d.bonus;
          dailyDone = d.date;
        }
      }
      const next: ArmoryState = {
        ...prev,
        credits: prev.credits + r.earned + bonus,
        completed: r.success && !prev.completed.includes(r.missionId) ? [...prev.completed, r.missionId] : prev.completed,
        bestScores: { ...prev.bestScores, [r.missionId]: Math.max(prev.bestScores[r.missionId] ?? 0, r.score) },
        dailyDone,
      };
      saveArmory(next);
      return next;
    });
  }, []);

  if (playing && audio.current) {
    const idx = MISSIONS.findIndex((m) => m.id === playing);
    const nextId = MISSIONS[idx + 1]?.id ?? null;
    return (
      <GameCanvas
        key={playing}
        missionId={playing}
        armory={armory}
        quality={quality}
        audio={audio.current}
        onExit={() => {
          if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
          setPlaying(null);
        }}
        onResult={onResult}
        nextId={nextId}
        onNext={(id) => setPlaying(id)}
      />
    );
  }

  const unlocked = (i: number) => i === 0 || armory.completed.includes(MISSIONS[i - 1].id) || armory.completed.length >= i;

  return (
    <main className="hawk-bg min-h-dvh w-full overflow-y-auto text-white">
      <div className="mx-auto flex min-h-dvh max-w-6xl flex-col gap-5 px-4 py-6">
        <header className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-xs font-bold uppercase tracking-[0.4em] text-red-400">Tactical Sniper · Maroc · 2026</div>
            <h1 className="mt-1 text-4xl font-black leading-none sm:text-6xl">
              صقر الأطلس <span className="text-red-500">:</span> القناص
            </h1>
            <div className="mt-1 text-lg font-bold text-white/70">Atlas Hawk: Sniper 2026</div>
          </div>
          <div className="flex items-center gap-2">
            <div className="rounded-2xl border border-amber-400/40 bg-amber-400/10 px-4 py-2 text-xl font-black text-amber-300">
              {armory.credits.toLocaleString("fr-FR")} DH
            </div>
            <button
              onClick={() => update(unlockAllArmory(armory))}
              className="rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 py-2 text-xs font-black text-emerald-300"
            >
              وضع التجربة (999,999 DH + فتح الكل)
            </button>
            <div className="flex overflow-hidden rounded-xl border border-white/10 text-xs font-bold">
              {(["Ultra", "High", "Medium"] as Quality[]).map((q) => (
                <button key={q} onClick={() => setQ(q)} className={`px-2 py-2 ${quality === q ? "bg-red-600" : "bg-white/5"}`}>
                  {q}
                </button>
              ))}
            </div>
          </div>
        </header>

        <nav className="flex gap-2">
          {([
            ["missions", "🎯 المهمات"],
            ["armory", "🔧 ورشة الأسلحة"],
            ["squad", "📻 صقر 2 · Gemini"],
            ["board", "🏆 ترتيب القناصة"],
          ] as [Tab, string][]).map(([id, label]) => (
            <button key={id} onClick={() => setTab(id)} className={`rounded-xl px-4 py-2 text-sm font-black ${tab === id ? "bg-red-600" : "bg-white/10"}`}>
              {label}
            </button>
          ))}
        </nav>

        {/* daily contract */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-red-500/30 bg-red-950/40 px-4 py-3">
          <div>
            <div className="text-xs font-bold text-red-300">📜 عقد اليوم · Daily Contract</div>
            <div className="font-black">
              {missionById(daily.mission as MissionId).titleAr} — {daily.textAr}
            </div>
            <div className="text-xs opacity-70">{daily.text}</div>
          </div>
          <div className="text-lg font-black text-amber-300">{armory.dailyDone === daily.date ? "✔ تم" : `+${daily.bonus} DH`}</div>
        </div>

        {tab === "missions" && (
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {MISSIONS.map((m, i) => {
              const open = unlocked(i);
              const done = armory.completed.includes(m.id);
              return (
                <button
                  key={m.id}
                  disabled={!open}
                  onClick={() => {
                    if (!audio.current) audio.current = new TacticalAudio();
                    audio.current.unlock();
                    audio.current.ui("select");
                    setBriefing(m);
                  }}
                  className={`hawk-card group relative overflow-hidden rounded-3xl border p-4 text-right transition ${open ? "border-white/10 hover:border-red-500/60" : "border-white/5 opacity-40"}`}
                  data-env={m.env}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="rounded-full bg-black/50 px-2 py-0.5 text-[10px] font-bold">{done ? "✔" : open ? "●" : "🔒"} {m.titleFr}</span>
                    <span className="text-xs text-white/60">{m.briefing.range}</span>
                  </div>
                  {m.mode === "assault" && (
                    <div className="mt-2 inline-flex gap-1 rounded-full bg-red-600/80 px-2 py-0.5 text-[10px] font-black">
                      ⚔️ هجوم · {(m.weapons ?? []).map((w) => WEAPON_LABEL[w].icon).join(" ")}
                    </div>
                  )}
                  <div className={`${m.mode === "assault" ? "mt-2" : "mt-8"} text-2xl font-black leading-tight`}>{m.titleAr}</div>
                  <div className="text-sm text-white/70">{m.place}</div>
                  <div className="mt-2 text-xs text-white/60">{m.briefing.conditions}</div>
                  <div className="mt-2 flex items-center justify-between text-xs">
                    <span className="text-amber-300">+{m.reward} DH</span>
                    <span className="opacity-70">🏅 {armory.bestScores[m.id] ?? 0}</span>
                  </div>
                </button>
              );
            })}
          </section>
        )}

        {tab === "armory" && (
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <h2 className="text-sm font-black text-red-300">البنادق · Rifles</h2>
              {(Object.keys(RIFLES) as RifleId[]).map((id) => {
                const r = RIFLES[id];
                const owned = armory.owned.includes(id);
                const equipped = armory.equipped === id;
                return (
                  <div key={id} className={`flex items-center gap-3 rounded-2xl border p-3 ${equipped ? "border-red-500 bg-red-950/40" : "border-white/10 bg-white/5"}`}>
                    <div className="h-12 w-16 shrink-0 rounded-lg" style={{ background: `linear-gradient(135deg, ${r.color}, #111)` }} />
                    <div className="min-w-0 flex-1">
                      <div className="font-black">
                        {r.name} · {r.nameAr}
                      </div>
                      <div className="text-xs opacity-70">
                        {r.kind} · {r.ballistic.muzzle} m/s · {r.desc}
                      </div>
                    </div>
                    {owned ? (
                      <button disabled={equipped} onClick={() => update({ ...armory, equipped: id })} className="rounded-xl bg-white/10 px-3 py-2 text-xs font-black disabled:bg-red-600">
                        {equipped ? "مجهزة" : "جهّز"}
                      </button>
                    ) : (
                      <button onClick={() => update(buyRifle(armory, id))} disabled={armory.credits < r.price} className="rounded-xl bg-amber-500 px-3 py-2 text-xs font-black text-black disabled:opacity-40">
                        {r.price.toLocaleString("fr-FR")} DH
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="space-y-2">
              <h2 className="text-sm font-black text-red-300">التطويرات · Upgrades</h2>
              {(Object.keys(UPGRADES) as UpgradeId[]).map((id) => {
                const u = UPGRADES[id];
                const lvl = armory.upgrades[id];
                const maxed = lvl >= u.max;
                return (
                  <div key={id} className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/5 p-3">
                    <div className="min-w-0 flex-1">
                      <div className="font-black">
                        {u.nameAr} · {u.name}
                      </div>
                      <div className="text-xs opacity-70">{u.desc}</div>
                      <div className="mt-1 flex gap-1">
                        {Array.from({ length: u.max }, (_, k) => (
                          <span key={k} className={`h-1.5 w-6 rounded-full ${k < lvl ? "bg-red-500" : "bg-white/15"}`} />
                        ))}
                      </div>
                    </div>
                    <button onClick={() => update(buyUpgrade(armory, id))} disabled={maxed || armory.credits < u.cost(lvl)} className="rounded-xl bg-amber-500 px-3 py-2 text-xs font-black text-black disabled:opacity-40">
                      {maxed ? "MAX" : `${u.cost(lvl).toLocaleString("fr-FR")} DH`}
                    </button>
                  </div>
                );
              })}
              <div className="flex gap-2 rounded-2xl border border-white/10 bg-white/5 p-3">
                <input
                  value={armory.nickname}
                  onChange={(e) => update({ ...armory, nickname: e.target.value.slice(0, 24) })}
                  placeholder="سميتك · Pseudo"
                  className="min-w-0 flex-1 rounded-lg bg-black/40 px-2 py-1 text-sm outline-none"
                />
                <input
                  value={armory.city}
                  onChange={(e) => update({ ...armory, city: e.target.value.slice(0, 32) })}
                  placeholder="المدينة"
                  className="w-32 rounded-lg bg-black/40 px-2 py-1 text-sm outline-none"
                />
              </div>
            </div>
          </section>
        )}

        {tab === "squad" && (
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="space-y-3 rounded-3xl border border-sky-500/30 bg-sky-950/30 p-4">
              <div className="text-lg font-black">📻 صقر 2 — الشريك ديالك فالفريق</div>
              <p className="text-sm leading-relaxed text-white/80">
                صقر 2 كيهضر معاك بالدارجة مباشرة عبر الميكرو (Gemini Live): كيقول ليك فين العدو بالساعة والمتر، كيعلّم الأهداف على الشاشة، كيضرب معاك ملي تقول ليه
                &quot;غطيني&quot;، وكيعطيك الرصاص. بلا مفتاح، كيخدم الراديو العادي (صوت المتصفح).
              </p>
              <label className="flex items-center justify-between gap-2 rounded-xl bg-black/30 px-3 py-2 text-sm font-bold">
                <span>🎙️ صوت Gemini Live</span>
                <input type="checkbox" checked={gemini.enabled} onChange={(e) => setG({ ...gemini, enabled: e.target.checked })} className="h-5 w-5 accent-sky-500" />
              </label>
              <div className="space-y-1">
                <div className="text-xs font-black text-sky-300">🔑 مفتاح Gemini API (اختياري)</div>
                <div className="flex gap-2">
                  <input
                    type={showKey ? "text" : "password"}
                    value={gemini.apiKey}
                    onChange={(e) => setG({ ...gemini, apiKey: e.target.value.trim() })}
                    placeholder="AIza…"
                    dir="ltr"
                    autoComplete="off"
                    spellCheck={false}
                    className="min-w-0 flex-1 rounded-lg bg-black/40 px-3 py-2 font-mono text-sm outline-none"
                  />
                  <button onClick={() => setShowKey(!showKey)} className="rounded-lg bg-white/10 px-3 text-xs">
                    {showKey ? "🙈" : "👁"}
                  </button>
                  {gemini.apiKey && (
                    <button onClick={() => setG({ ...gemini, apiKey: "" })} className="rounded-lg bg-red-700/70 px-3 text-xs font-bold">
                      مسح
                    </button>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed text-white/55">
                  المفتاح كيتخزن غير فهاد الجهاز (localStorage) وكيمشي نيشان لـ Google — ما تبارطاجيهش وما تحطوش فالشات. للنسخة المنشورة: حط GEMINI_API_KEY فـ Vercel
                  (Environment Variables) وخلي هاد الخانة خاوية — السيرفر كيعطي توكن مؤقت وما كيبانش المفتاح.
                </p>
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <label className="space-y-1">
                  <div className="text-xs font-black text-sky-300">🗣️ الصوت</div>
                  <select value={gemini.voice} onChange={(e) => setG({ ...gemini, voice: e.target.value })} className="w-full rounded-lg bg-black/40 px-2 py-2 outline-none">
                    {GEMINI_VOICES.map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <div className="text-xs font-black text-sky-300">🧠 الموديل</div>
                  <input list="gemini-models" dir="ltr" value={gemini.model} onChange={(e) => setG({ ...gemini, model: e.target.value.trim() })} className="w-full rounded-lg bg-black/40 px-2 py-2 font-mono text-xs outline-none" />
                  <datalist id="gemini-models">
                    {GEMINI_MODELS.map((m) => (
                      <option key={m} value={m} />
                    ))}
                  </datalist>
                </label>
              </div>
            </div>
            <div className="space-y-2 rounded-3xl border border-white/10 bg-white/5 p-4 text-sm">
              <div className="font-black text-red-300">🎧 كيفاش تهضر معاه</div>
              {[
                ["فين هوما؟ / علّم ليا", "كيعلّم الأعداء على الشاشة ويقول ليك الساعة والمسافة"],
                ["غطيني! / ضرب ليا", "صقر 2 كيضرب طلقة وحدة (كل 14 ثانية)"],
                ["عطيني الرصاص / راني مجروح", "جوج شارجورات + بانسمان (كل 40 ثانية)"],
                ["شرح ليا الريح / الحراري", "كيعلمك كل حاجة فاللعبة"],
              ].map(([q, a]) => (
                <div key={q} className="rounded-xl bg-black/30 p-2">
                  <div className="font-black">🗨️ &quot;{q}&quot;</div>
                  <div className="text-xs text-white/70">{a}</div>
                </div>
              ))}
              <div className="pt-2 font-black text-red-300">⚔️ الأسلحة فالمهمات الهجومية</div>
              {(["ar", "smg"] as const).map((k) => (
                <div key={k} className="flex items-center justify-between rounded-xl bg-black/30 p-2 text-xs">
                  <span className="font-black">
                    {WEAPON_LABEL[k].icon} {GUNS[k].name} · {GUNS[k].nameAr}
                  </span>
                  <span dir="ltr" className="opacity-70">
                    {GUNS[k].mag} rds · {GUNS[k].rpm} RPM · ADS {GUNS[k].ads}x
                  </span>
                </div>
              ))}
              <p className="text-[11px] text-white/55">🖥️ PC: 1/2/3 أو X بدّل السلاح · R عمّر · C تخبّى · G تقدّم · T علّم · Y غطيني · U رصاص · M الميكرو</p>
            </div>
          </section>
        )}

        {tab === "board" && (
          <section className="rounded-3xl border border-white/10 bg-black/40 p-4">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-black text-red-300">🏆 ترتيب القناصة الوطني</span>
              <span className="opacity-60">{board?.source === "supabase" ? "Supabase live" : supabaseEnabled() ? "…" : "Local + rivals"}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-white/60">
                  <tr className="text-right">
                    <th className="p-1">#</th>
                    <th className="p-1">القناص</th>
                    <th className="p-1">المدينة</th>
                    <th className="p-1">أطول طلقة</th>
                    <th className="p-1">الدقة</th>
                    <th className="p-1">السكور</th>
                  </tr>
                </thead>
                <tbody>
                  {(board?.entries ?? []).slice(0, 25).map((e, i) => (
                    <tr key={`${e.nickname}-${i}`} className={`border-t border-white/5 text-right ${e.nickname === armory.nickname ? "bg-red-900/30" : ""}`}>
                      <td className="p-1 font-black text-amber-300">{i + 1}</td>
                      <td className="p-1 font-bold">{e.nickname}</td>
                      <td className="p-1 opacity-80">{e.city}</td>
                      <td className="p-1 tabular-nums">{e.longest} m</td>
                      <td className="p-1 tabular-nums">{e.accuracy}%</td>
                      <td className="p-1 font-black tabular-nums">{e.score.toLocaleString("fr-FR")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <p className="text-center text-[11px] text-white/40">
          📱 اسحب باش تصوب · FIRE / ZOOM / كتم النفس / VISION — 🖥️ Souris (clic = viser/tirer) · clic droit / molette = zoom · Shift = كتم النفس · V = vision
        </p>
      </div>

      {/* intelligence briefing */}
      {briefing && (
        <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" onClick={() => setBriefing(null)}>
          <div onClick={(e) => e.stopPropagation()} className="hawk-pop w-full max-w-2xl overflow-hidden rounded-3xl border border-red-500/30 bg-neutral-950">
            <div className="hawk-card relative p-5" data-env={briefing.env}>
              <div className="text-xs font-bold tracking-[0.3em] text-red-400">INTELLIGENCE BRIEFING · تقرير المخابرات</div>
              <div className="mt-2 text-3xl font-black">{briefing.titleAr}</div>
              <div className="text-sm text-white/70">
                {briefing.place} · {briefing.titleFr}
              </div>
            </div>
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              <div className="space-y-1 text-sm leading-relaxed text-white/85">
                {briefing.briefing.situation.map((l) => (
                  <p key={l}>• {l}</p>
                ))}
              </div>
              <div className="space-y-2 text-sm">
                <div>
                  <div className="text-xs font-black text-red-300">🎯 الأهداف الرئيسية</div>
                  {briefing.briefing.objectives.map((o) => (
                    <div key={o} className="font-bold">
                      ◆ {o}
                    </div>
                  ))}
                </div>
                <div>
                  <div className="text-xs font-black text-red-300">👤 بروفيل الهدف</div>
                  <div>{briefing.briefing.target}</div>
                </div>
                <div>
                  <div className="text-xs font-black text-red-300">👻 بونيس التخفي</div>
                  <div>{briefing.briefing.stealth}</div>
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <span className="rounded-full bg-white/10 px-2 py-1">{briefing.briefing.conditions}</span>
                  <span className="rounded-full bg-white/10 px-2 py-1">📏 {briefing.briefing.range}</span>
                  <span className="rounded-full bg-white/10 px-2 py-1">⏱ {Math.round(briefing.timeLimit / 60)} min</span>
                  <span className="rounded-full bg-white/10 px-2 py-1">👁 {briefing.issuedVision.join(" / ")}</span>
                </div>
                <div className="text-xs text-white/60">
                  السلاح:{" "}
                  {(briefing.weapons ?? ["sniper"]).map((w) => (w === "sniper" ? `${RIFLES[armory.equipped].name}` : GUNS[w].name)).join(" + ")}
                  {briefing.mode === "assault" && " · ⚔️ العدو كيرد عليك"} · 📻 صقر 2 {gemini.enabled ? "(Gemini)" : "(راديو)"}
                </div>
              </div>
            </div>
            <div className="px-5 pb-3">
              <div className="flex items-center justify-between text-[11px] font-bold text-white/60">
                <span>{prefetch < 1 ? "📡 تحميل المهمة… · Chargement des assets" : "✔ المهمة جاهزة · Assets prêts"}</span>
                <span className="tabular-nums">{Math.round(prefetch * 100)}%</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div className="h-full bg-gradient-to-l from-red-500 to-amber-400 transition-[width] duration-200" style={{ width: `${prefetch * 100}%` }} />
              </div>
            </div>
            <div className="flex gap-2 p-5 pt-0">
              <button onClick={() => setBriefing(null)} className="rounded-2xl bg-white/10 px-5 py-3 font-bold">
                رجوع
              </button>
              <button onClick={() => launch(briefing.id)} className="flex-1 rounded-2xl bg-gradient-to-l from-red-700 to-red-500 py-3 text-xl font-black shadow-[0_8px_30px_rgba(220,38,38,0.45)]">
                يالاه نبداو · Deploy
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
