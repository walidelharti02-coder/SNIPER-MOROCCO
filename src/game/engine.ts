// Atlas Hawk engine: renderer + HDR post pipeline, overwatch camera with scope
// zoom / breathing sway / hold-breath, live ballistics, hit resolution,
// destructible props, AI noise, Bullet Cam, scoring and the HUD bridge.
// Client-only: imported through next/dynamic({ ssr: false }).

import * as THREE from "three";
import { loadoutFor, type ArmoryState, type Loadout } from "./armory";
import type { TacticalAudio } from "./audio/tacticalAudio";
import { boreDirection, Projectile, solveHoldover, type Holdover } from "./ballistics";
import { BULLET_CAM_SCALE, BulletCam } from "./effects/bulletCam";
import { FX } from "./effects/fx";
import { applyGrade, GRADES, PostFX } from "./graphics/postfx";
import { loadHDRI, setMaxAnisotropy } from "./graphics/assetLibrary";
import { createSky, type SkyRig } from "./graphics/sky";
import { flashSprite, radialSprite } from "./graphics/textures";
import { VISION_INDEX, VISION_UNIFORMS } from "./graphics/vision";
import { WeatherSystem } from "./graphics/weather";
import { clamp, damp } from "./math";
import { missionById, type MissionDef } from "./missions/missions";
import { createScenario, type Scenario } from "./missions/scenarios";
import { QUALITY, type HitInfo, type MissionId, type ObjectiveView, type Quality, type VisionMode } from "./types";
import { RifleView } from "./weapons/rifleFactory";
import { GUARD_GLB, loadGLB, WEAPON_GLB } from "./assets/glbLoader";
import { GuardSystem, type Guard, type Vehicle } from "./world/actors";
import { StaticWorld } from "./world/structures";

export type Phase = "playing" | "success" | "failed";

export interface HudState {
  phase: Phase;
  failReason: string;
  zoom: number;
  zooms: number[];
  scoped: boolean;
  vision: VisionMode;
  visions: VisionMode[];
  range: number | null;
  windSpeed: number;
  windScreenAngle: number;
  holdElevMil: number;
  holdWindMil: number;
  pxPerMil: number;
  swayX: number;
  swayY: number;
  breath: number;
  holding: boolean;
  heartRate: number;
  objectives: ObjectiveView[];
  timeLeft: number;
  detection: number;
  score: number;
  shots: number;
  hits: number;
  headshots: number;
  kills: number;
  longest: number;
  stealth: boolean;
  bolting: boolean;
  bulletCam: boolean;
  thunderMask: boolean;
  toast: { id: number; text: string } | null;
  hitMarker: { id: number; headshot: boolean; distance: number; kill: boolean } | null;
  fps: number;
  quality: Quality;
  drawCalls: number;
  earned: number;
}

export interface EngineOptions {
  missionId: MissionId;
  armory: ArmoryState;
  quality: Quality;
  audio: TacticalAudio;
  onHud: (s: HudState) => void;
}

const BASE_FOV = 62;

/** per-mission HDRI exposure matching (background / IBL / fog blend) */
const HDRI_LOOK: Record<MissionId, { background: number; environment: number; fogBlend: number }> = {
  tangier: { background: 0.35, environment: 0.28, fogBlend: 0.12 },
  atlas: { background: 0.9, environment: 0.85, fogBlend: 0.75 },
  merzouga: { background: 0.8, environment: 0.75, fogBlend: 0.35 },
  casablanca: { background: 0.4, environment: 0.3, fogBlend: 0.12 },
  toubkal: { background: 0.07, environment: 0.05, fogBlend: 0 },
};

/** bloom strength per mission: moody night port, bright desert sun */
const BLOOM: Record<MissionId, number> = { tangier: 0.22, atlas: 0.35, merzouga: 0.6, casablanca: 0.4, toubkal: 0.45 };
/** "كتم النفس" slows the world */
export const HOLD_BREATH_SCALE = 0.45;

