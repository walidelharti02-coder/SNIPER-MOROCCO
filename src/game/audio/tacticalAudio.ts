// Procedural Web Audio tactical sound engine — no samples:
// rifle crack + echo tail vs suppressed "thwip", bolt-action clacks, bullet-cam
// bass whoosh, heartbeat while holding breath, rain / wind / thunder beds,
// explosions, electrical arcs and a metallic headshot confirmation chime.
// The AudioContext is created on a user gesture (mobile autoplay policies).

export class TacticalAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private rainGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private heartTimer = 0;
  muted = false;

  unlock() {
    if (typeof window === "undefined") return;
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -10;
      comp.ratio.value = 6;
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 0.85;
      this.master.connect(comp).connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      this.buildBeds();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    const b = this.ctx.createBuffer(1, 1, 22050);
    const s = this.ctx.createBufferSource();
    s.buffer = b;
    s.connect(this.ctx.destination);
    s.start(0);
  }

  private buildBeds() {
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.noise) return;
    // rain: bright filtered noise
    const rain = ctx.createBufferSource();
    rain.buffer = this.noise;
    rain.loop = true;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 1200;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    rain.connect(hp).connect(this.rainGain).connect(this.master);
    rain.start();
    // wind: band-passed, slowly modulated
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = "bandpass";
    this.windFilter.frequency.value = 400;
    this.windFilter.Q.value = 0.8;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
    wind.start(0, 0.6);
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.85, this.ctx.currentTime, 0.05);
  }

  setAmbience(rain: number, wind: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    this.rainGain?.gain.setTargetAtTime(rain * 0.12, ctx.currentTime, 0.4);
    this.windGain?.gain.setTargetAtTime(wind * 0.18, ctx.currentTime, 0.4);
  }

  /** per-frame: wind gusts + heartbeat */
  update(dt: number, gust: number, heartRate: number, holdingBreath: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    this.windFilter?.frequency.setTargetAtTime(300 + gust * 500, ctx.currentTime, 0.3);
    if (holdingBreath) {
      this.heartTimer -= dt;
      if (this.heartTimer <= 0) {
        this.heartTimer = 60 / heartRate;
        this.heartbeat();
      }
    } else this.heartTimer = 0;
  }

  private noiseBurst(t: number, dur: number, type: BiquadFilterType, freq: number, gain: number, q = 0.7, dest?: AudioNode) {
    const ctx = this.ctx;
    if (!ctx || !this.noise || !this.master) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(f).connect(g).connect(dest ?? this.master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  private tone(t: number, freq: number, dur: number, gain: number, type: OscillatorType = "sine", endFreq?: number) {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** suppression 0 = full crack, 1 = thwip */
  shot(suppression: number, heavy: boolean) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (suppression > 0.6) {
      this.noiseBurst(t, 0.09, "bandpass", 1800, 0.5, 1.2);
      this.tone(t, 220, 0.08, 0.15, "triangle", 90);
      this.mechClick(t + 0.03, 0.12);
      return;
    }
    const loud = 1 - suppression * 0.7;
    this.noiseBurst(t, 0.06, "highpass", 2500, 1.0 * loud);
    this.noiseBurst(t, heavy ? 0.6 : 0.4, "lowpass", heavy ? 500 : 900, 1.1 * loud);
    this.tone(t, heavy ? 70 : 95, heavy ? 0.5 : 0.35, 0.9 * loud, "sine", 35);
    // valley echo tail
    for (let k = 1; k <= 3; k++) this.noiseBurst(t + 0.25 * k + Math.random() * 0.08, 0.6, "lowpass", 600 - k * 120, 0.25 * loud / k);
  }

  private mechClick(t: number, g: number) {
    this.noiseBurst(t, 0.025, "highpass", 3500, g);
    this.tone(t, 2600, 0.03, g * 0.5, "square");
  }

  bolt(duration: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.mechClick(t + duration * 0.05, 0.35);
    this.mechClick(t + duration * 0.35, 0.45);
    this.mechClick(t + duration * 0.62, 0.4);
    this.mechClick(t + duration * 0.9, 0.5);
  }

  heartbeat() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone(t, 58, 0.14, 0.7, "sine", 40);
    this.tone(t + 0.18, 52, 0.12, 0.5, "sine", 38);
  }

  breathIn() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.noiseBurst(ctx.currentTime, 0.5, "bandpass", 900, 0.12, 0.6);
  }

  bulletWhoosh() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone(t, 55, 2.8, 0.8, "sine", 28);
    this.tone(t, 110, 2.2, 0.25, "sawtooth", 50);
    this.noiseBurst(t, 2.6, "lowpass", 260, 0.5, 1.5);
  }

  impact(kind: "flesh" | "metal" | "ground" | "water", distance: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + Math.min(2.5, distance / 343) * 0.5;
    const v = Math.max(0.15, 1 - distance / 1400);
    if (kind === "metal") {
      this.tone(t, 1900, 0.25, 0.25 * v, "triangle", 1200);
      this.noiseBurst(t, 0.05, "highpass", 4000, 0.3 * v);
    } else if (kind === "water") this.noiseBurst(t, 0.3, "bandpass", 1400, 0.3 * v, 2);
    else this.noiseBurst(t, 0.12, "lowpass", kind === "flesh" ? 400 : 700, 0.4 * v);
  }

  headshot() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone(t, 1568, 0.5, 0.18, "sine");
    this.tone(t + 0.07, 2349, 0.6, 0.14, "sine");
    this.tone(t, 3136, 0.3, 0.05, "triangle");
  }

  explosion(distance: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + Math.min(2, distance / 343) * 0.6;
    const v = Math.max(0.25, 1 - distance / 1600);
    this.noiseBurst(t, 1.8, "lowpass", 300, 1.2 * v);
    this.tone(t, 50, 1.2, 1.0 * v, "sine", 22);
    this.noiseBurst(t, 0.2, "highpass", 1500, 0.4 * v);
  }

  sparks() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (let k = 0; k < 6; k++) this.noiseBurst(t + k * 0.06 + Math.random() * 0.04, 0.05, "highpass", 5000, 0.35);
    this.tone(t, 120, 0.6, 0.3, "sawtooth", 60);
  }

  thunder(delay: number, power: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    this.noiseBurst(t, 0.25, "lowpass", 2200, 0.6 * power);
    this.noiseBurst(t + 0.05, 3.5, "lowpass", 180, 1.3 * power, 0.5);
    this.tone(t, 42, 2.5, 0.6 * power, "sine", 25);
  }

  ui(kind: "zoom" | "vision" | "select" | "alert" | "success" | "fail") {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    if (kind === "zoom") this.mechClick(t, 0.18);
    else if (kind === "vision") this.tone(t, 900, 0.12, 0.08, "square", 1500);
    else if (kind === "select") this.tone(t, 660, 0.08, 0.08, "triangle");
    else if (kind === "alert") [0, 0.18].forEach((d) => this.tone(t + d, 880, 0.14, 0.12, "square"));
    else if (kind === "success") [523, 659, 784, 1046].forEach((f, i) => this.tone(t + i * 0.12, f, 0.4, 0.12, "triangle"));
    else [392, 311, 262].forEach((f, i) => this.tone(t + i * 0.16, f, 0.4, 0.12, "sawtooth"));
  }

  /** full-auto report: AR = sharp crack + body, SMG = snappier, lighter */
  gun(cls: "ar" | "smg") {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const ar = cls === "ar";
    this.noiseBurst(t, 0.045, "highpass", ar ? 2200 : 3000, ar ? 0.75 : 0.55);
    this.noiseBurst(t, ar ? 0.22 : 0.14, "lowpass", ar ? 1100 : 1500, ar ? 0.7 : 0.5);
    this.tone(t, ar ? 120 : 160, ar ? 0.16 : 0.1, ar ? 0.45 : 0.3, "sine", 50);
    if (Math.random() < 0.35) this.noiseBurst(t + 0.18 + Math.random() * 0.1, 0.35, "lowpass", 500, 0.12);
  }

  /** hostile rifle fire, attenuated and delayed by distance */
  enemyShot(distance: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + Math.min(0.6, distance / 343);
    const v = Math.max(0.12, 1 - distance / 260);
    this.noiseBurst(t, 0.05, "highpass", 1800, 0.45 * v);
    this.noiseBurst(t, 0.3, "lowpass", 700, 0.5 * v);
  }

  /** supersonic crack of a near miss */
  whiz() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.noiseBurst(t, 0.03, "highpass", 5000, 0.5);
    this.tone(t, 2400, 0.12, 0.08, "sine", 900);
  }

  hurt() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.noiseBurst(t, 0.12, "lowpass", 300, 0.9);
    this.tone(t, 90, 0.25, 0.5, "sine", 45);
  }

  reload(dur: number) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    this.mechClick(t + dur * 0.15, 0.4);
    this.noiseBurst(t + dur * 0.25, 0.06, "bandpass", 900, 0.4, 2);
    this.mechClick(t + dur * 0.65, 0.5);
    this.mechClick(t + dur * 0.88, 0.6);
  }

  dryFire() {
    const ctx = this.ctx;
    if (!ctx) return;
    this.mechClick(ctx.currentTime, 0.3);
  }

  dispose() {
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
  }
}
