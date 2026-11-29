// Gemini Live (bidirectional audio) client for the squadmate radio:
// microphone → 16 kHz PCM (AudioWorklet) → Live API; 24 kHz PCM replies
// are played through a tactical-radio filter with squelch clicks. Handles
// barge-in (interruptions), live transcripts and function calls.
// Auth: a single-use ephemeral token from /api/gemini-token (server key),
// or the player's own key stored only on this device.

import type { LiveServerMessage, Session } from "@google/genai";

export interface GeminiSettings {
  enabled: boolean;
  /** personal key kept in this browser only (empty = use the server token route) */
  apiKey: string;
  model: string;
  voice: string;
}

export const GEMINI_MODELS = ["gemini-2.5-flash-native-audio-preview-12-2025", "gemini-2.5-flash-native-audio-preview-09-2025", "gemini-live-2.5-flash-preview"];
export const GEMINI_VOICES = ["Charon", "Puck", "Fenrir", "Orus", "Kore", "Aoede"];

const KEY = "atlashawk:gemini:v1";

export const defaultGemini = (): GeminiSettings => ({ enabled: true, apiKey: "", model: GEMINI_MODELS[0], voice: "Charon" });

export function loadGemini(): GeminiSettings {
  try {
    const raw = window.localStorage.getItem(KEY);
    return raw ? { ...defaultGemini(), ...(JSON.parse(raw) as Partial<GeminiSettings>) } : defaultGemini();
  } catch {
    return defaultGemini();
  }
}

export function saveGemini(s: GeminiSettings) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

export interface LiveCallbacks {
  onStatus: (s: "connecting" | "live" | "closed" | "error", detail?: string) => void;
  onTeamText: (text: string, done: boolean) => void;
  onPlayerText: (text: string, done: boolean) => void;
  onTool: (name: string, args: Record<string, unknown>) => Promise<unknown> | unknown;
  onLevel: (micLevel: number) => void;
}

export interface LiveOptions {
  settings: GeminiSettings;
  systemInstruction: string;
  tools: readonly { name: string; description: string }[];
}

const WORKLET = `
class HawkMic extends AudioWorkletProcessor {
  constructor() { super(); this.ratio = sampleRate / 16000; this.acc = 0; this.sum = 0; this.cnt = 0; this.out = new Int16Array(640); this.n = 0; this.peak = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.sum += ch[i]; this.cnt++; this.acc += 1;
      const a = Math.abs(ch[i]); if (a > this.peak) this.peak = a;
      if (this.acc >= this.ratio) {
        this.acc -= this.ratio;
        const v = Math.max(-1, Math.min(1, this.sum / this.cnt));
        this.sum = 0; this.cnt = 0;
        this.out[this.n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.n === this.out.length) { this.port.postMessage({ pcm: this.out.buffer.slice(0), peak: this.peak }); this.n = 0; this.peak = 0; }
      }
    }
    return true;
  }
}
registerProcessor('hawk-mic', HawkMic);`;

function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getAuth(s: GeminiSettings): Promise<{ apiKey: string; ephemeral: boolean }> {
  if (s.apiKey.trim()) return { apiKey: s.apiKey.trim(), ephemeral: false };
  const r = await fetch("/api/gemini-token", { method: "POST" });
  if (!r.ok) throw new Error(r.status === 404 ? "no-key" : `token ${r.status}`);
  const j = (await r.json()) as { token?: string };
  if (!j.token) throw new Error("no-key");
  return { apiKey: j.token, ephemeral: true };
}

export class GeminiLive {
  private session: Session | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private out: AudioNode | null = null;
  private playing: AudioBufferSourceNode[] = [];
  private nextT = 0;
  private micOn = true;
  private closed = false;
  private inTurn = false;
  private noise: AudioBuffer | null = null;
  private connected = "";

  constructor(private opts: LiveOptions, private cb: LiveCallbacks) {}

  get speaking() {
    return !!this.ctx && this.ctx.currentTime < this.nextT + 0.15;
  }

  get busy() {
    return this.inTurn || this.speaking;
  }