export class AtlasHawkEngine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.3, 6000);
  private post: PostFX;
  private sky: SkyRig;
  private world = new StaticWorld();
  private guards: GuardSystem;
  private fx: FX;
  private bulletCam: BulletCam;
  private rifle: RifleView;
  private weather: WeatherSystem;
  private scenario: Scenario;
  private def: MissionDef;
  private loadout: Loadout;
  private audio: TacticalAudio;
  private quality: Quality;
  private onHud: (s: HudState) => void;

  private sniper = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private zoomIndex = 0;
  private fov = BASE_FOV;
  private vision: VisionMode = "optical";
  private visions: VisionMode[];
  private holding = false;
  private breath = 1;
  private exhausted = 0;
  private heartRate = 72;
  private swayX = 0;
  private swayY = 0;
  private wind = new THREE.Vector3();
  private windBase = new THREE.Vector3();
  private projectiles: Projectile[] = [];
  private cooldown = 0;
  private range: number | null = null;
  private hold: Holdover = { elevationMil: 0, windageMil: 0, tof: 0, impactVelocity: 0 };
  private sense = 0;
  private detection = 0;
  private phase: Phase = "playing";
  private endTimer = 0;
  private time = 0;
  private realTime = 0;
  private last = 0;
  private raf = 0;
  private disposed = false;
  private width = 1;
  private height = 1;
  private pixelScale = 1;
  private fps = 60;
  private fpsN = 0;
  private fpsT = 0;
  private lowFps = 0;
  private hudT = 0;
  private toast: HudState["toast"] = null;
  private toastT = 0;
  private toastId = 0;
  private hitMarker: HudState["hitMarker"] = null;
  private hitT = 0;
  private stats = { shots: 0, hits: 0, headshots: 0, kills: 0, longest: 0, score: 0 };
  private earned = 0;
  private drawCalls = 0;
  private tmp = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement, opts: EngineOptions) {
    this.def = missionById(opts.missionId);
    this.audio = opts.audio;
    this.onHud = opts.onHud;
    this.quality = opts.quality;
    this.loadout = loadoutFor(opts.armory);
    const q = QUALITY[opts.quality];

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.renderer.info.autoReset = false;
    VISION_UNIFORMS.uVision.value = 0;

    this.scene.fog = new THREE.FogExp2(new THREE.Color(this.def.fogColor).getHex(), this.def.fogDensity);
    this.sky = createSky(this.renderer, this.scene, this.def.sky);
    this.baseEnvIntensity = this.scene.environmentIntensity;
    this.sky.setShadowQuality(q.shadowMap, q.shadows);

    const w = this.def.wind;
    const rad = THREE.MathUtils.degToRad(w.dir);
    this.windBase.set(Math.cos(rad), 0, -Math.sin(rad)).multiplyScalar(w.speed);
    this.wind.copy(this.windBase);

    this.sniper.set(this.def.sniper.x, this.def.sniper.y, this.def.sniper.z);
    this.guards = new GuardSystem(24, this.sniper);
    this.scene.add(this.guards.group);
    this.fx = new FX(radialSprite("rgba(255,255,255,1)", "rgba(255,220,180,0.6)"), radialSprite("rgba(255,255,255,0.9)", "rgba(220,220,220,0.35)"));
    this.scene.add(this.fx.group);

    this.scenario = createScenario(this.def.id, {
      scene: this.scene,
      world: this.world,
      guards: this.guards,
      fx: this.fx,
      audio: this.audio,
      sniper: this.sniper,
      loadout: this.loadout,
      quality: q,
      toast: (m) => this.showToast(m),
    });
    this.sky.setFocus(this.scenario.focus, this.scenario.focusRadius);
    this.yaw = THREE.MathUtils.degToRad(this.def.sniper.startYaw);
    this.pitch = THREE.MathUtils.degToRad(this.def.sniper.startPitch);
    this.aimAtFocus();

    this.bulletCam = new BulletCam(this.sky.envTexture);
    this.scene.add(this.bulletCam.group);
    this.rifle = new RifleView(this.loadout.rifle.id, this.sky.envTexture, flashSprite());
    this.post = new PostFX(this.renderer, this.scene, this.camera, this.rifle.scene, this.rifle.camera, { samples: q.msaa, bloom: q.bloom });
    this.post.bloomStrength = BLOOM[this.def.id];
    applyGrade(this.post.material, GRADES[this.def.id]);
    (this.post.material.uniforms.uSunColor.value as THREE.Color).set(this.def.sky.sun);
    setMaxAnisotropy(this.renderer.capabilities.getMaxAnisotropy());
    this.loadRealWorldAssets(q.hdri);
    this.weather = new WeatherSystem(this.def.weather, this.windBase, q.particles);
    this.scene.add(this.weather.group);
    this.camera.position.copy(this.sniper);

    this.visions = this.loadout.allVisions ? ["optical", "thermal", "night"] : this.def.issuedVision;
    const rain = this.def.weather === "rain" || this.def.weather === "storm" ? 1 : 0;
    const windAmb = this.def.weather === "wind" || this.def.weather === "sandstorm" ? 1 : 0.3;
    this.audio.setAmbience(rain, windAmb);
    this.showToast(`${this.def.titleAr}`);

    // optional GLB upgrades (procedural PBR fallbacks are already on screen)
    void loadGLB(WEAPON_GLB[this.loadout.rifle.id], { size: this.loadout.rifle.id === "sahara" ? 1.45 : 1.25, fit: "length", kind: "weapon", heat: 0.3 }).then((m) => {
      if (m && !this.disposed) this.rifle.useModel(m.scene);
    });
    void loadGLB(GUARD_GLB, { size: 1.8, fit: "height", kind: "character", heat: 0.92 }).then((m) => {
      if (m && !this.disposed) this.guards.useModel(m);
    });
  }

  /** photoreal upgrade: HDRI sky + image-based lighting, matched sun & haze */
  private loadRealWorldAssets(res: "1k" | "2k") {
    const day = this.def.env === "pass" || this.def.env === "desert";
    const look = HDRI_LOOK[this.def.id];
    void loadHDRI(this.def.id, res).then((h) => {
      if (!h || this.disposed) return;
      this.sky.useHDRI(h, { matchSun: day, background: look.background, environment: look.environment });
      this.rifle.scene.environment = this.sky.envTexture;
      this.baseEnvIntensity = this.scene.environmentIntensity;
      // blend the fog toward the real horizon so haze meets the sky seamlessly
      const fog = this.scene.fog as THREE.FogExp2;
      const hz = h.horizon.clone().multiplyScalar(look.background);
      const m = Math.max(hz.r, hz.g, hz.b);
      if (m > 4) hz.multiplyScalar(4 / m);
      fog.color.lerp(hz, look.fogBlend);
      if (day) (this.post.material.uniforms.uSunColor.value as THREE.Color).set(this.def.sky.sun);
    });
  }

  /** start pointing at the target area */
  private aimAtFocus() {
    const d = this.tmp.subVectors(this.scenario.focus, this.sniper);
    this.yaw = Math.atan2(-d.x, -d.z);
    this.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z)) + 0.01;
  }

  // ===================================================== lifecycle

  start() {
    this.last = performance.now();
    const loop = (now: number) => {
      if (this.disposed) return;
      this.raf = requestAnimationFrame(loop);
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  resize(w: number, h: number) {
    this.width = Math.max(1, w);
    this.height = Math.max(1, h);
    const pr = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].pixelRatio) * this.pixelScale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.width, this.height, false);
    this.post.setSize(Math.floor(this.width * pr), Math.floor(this.height * pr));
    this.camera.aspect = this.width / this.height;
    this.camera.updateProjectionMatrix();
    this.rifle.setAspect(this.camera.aspect);
    this.fx.setScale(this.height * pr, this.camera.fov);
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.scenario.dispose();
    this.guards.dispose();
    this.fx.dispose();
    this.bulletCam.dispose();
    this.rifle.dispose();
    this.weather.dispose();
    this.sky.dispose();
    this.post.dispose();
    this.renderer.dispose();
    VISION_UNIFORMS.uVision.value = 0;
  }

  // ===================================================== input API

  /** drag delta in CSS pixels; precision auto-scales with zoom */
  aim(dx: number, dy: number) {
    if (this.bulletCam.active || this.phase !== "playing") return;
    const radPerPx = (THREE.MathUtils.degToRad(this.fov) / this.height) * 0.85;
    const s = this.def.sniper;
    this.yaw = clamp(this.yaw - dx * radPerPx, THREE.MathUtils.degToRad(s.yawRange[0]) + this.baseYaw(), THREE.MathUtils.degToRad(s.yawRange[1]) + this.baseYaw());
    this.pitch = clamp(this.pitch - dy * radPerPx, THREE.MathUtils.degToRad(s.pitchRange[0]), THREE.MathUtils.degToRad(s.pitchRange[1]));
  }

  private baseYaw() {
    const d = this.tmp.subVectors(this.scenario.focus, this.sniper);
    return Math.atan2(-d.x, -d.z);
  }

  setZoomIndex(i: number) {
    const n = this.loadout.zooms.length;
    const next = ((i % n) + n) % n;
    if (next !== this.zoomIndex) this.audio.ui("zoom");
    this.zoomIndex = next;
  }

  cycleZoom(dir = 1) {
    this.setZoomIndex(this.zoomIndex + dir);
  }

  holdBreath(on: boolean) {
    if (on && (this.exhausted > 0 || this.breath < 0.08)) return;
    if (on && !this.holding) this.audio.breathIn();
    this.holding = on;
  }

  cycleVision() {
    const i = this.visions.indexOf(this.vision);
    this.setVision(this.visions[(i + 1) % this.visions.length]);
  }

  setVision(v: VisionMode) {
    if (!this.visions.includes(v)) return;
    this.vision = v;
    this.audio.ui("vision");
  }

  setQuality(q: Quality) {
    this.quality = q;
    const p = QUALITY[q];
    this.sky.setShadowQuality(p.shadowMap, p.shadows);
    this.post.setEffects({ samples: p.msaa, bloom: p.bloom });
    this.pixelScale = 1;
    this.resize(this.width, this.height);
  }

  // ===================================================== firing

  private euler = new THREE.Euler(0, 0, 0, "YXZ");
  private sightTmp = new THREE.Vector3();
  private sightDir(out = this.sightTmp) {
    this.euler.set(this.pitch + this.swayY, this.yaw + this.swayX, 0, "YXZ");
    return out.set(0, 0, -1).applyEuler(this.euler);
  }

  fire() {
    if (this.phase !== "playing" || this.bulletCam.active || this.cooldown > 0) return;
    const r = this.loadout.rifle;
    this.cooldown = r.cycle;
    this.stats.shots++;
    const sight = this.sightDir(new THREE.Vector3());
    const dir = boreDirection(sight, r.ballistic);
    const origin = this.sniper.clone().addScaledVector(sight, 0.9);
    const p = new Projectile(origin, dir, r.ballistic, this.wind.clone());
    this.projectiles.push(p);
    this.rifle.fire(r.cycle);
    this.audio.shot(this.loadout.suppression, r.id === "sahara");
    this.audio.bolt(r.cycle);

    // shot noise (thunder masks it completely)
    if (!this.scenario.thunderMask && this.loadout.suppression < 0.5) this.guards.emitNoise(this.sniper, 1400, 1, this.sniper);
    if (this.scenario.thunderMask) this.showToast("⚡ الرعد غطّى الطلقة — 100% تخفي");

    // Bullet Cam: predict the outcome against the current world snapshot
    const probe = new Projectile(origin, dir, r.ballistic, this.wind.clone());
    probe.advance(5, (a, b) => this.testSegment(a, b));
    const ph = probe.hit;
    if (ph) {
      const longHead = ph.kind === "guard" && ph.headshot && ph.distance > 350;
      if (longHead || this.scenario.wouldFinish(ph)) {
        this.bulletCam.start(p, ph.distance);
        this.audio.bulletWhoosh();
      }
    }
  }

  // ===================================================== hit testing

  private testSegment(a: THREE.Vector3, b: THREE.Vector3): HitInfo | null {
    let best: HitInfo | null = null;
    let bt = 2;
    const set = (t: number, h: Omit<HitInfo, "distance">) => {
      if (t >= 0 && t < bt) {
        bt = t;
        best = { ...h, distance: 0 };
      }
    };
    const g = this.guards.hitTest(a, b);
    if (g) set(g.t, { kind: g.guard.tag === "hostage" ? "hostage" : "guard", point: g.point, headshot: g.headshot, ref: g.guard, lethal: true });
    for (const v of this.scenario.vehicles) {
      if (v.state === "destroyed") continue;
      const vh = v.hitTest(a, b);
      if (!vh) continue;
      const kind = vh.part === "engine" ? (v.kind === "boat" ? "boat-engine" : "vehicle-engine") : vh.part === "tire" ? "vehicle-tire" : "vehicle-body";
      set(vh.t, { kind, point: vh.point, headshot: false, ref: v, lethal: false });
    }
    const br = this.scenario.barrels?.hitTest(a, b);
    if (br) set(br.t, { kind: "barrel", point: a.clone().lerp(b, br.t), headshot: false, ref: br.index, lethal: false });
    const tf = this.scenario.transformer?.hitTest(a, b) ?? -1;
    if (tf >= 0) set(tf, { kind: "transformer", point: a.clone().lerp(b, tf), headshot: false, lethal: false });
    const s = this.world.segment(a, b);
    if (s) set(s.t, { kind: s.kind === "water" ? "water" : s.kind === "terrain" ? "terrain" : "static", point: s.point, headshot: false, lethal: false });
    return best;
  }

  private resolveHit(hit: HitInfo) {
    const pt = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
    const d = hit.distance;
    const masked = this.scenario.thunderMask;
    switch (hit.kind) {
      case "guard":
      case "hostage": {
        const g = hit.ref as Guard;
        this.guards.kill(g);
        this.fx.impact(pt, "hit");
        this.audio.impact("flesh", d);
        if (hit.kind === "hostage") {
          this.scenario.onHit(hit);
          this.showToast("❌ ضربتي الرهينة!");
          break;
        }
        this.stats.hits++;
        this.stats.kills++;
        this.stats.longest = Math.max(this.stats.longest, d);
        if (hit.headshot) {
          this.stats.headshots++;
          this.audio.headshot();
        }
        // headshot = instant takedown + 2.5x score
        this.stats.score += Math.round((100 + d / 5) * (hit.headshot ? 2.5 : 1));
        this.marker(hit.headshot, d, true);
        // nearby witnesses (fewer if it was a clean silent headshot)
        const radius = hit.headshot && (this.loadout.suppression > 0.5 || masked) ? 10 : 24;
        for (const w of this.guards.alive()) if (w.pos.distanceTo(g.pos) < radius && w.tag !== "hostage") this.guards.setAlerted(w, this.sniper);
        this.scenario.onEvent("guard-killed", g);
        break;
      }
      case "vehicle-engine":
      case "boat-engine": {
        const v = hit.ref as Vehicle;
        this.stats.hits++;
        v.engineHits++;
        this.fx.impact(pt, "metal");
        this.fx.sparks(pt);
        this.audio.impact("metal", d);
        if (v.tag === "vip" || v.tag === "escort") return this.friendlyFire(v);
        if (v.engineHits >= v.engineShots && v.state !== "disabled" && v.state !== "destroyed") {
          if (this.loadout.rifle.id === "sahara") {
            v.destroy();
            this.fx.explosion(pt, 0.8);
            this.audio.explosion(d);
          } else v.disable();
          this.stats.score += 150 + Math.round(d / 4);
          this.stats.longest = Math.max(this.stats.longest, d);
          this.marker(false, d, true);
          this.showToast(v.kind === "boat" ? "🛥️ المحرك تعطّل!" : "🚛 المحرك تهرّس!");
          this.scenario.onEvent("vehicle-disabled", v);
        } else this.marker(false, d, false);
        break;
      }
      case "vehicle-tire": {
        const v = hit.ref as Vehicle;
        this.stats.hits++;
        this.fx.impact(pt, "dust");
        if (v.tag === "vip" || v.tag === "escort") return this.friendlyFire(v);
        if (v.state === "moving" || v.state === "waiting") {
          v.disable();
          this.stats.score += 150 + Math.round(d / 4);
          this.stats.longest = Math.max(this.stats.longest, d);
          this.marker(false, d, true);
          this.showToast("🛞 الرويضة تفرقعات!");
          this.scenario.onEvent("vehicle-disabled", v);
        }
        break;
      }
      case "vehicle-body": {
        const v = hit.ref as Vehicle;
        this.fx.impact(pt, "metal");
        this.audio.impact("metal", d);
        if (v.tag === "vip" || v.tag === "escort") return this.friendlyFire(v);
        this.marker(false, d, false);
        break;
      }
      case "barrel":
        this.stats.hits++;
        this.explodeBarrel(hit.ref as number);
        break;
      case "transformer": {
        const t = this.scenario.transformer;
        if (!t || !t.alive) break;
        t.blowUp();
        this.stats.hits++;
        this.stats.score += 200;
        this.fx.sparks(pt);
        this.fx.explosion(pt, 0.5);
        this.audio.sparks();
        this.audio.explosion(d);
        this.scenario.onEvent("blackout");
        this.guards.emitNoise(pt, 250, 1, pt);
        break;
      }
      case "water":
        this.fx.impact(pt, "water");
        this.audio.impact("water", d);
        break;
      default:
        this.fx.impact(pt, this.def.env === "desert" ? "sand" : "dust");
        this.audio.impact("ground", d);
        if (!masked) this.guards.emitNoise(pt, 14, 1, this.sniper);
    }
    this.scenario.onHit(hit);
  }

  private friendlyFire(v: Vehicle) {
    v.hp--;
    this.stats.score = Math.max(0, this.stats.score - 150);
    this.showToast("🚫 ما تضربش الموكب ديالنا!");
  }

  private explodeBarrel(i: number) {
    const b = this.scenario.barrels;
    if (!b || !b.items[i].alive) return;
    const p = b.items[i].pos.clone().setY(b.items[i].pos.y + 0.6);
    b.remove(i);
    this.fx.explosion(p, 1);
    this.audio.explosion(p.distanceTo(this.sniper));
    this.stats.score += 50;
    for (const g of this.guards.alive()) {
      if (g.pos.distanceTo(p) < 7) {
        this.guards.kill(g);
        if (g.tag === "hostage") {
          this.scenario.onHit({ kind: "hostage", point: g.pos, distance: 0, headshot: false, lethal: true });
          continue;
        }
        this.stats.kills++;
        this.stats.score += 120;
        this.scenario.onEvent("guard-killed", g);
      }
    }
    for (const v of this.scenario.vehicles) {
      if (v.group.position.distanceTo(p) < 8 && v.state !== "destroyed" && v.tag !== "vip" && v.tag !== "escort") {
        v.destroy();
        this.scenario.onEvent("vehicle-destroyed", v);
      }
    }
    // chain reaction
    b.items.forEach((it) => {
      if (it.alive && it.fuse < 0 && it.pos.distanceTo(p) < 6) it.fuse = 0.22 + Math.random() * 0.2;
    });
    this.guards.emitNoise(p, 90, 2, p);
    this.showToast("🔥 برميل تفرقع!");
  }

  private marker(headshot: boolean, distance: number, kill: boolean) {
    this.hitMarker = { id: ++this.toastId, headshot, distance: Math.round(distance), kill };
    this.hitT = 1.4;
  }

  private showToast(text: string) {
    this.toast = { id: ++this.toastId, text };
    this.toastT = 3;
  }

  // ===================================================== frame

  private frame(now: number) {
    const realDt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.realTime += realDt;
    const playing = this.phase === "playing";
    const timeScale = this.bulletCam.active ? BULLET_CAM_SCALE : this.holding ? HOLD_BREATH_SCALE : 1;
    const dt = playing || this.endTimer < 2 ? realDt * timeScale : 0;
    this.time += dt;

    // breath & sway
    if (this.holding) {
      this.breath -= realDt / this.loadout.breathSeconds;
      if (this.breath <= 0) {
        this.breath = 0;
        this.holding = false;
        this.exhausted = 2.5;
        this.showToast("😮‍💨 النفس سالا!");
      }
    } else this.breath = Math.min(1, this.breath + realDt * 0.22);
    this.exhausted = Math.max(0, this.exhausted - realDt);
    const targetHr = this.holding ? 58 : 72 + this.exhausted * 18 + this.detection * 30;
    this.heartRate += (targetHr - this.heartRate) * damp(1.5, realDt);
    const t = this.realTime;
    const amp = 0.0019 * this.loadout.swayMul * (this.holding ? 0.18 : 1) * (1 + this.exhausted * 0.8) * (this.zoomIndex === 0 ? 2 : 1);
    const hb = Math.max(0, Math.sin(t * (this.heartRate / 60) * Math.PI * 2)) ** 8 * 0.25;
    this.swayX = amp * (Math.sin(t * 0.83) + 0.45 * Math.sin(t * 2.17 + 1.3));
    this.swayY = amp * (0.8 * Math.sin(t * 1.21 + 0.7) + 0.35 * Math.sin(t * 3.05) + hb);

    // wind gusts
    const w = this.def.wind;
    const gust = Math.sin(this.time * 0.35) * 0.6 + Math.sin(this.time * 0.9 + 2) * 0.4;
    this.wind.copy(this.windBase).multiplyScalar((w.speed + gust * w.gust) / Math.max(0.1, w.speed));

    // zoom / camera
    const zoom = this.loadout.zooms[this.zoomIndex];
    const wantFov = BASE_FOV / zoom;
    this.fov += (wantFov - this.fov) * damp(10, realDt);
    this.cooldown = Math.max(0, this.cooldown - realDt);

    // simulation
    if (dt > 0) {
      this.guards.update(dt);
      this.scenario.update(dt, this.time);
      // barrel fuses (chain explosions)
      const b = this.scenario.barrels;
      if (b) b.items.forEach((it, i) => {
        if (it.alive && it.fuse >= 0) {
          it.fuse -= dt;
          if (it.fuse < 0) this.explodeBarrel(i);
        }
      });
      for (const p of this.projectiles) {
        if (p.advance(dt, (a, c) => this.testSegment(a, c)) && p.hit) {
          this.resolveHit(p.hit);
          p.hit = null;
        }
      }
      this.projectiles = this.projectiles.filter((p) => !p.done);
    }
    this.fx.update(dt > 0 ? dt : realDt * 0.2, this.camera);

    if (playing) this.updateMission(realDt);
    else this.endTimer += realDt;

    // camera: bullet cam or overwatch
    const sight = this.sightDir();
    if (this.bulletCam.active) {
      const wasImpacted = this.bulletCam.impacted;
      const still = this.bulletCam.update(realDt, dt, this.camera);
      if (!wasImpacted && this.bulletCam.impacted) {
        // cinematic metallic spark + dust burst at the impact point
        const ip = this.bulletCam.impactAt;
        this.fx.sparks(ip);
        this.fx.impact(ip, this.def.env === "desert" ? "sand" : "dust");
      }
      if (!still) this.camera.fov = this.fov;
    } else {
      this.camera.position.copy(this.sniper);
      this.camera.lookAt(this.tmp.copy(this.sniper).add(sight));
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
    const scoped = zoom >= 4 && !this.bulletCam.active;
    this.rifle.update(realDt, this.swayX, this.swayY, scoped ? 1 : 0);
    this.weather.update(this.time, this.camera.position, sight);
    this.weather.setVisible(this.vision !== "thermal");
    this.scenario.setThermal(this.vision === "thermal");

    // rangefinder + hold-over (10 Hz)
    this.sense -= realDt;
    if (this.sense <= 0) {
      this.sense = 0.1;
      const aimDir = this.sightDir();
      this.range = this.world.range(this.sniper, aimDir, 2000, (a, b) => {
        const h = this.testSegment(a, b);
        return h && h.kind !== "terrain" && h.kind !== "static" && h.kind !== "water" ? this.segT(a, b, h) : null;
      });
      this.hold = solveHoldover(this.range ?? 300, this.loadout.rifle.ballistic, this.wind, aimDir);
    }

    // post FX uniforms
    const u = this.post.material.uniforms;
    VISION_UNIFORMS.uVision.value = VISION_INDEX[this.vision];
    u.uVision.value = VISION_INDEX[this.vision];
    u.uTime.value = this.realTime;
    u.uExposure.value = this.def.sky.exposure;
    u.uScoped.value = scoped ? 1 : 0;
    u.uScopeR.value = (Math.min(this.width, this.height) * 0.47) / this.height;
    u.uRain.value = this.def.weather === "rain" || this.def.weather === "storm" ? 1 : 0;
    u.uShimmer.value = this.def.env === "desert" && this.vision === "optical" ? 1 : 0;
    u.uSpeed.value = this.bulletCam.active ? 1 : 0;
    // lightning briefly floods wet roofs & puddles with specular sky light
    this.scene.environmentIntensity = this.baseEnvIntensity * (1 + this.scenario.flash * 5);
    u.uFlash.value = this.scenario.flash;
    this.sky.flash(this.scenario.flash);
    u.uGodray.value = 0;
    if (this.def.env === "desert" && QUALITY[this.quality].godrays && this.vision === "optical") {
      const sp = this.tmp.copy(this.camera.position).addScaledVector(this.sky.sunDir, 1000).project(this.camera);
      if (sp.z < 1 && Math.abs(sp.x) < 1.6 && Math.abs(sp.y) < 1.6) {
        (u.uSun.value as THREE.Vector2).set(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5);
        u.uGodray.value = clamp(1.6 - Math.max(Math.abs(sp.x), Math.abs(sp.y)), 0, 1);
      }
    }
    this.post.setVision(this.vision === "thermal");
    this.sky.setBackgroundVisible(this.vision !== "thermal");
    this.renderer.info.reset();
    this.post.render(realDt, !this.bulletCam.active);
    this.drawCalls = this.renderer.info.render.calls;

    this.audio.update(realDt, (gust + 1) / 2, this.heartRate, this.holding);
    this.updateFps(realDt);
    this.toastT -= realDt;
    if (this.toastT <= 0) this.toast = null;
    this.hitT -= realDt;
    if (this.hitT <= 0) this.hitMarker = null;
    this.hudT -= realDt;
    if (this.hudT <= 0) {
      this.hudT = 1 / 15;
      this.emitHud(zoom, scoped, sight);
    }
  }

  private segT(a: THREE.Vector3, b: THREE.Vector3, h: HitInfo) {
    const len = a.distanceTo(b) || 1;
    return this.tmp.set(h.point.x, h.point.y, h.point.z).distanceTo(a) / len;
  }

  private updateMission(dt: number) {
    const sc = this.scenario;
    // detection meter
    if (sc.detectionMul > 0) {
      const spot = this.guards.spotters();
      if (spot > 0) this.detection += dt * spot * 0.045 * sc.detectionMul;
      else this.detection = Math.max(0, this.detection - dt * 0.05);
      if (this.detection >= 1) this.end("failed", "تكشفتي! الحراس عرفو بلاصتك");
    }
    const timeLeft = this.def.timeLimit - this.time;
    if (sc.status === "success") this.end("success", "");
    else if (sc.status === "failed") this.end("failed", sc.failReason);
    else if (timeLeft <= 0) this.end("failed", "سالا الوقت");
  }

  private end(phase: Phase, reason: string) {
    if (this.phase !== "playing") return;
    this.phase = phase;
    this.endTimer = 0;
    this.holding = false;
    const stealth = !this.guards.everAlerted;
    if (phase === "success") {
      this.stats.score += 1000 + Math.max(0, Math.round((this.def.timeLimit - this.time) * 5));
      if (stealth) this.stats.score = Math.round(this.stats.score * 1.5);
      const acc = this.stats.shots ? this.stats.hits / this.stats.shots : 0;
      this.stats.score += Math.round(acc * 500);
      this.earned = this.def.reward + Math.floor(this.stats.score / 10);
      this.audio.ui("success");
    } else {
      this.earned = Math.floor(this.stats.score / 25);
      this.audio.ui("fail");
    }
    this.failReasonText = reason;
    this.emitHud(this.loadout.zooms[this.zoomIndex], false, this.sightDir());
  }

  private failReasonText = "";
  private baseEnvIntensity = 1;

  private updateFps(dt: number) {
    this.fpsN++;
    this.fpsT += dt;
    if (this.fpsT >= 0.5) {
      this.fps = Math.round(this.fpsN / this.fpsT);
      this.fpsN = 0;
      this.fpsT = 0;
      // adaptive resolution protects the 50-60 FPS target on phones
      if (this.fps < 45 && !this.bulletCam.active) this.lowFps += 0.5;
      else this.lowFps = 0;
      if (this.lowFps >= 2.5 && this.pixelScale > 0.6) {
        this.pixelScale = Math.max(0.6, this.pixelScale - 0.1);
        this.lowFps = 0;
        this.resize(this.width, this.height);
      }
    }
  }

  private emitHud(zoom: number, scoped: boolean, sight: THREE.Vector3) {
    const f = new THREE.Vector3(sight.x, 0, sight.z).normalize();
    const r = new THREE.Vector3(-f.z, 0, f.x);
    const along = this.wind.dot(f);
    const cross = this.wind.dot(r);
    const pxPerMil = (this.height / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) * 0.001;
    this.onHud({
      phase: this.phase,
      failReason: this.failReasonText,
      zoom,
      zooms: this.loadout.zooms,
      scoped,
      vision: this.vision,
      visions: this.visions,
      range: this.range,
      windSpeed: this.wind.length(),
      windScreenAngle: Math.atan2(cross, along),
      holdElevMil: this.hold.elevationMil,
      holdWindMil: this.hold.windageMil,
      pxPerMil,
      swayX: this.swayX,
      swayY: this.swayY,
      breath: this.breath,
      holding: this.holding,
      heartRate: Math.round(this.heartRate),
      objectives: this.scenario.objectives(),
      timeLeft: Math.max(0, this.def.timeLimit - this.time),
      detection: clamp(this.detection, 0, 1),
      score: this.stats.score,
      shots: this.stats.shots,
      hits: this.stats.hits,
      headshots: this.stats.headshots,
      kills: this.stats.kills,
      longest: Math.round(this.stats.longest),
      stealth: !this.guards.everAlerted,
      bolting: this.cooldown > 0,
      bulletCam: this.bulletCam.active,
      thunderMask: this.scenario.thunderMask,
      toast: this.toast,
      hitMarker: this.hitMarker,
      fps: this.fps,
      quality: this.quality,
      drawCalls: this.drawCalls,
      earned: this.earned,
    });
  }
}
