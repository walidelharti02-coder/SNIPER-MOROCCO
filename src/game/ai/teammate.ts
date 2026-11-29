// Squadmate controller: routes engine events to Gemini Live (voice) or to
// the offline radio (browser speech synthesis), runs the teammate's tools
// against the engine, and exposes radio state (status + subtitles) to the HUD.

import type { AtlasHawkEngine, TeamEvent } from "../engine";
import type { MissionDef } from "../missions/missions";
import { GeminiLive, type GeminiSettings } from "./geminiLive";
import { offlineLine, systemInstruction, TEAM_TOOLS } from "./teamBrain";

export interface RadioLine {
  id: number;
  who: "team" | "you";
  text: string;
  live: boolean;
}

export interface RadioState {
  status: "offline" | "connecting" | "live" | "error" | "closed";
  detail: string;
  lines: RadioLine[];
  mic: boolean;
  level: number;
  speaking: boolean;
}

export class Teammate {
  private live: GeminiLive | null = null;
  private state: RadioState = { status: "offline", detail: "", lines: [], mic: true, level: 0, speaking: false };
  private listeners = new Set<(s: RadioState) => void>();
  private lineId = 0;
  private queue: TeamEvent[] = [];
  private lastSent = 0;
  private lastOffline = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private teamLine: RadioLine | null = null;
  private youLine: RadioLine | null = null;

  constructor(
    private engine: AtlasHawkEngine,
    private mission: MissionDef,
    private settings: GeminiSettings,
    private nickname: string,
  ) {}

  subscribe(fn: (s: RadioState) => void) {
    this.listeners.add(fn);
    fn(this.state);
    return () => void this.listeners.delete(fn);
  }

  private emit(patch: Partial<RadioState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((f) => f(this.state));
  }

  private pushLine(who: RadioLine["who"], text: string, live: boolean): RadioLine {
    const l: RadioLine = { id: ++this.lineId, who, text, live };
    this.emit({ lines: [...this.state.lines, l].slice(-4) });
    return l;
  }

  private updateLine(l: RadioLine) {
    this.emit({ lines: this.state.lines.map((x) => (x.id === l.id ? { ...l } : x)) });
  }

  start() {
    this.timer = setInterval(() => this.pump(), 400);
    if (this.settings.enabled) void this.connect();
    else this.say("الراديو خدام بلا Gemini. أنا معاك.");
  }

  async connect() {
    this.live?.close();
    this.live = new GeminiLive(
      { settings: this.settings, systemInstruction: systemInstruction(this.mission, this.nickname), tools: TEAM_TOOLS },
      {
        onStatus: (s, d) => {
          if (s === "error" || s === "closed") this.live = null;
          const detail =
            d === "no-key" ? "ما كاينش مفتاح Gemini — الراديو العادي خدام" : s === "error" ? `ما تقدّش يتصل بـ Gemini (شوف المفتاح/الموديل) — الراديو العادي خدام · ${d ?? ""}` : (d ?? "");
          this.emit({ status: d === "no-key" ? "offline" : s, detail });
          if (s === "live") this.live?.sendEvent("[GAME EVENT] Radio check. The mission just started — check in with the player in one short Darija sentence and give the first instruction.");
        },
        onTeamText: (t, done) => {
          if (done) {
            if (this.teamLine) {
              this.teamLine.live = false;
              this.updateLine(this.teamLine);
            }
            this.teamLine = null;
            return;
          }
          if (!this.teamLine) this.teamLine = this.pushLine("team", t, true);
          else {
            this.teamLine.text += t;
            this.updateLine(this.teamLine);
          }
        },
        onPlayerText: (t, done) => {
          if (done) {
            this.youLine = null;
            return;
          }
          if (!this.youLine) this.youLine = this.pushLine("you", t, true);
          else {
            this.youLine.text += t;
            this.updateLine(this.youLine);
          }
        },
        onTool: (name) => this.runTool(name),
        onLevel: (lv) => {
          if (Math.abs(lv - this.state.level) > 0.05) this.emit({ level: lv });
        },
      },
    );
    await this.live.connect();
  }