  setMic(on: boolean) {
    this.micOn = on;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = on));
    if (!on) this.session?.sendRealtimeInput({ audioStreamEnd: true });
  }

  async resume() {
    await this.ctx?.resume();
  }

  async connect() {
    this.cb.onStatus("connecting");
    const s = this.opts.settings;
    try {
      // radio audio graph (one context for mic + playback)
      const ctx = new AudioContext();
      this.ctx = ctx;
      void ctx.resume();
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 260;
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 3800;
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = Math.tanh(x * 1.8) / Math.tanh(1.8);
      }
      shaper.curve = curve;
      const gain = ctx.createGain();
      gain.gain.value = 1.15;
      hp.connect(lp).connect(shaper).connect(gain).connect(ctx.destination);
      this.out = hp;
      const nb = ctx.createBuffer(1, ctx.sampleRate * 0.25, ctx.sampleRate);
      const nd = nb.getChannelData(0);
      for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
      this.noise = nb;

      const [{ GoogleGenAI, Modality }, auth] = await Promise.all([import("@google/genai"), getAuth(s)]);
      // ephemeral tokens are v1alpha-only; a personal key tries the SDK default, then v1beta,
      // across the chosen model and one known fallback
      const attempts: { version?: string; model: string }[] = auth.ephemeral
        ? [{ version: "v1alpha", model: s.model }]
        : [undefined, "v1beta"].flatMap((version) => [s.model, ...GEMINI_MODELS.filter((m) => m !== s.model).slice(0, 1)].map((model) => ({ version, model })));
      let lastErr: unknown = null;
      for (const at of attempts) {
        if (this.closed) return;
        try {
          const ai = new GoogleGenAI({ apiKey: auth.apiKey, ...(at.version ? { httpOptions: { apiVersion: at.version } } : {}) });
          this.session = await this.open(ai, Modality.AUDIO, at.model);
          this.connected = at.model;
          break;
        } catch (e) {
          lastErr = e;
        }
      }
      if (!this.session) throw lastErr ?? new Error("connect failed");
      await this.startMic(ctx);
      this.cb.onStatus("live", this.connected);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.cb.onStatus("error", msg);
      this.close();
    }
  }

  private open(ai: InstanceType<typeof import("@google/genai").GoogleGenAI>, audio: import("@google/genai").Modality, model: string) {
    return new Promise<Session>((resolve, reject) => {
      let ready = false;
      let sess: Session | null = null;
      ai.live
        .connect({
          model,
          config: {
            responseModalities: [audio],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.opts.settings.voice } } },
            systemInstruction: this.opts.systemInstruction,
            tools: [{ functionDeclarations: this.opts.tools.map((t) => ({ name: t.name, description: t.description })) }],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            contextWindowCompression: { slidingWindow: {} },
          },
          callbacks: {
            onopen: () => undefined,
            onmessage: (m: LiveServerMessage) => {
              if (m.setupComplete && !ready) {
                ready = true;
                if (sess) resolve(sess);
              }
              void this.handle(m);
            },
            onerror: (e: ErrorEvent) => {
              if (!ready) reject(new Error(e.message || "live error"));
              else this.cb.onStatus("error", e.message);
            },
            onclose: (e: CloseEvent) => {
              if (!ready) reject(new Error(e.reason || `closed ${e.code}`));
              else if (!this.closed) this.cb.onStatus("closed", e.reason);
            },
          },
        })
        .then((s) => {
          sess = s;
          if (ready) resolve(s);
          // some servers skip setupComplete; don't hang forever
          setTimeout(() => {
            if (!ready) {
              ready = true;
              resolve(s);
            }
          }, 4000);
        })
        .catch(reject);
    });
  }

  private async startMic(ctx: AudioContext) {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch {
      this.cb.onTeamText("(الميكرو ما خدامش — كتسمع غير صقر 2)", true);
      return;
    }
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const src = ctx.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(ctx, "hawk-mic");
    this.node.port.onmessage = (ev: MessageEvent<{ pcm: ArrayBuffer; peak: number }>) => {
      this.cb.onLevel(this.micOn ? ev.data.peak : 0);
      if (!this.micOn || !this.session) return;
      this.session.sendRealtimeInput({ audio: { data: toBase64(ev.data.pcm), mimeType: "audio/pcm;rate=16000" } });
    };
    src.connect(this.node);
  }

  private squelch(t: number, strength: number) {
    const ctx = this.ctx;
    if (!ctx || !this.noise || !this.out) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.12 * strength, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
    src.connect(g).connect(this.out);
    src.start(t);
    src.stop(t + 0.13);
  }

  private play(b64: string, mime: string) {
    const ctx = this.ctx;
    if (!ctx || !this.out) return;
    const rate = Number(/rate=(\d+)/.exec(mime)?.[1] ?? 24000);
    const bytes = fromBase64(b64);
    const n = bytes.length >> 1;
    if (!n) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
    const buf = ctx.createBuffer(1, n, rate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = view.getInt16(i * 2, true) / 32768;
    const now = ctx.currentTime;
    if (this.nextT < now + 0.02) {
      this.nextT = now + 0.06;
      this.squelch(now, 1);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.out);
    src.start(this.nextT);
    this.nextT += buf.duration;
    this.playing.push(src);
    src.onended = () => {
      this.playing = this.playing.filter((x) => x !== src);
    };
  }

  private stopPlayback() {
    this.playing.forEach((s) => {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
    });
    this.playing = [];
    if (this.ctx) this.nextT = this.ctx.currentTime;
  }

  private async handle(m: LiveServerMessage) {
    const sc = m.serverContent;
    if (sc) {
      if (sc.interrupted) {
        this.stopPlayback();
        this.cb.onTeamText("", true);
      }
      for (const p of sc.modelTurn?.parts ?? []) {
        if (p.inlineData?.data && p.inlineData.mimeType?.startsWith("audio/")) {
          this.inTurn = true;
          this.play(p.inlineData.data, p.inlineData.mimeType);
        }
      }
      if (sc.outputTranscription?.text) this.cb.onTeamText(sc.outputTranscription.text, false);
      if (sc.inputTranscription?.text) this.cb.onPlayerText(sc.inputTranscription.text, false);
      if (sc.turnComplete) {
        this.inTurn = false;
        this.cb.onTeamText("", true);
        this.cb.onPlayerText("", true);
        if (this.ctx) this.squelch(Math.max(this.ctx.currentTime, this.nextT), 0.6);
      }
    }
    const calls = m.toolCall?.functionCalls;
    if (calls?.length && this.session) {
      const responses = [];
      for (const c of calls) {
        let output: unknown;
        try {
          output = await this.cb.onTool(c.name ?? "", (c.args ?? {}) as Record<string, unknown>);
        } catch (e) {
          output = { error: e instanceof Error ? e.message : String(e) };
        }
        responses.push({ id: c.id, name: c.name, response: { output } });
      }
      this.session?.sendToolResponse({ functionResponses: responses });
    }
  }

  /** game engine event → one short model turn */
  sendEvent(text: string) {
    this.session?.sendClientContent({ turns: [{ role: "user", parts: [{ text }] }], turnComplete: true });
  }

  close() {
    this.closed = true;
    this.stopPlayback();
    try {
      this.session?.close();
    } catch {
      /* ignore */
    }
    this.session = null;
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }
}