  runTool(name: string): unknown {
    switch (name) {
      case "get_situation":
        return this.engine.situation();
      case "mark_targets":
        return this.engine.teamMark();
      case "engage_target":
        return this.engine.teamEngage();
      case "resupply":
        return this.engine.teamResupply();
      default:
        return { error: `unknown tool ${name}` };
    }
  }

  /** HUD buttons: same actions as the voice tools, with a radio reply */
  action(name: "mark_targets" | "engage_target" | "resupply") {
    const r = this.runTool(name) as { ok?: boolean; result?: string; count?: number };
    if (this.live && this.state.status === "live") {
      this.live.sendEvent(`[GAME EVENT] The player pressed the "${name}" radio button. Result: ${JSON.stringify(r)}. Acknowledge in one short Darija sentence.`);
      return;
    }
    const txt =
      name === "mark_targets"
        ? r.count
          ? `علّمت ليك ${r.count} أهداف، شوف الشاشة.`
          : "ما شفت حتى واحد دابا."
        : name === "engage_target"
          ? r.ok
            ? "واخا، تكلفت بيه."
            : "ما نقدرش دابا، استنا شوية."
          : r.ok
            ? "خود! رصاص وبانسمان."
            : "باقي ما وجدتش، صبر شوية.";
    this.say(txt);
  }

  setMic(on: boolean) {
    this.live?.setMic(on);
    void this.live?.resume();
    this.emit({ mic: on });
  }

  onEvent(e: TeamEvent) {
    this.queue.push({ ...e, detail: e.detail });
    if (e.priority >= 5) this.pump(true);
  }

  private pump(force = false) {
    const now = performance.now();
    this.emit({ speaking: !!this.live?.speaking });
    if (!this.queue.length) return;
    // keep the most important recent event, drop stale chatter
    this.queue = this.queue.filter((q) => q.priority >= 2 || this.queue.length < 3);
    this.queue.sort((a, b) => b.priority - a.priority);
    const ev = this.queue[0];
    if (this.live && this.state.status === "live") {
      const gap = ev.priority >= 4 ? 1500 : ev.priority >= 3 ? 3500 : 7000;
      if (!force && (this.live.busy || now - this.lastSent < gap)) {
        if (this.queue.length > 6) this.queue.length = 6;
        return;
      }
      this.queue = [];
      this.lastSent = now;
      const s = this.engine.situation();
      this.live.sendEvent(`[GAME EVENT] ${ev.detail} | health ${s.health}% · ${s.weapon} ${s.ammo} · ${s.inCover ? "in cover" : "exposed"} · enemies here ${s.enemiesLeftHere}`);
      return;
    }
    // offline radio: browser TTS, sparse
    const gap = ev.priority >= 4 ? 2500 : ev.priority >= 3 ? 5000 : 9000;
    if (!force && now - this.lastOffline < gap) {
      if (this.queue.length > 4) this.queue.length = 4;
      return;
    }
    this.queue = [];
    if (ev.priority < 2 && Math.random() < 0.6) return;
    const line = offlineLine(ev);
    if (!line) return;
    this.lastOffline = now;
    this.say(line);
  }

  private say(text: string) {
    this.pushLine("team", text, false);
    try {
      const synth = window.speechSynthesis;
      if (!synth) return;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(text);
      const voices = synth.getVoices();
      const v = voices.find((x) => x.lang === "ar-MA") ?? voices.find((x) => x.lang.startsWith("ar"));
      if (v) u.voice = v;
      u.lang = v?.lang ?? "ar-MA";
      u.rate = 1.08;
      u.pitch = 0.85;
      u.volume = 0.9;
      synth.speak(u);
    } catch {
      /* no speech synthesis */
    }
  }

  dispose() {
    if (this.timer) clearInterval(this.timer);
    this.live?.close();
    this.live = null;
    try {
      window.speechSynthesis?.cancel();
    } catch {
      /* ignore */
    }
    this.listeners.clear();
  }
}
