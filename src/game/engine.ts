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
import { applyGrade, ATMOS, GRADES, PostFX } from "./graphics/postfx";
import { loadHDRI, setMaxAnisotropy } from "./graphics/assetLibrary";
import { createSky, type SkyRig } from "./graphics/sky";
import { flashSprite, radialSprite } from "./graphics/textures";
import { VISION_INDEX, VISION_UNIFORMS } from "./graphics/vision";
import { WeatherSystem } from "./graphics/weather";
import { clamp, damp } from "./math";
import { missionById, type MissionDef } from "./missions/missions";
import type { Scenario } from "./missions/scenarios";
import { buildScenario } from "./missions/index";
import { Tracers } from "./effects/tracers";
import { GUNS, gunDamage, type GunDef, type WeaponClass } from "./weapons/guns";
import { GunView } from "./weapons/gunView";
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
  // ---- multi-role combat
  mode: "sniper" | "assault";
  weapon: WeaponClass;
  weapons: WeaponClass[];
  ammo: { mag: number; reserve: number; size: number } | null;
  caliber: string;
  /** compass heading of the view, degrees (0 = north / -Z) */
  heading: number;
  /** Bullet Cam caption: distance + predicted result */
  bulletInfo: { distance: number; label: string } | null;
  reloading: boolean;
  ads: boolean;
  health: number;
  damage: number;
  /** screen-space angle of the last hit (0 = ahead, +right) */
  damageDir: number | null;
  inCover: boolean;
  moving: boolean;
  position: number;
  positions: number;
  canAdvance: boolean;
  nextLabel: string | null;
  zoneLeft: number;
  hitTick: { id: number; kill: boolean; head: boolean } | null;
  /** teammate pings: screen px */
  marks: { x: number; y: number; d: number; alerted: boolean }[];
  team: { engage: number; supply: number };
}

/** what happened, for the AI teammate (voice) */
export interface TeamEvent {
  type:
    | "start"
    | "kill"
    | "headshot"
    | "longshot"
    | "hurt"
    | "critical"
    | "reload"
    | "empty"
    | "zone-clear"
    | "advance"
    | "contact"
    | "vehicle"
    | "teammate-kill"
    | "hostage"
    | "success"
    | "failed";
  /** short English description with numbers, for the model */
  detail: string;
  priority: number;
}

export interface Situation {
  mission: string;
  place: string;
  mode: string;
  phase: Phase;
  timeLeftSec: number;
  health: number;
  weapon: string;
  ammo: string;
  inCover: boolean;
  position: string;
  canAdvance: boolean;
  nextPosition: string | null;
  enemiesLeftHere: number;
  enemiesLeftTotal: number;
  objectives: string[];
  contacts: { clock: number; distanceM: number; where: string; alerted: boolean; peeking: boolean }[];
  wind: string;
  zoom: number;
  vision: VisionMode;
  teammate: { engageReady: boolean; resupplyReady: boolean };
}

export interface EngineOptions {
  missionId: MissionId;
  armory: ArmoryState;
  quality: Quality;
  audio: TacticalAudio;
  onHud: (s: HudState) => void;
  onTeamEvent?: (e: TeamEvent) => void;
}

const BASE_FOV = 62;
const TEAM_ENGAGE_CD = 14;
const TEAM_SUPPLY_CD = 40;

/** per-mission HDRI exposure matching (background / IBL / fog blend) */
const HDRI_LOOK: Record<MissionId, { background: number; environment: number; fogBlend: number }> = {
  tangier: { background: 0.11, environment: 0.3, fogBlend: 0.55 },
  atlas: { background: 0.9, environment: 0.85, fogBlend: 0.75 },
  merzouga: { background: 0.8, environment: 0.75, fogBlend: 0.35 },
  casablanca: { background: 0.4, environment: 0.3, fogBlend: 0.12 },
  toubkal: { background: 0.07, environment: 0.05, fogBlend: 0 },
  fes: { background: 0.75, environment: 1.05, fogBlend: 0.4 },
  tangier_raid: { background: 0.35, environment: 0.28, fogBlend: 0.12 },
};

/** bloom strength per mission: moody night port, bright desert sun */
const BLOOM: Record<MissionId, number> = { tangier: 0.22, atlas: 0.35, merzouga: 0.6, casablanca: 0.22, toubkal: 0.45, fes: 0.5, tangier_raid: 0.26 };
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

  // ---- multi-role combat state
  private mode: "sniper" | "assault";
  private weapons: WeaponClass[];
  private weapon: WeaponClass;
  private gunViews: Partial<Record<GunDef["cls"], GunView>> = {};
  private ammo: Record<GunDef["cls"], { mag: number; reserve: number }>;
  private sniperAmmo = { mag: 5, reserve: 20 };
  private bulletInfo: HudState["bulletInfo"] = null;
  private shotMeta = new WeakMap<Projectile, GunDef>();
  private triggerDown = false;
  private ads = false;
  private reloadT = 0;
  private sinceShot = 9;
  private recoilAcc = 0;
  private health = 100;
  private sinceHurt = 9;
  private damageFlash = 0;
  private damageDir: number | null = null;
  private crouched = false;
  private crouchAmt = 0;
  private posIndex = 0;
  private move: { from: THREE.Vector3; to: THREE.Vector3; t: number; dur: number } | null = null;
  private foes = new Map<Guard, { cd: number; burst: number; bt: number }>();
  private tracers = new Tracers(48);
  private flashTex: THREE.Texture;
  private hitTick: HudState["hitTick"] = null;
  private hitTickT = 0;
  private teamEngageCd = 4;
  private teamSupplyCd = 0;
  private teamShot: { g: Guard; t: number } | null = null;
  private markUntil = 0;
  private marked: Guard[] = [];
  private onTeamEvent?: (e: TeamEvent) => void;
  private contactTold = false;
  private hurtTold = 0;

  constructor(canvas: HTMLCanvasElement, opts: EngineOptions) {
    this.def = missionById(opts.missionId);
    this.audio = opts.audio;
    this.onHud = opts.onHud;
    this.quality = opts.quality;
    this.loadout = loadoutFor(opts.armory);
    this.onTeamEvent = opts.onTeamEvent;
    this.mode = this.def.mode ?? "sniper";
    this.weapons = this.def.weapons ?? ["sniper"];
    this.weapon = this.weapons[0];
    this.ammo = { ar: { mag: GUNS.ar.mag, reserve: GUNS.ar.reserve }, smg: { mag: GUNS.smg.mag, reserve: GUNS.smg.reserve } };
    this.sniperAmmo = { mag: this.loadout.rifle.mag, reserve: this.loadout.rifle.mag * 4 };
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

    const p0 = this.def.positions?.[0];
    if (p0) this.sniper.set(p0.x, p0.y, p0.z);
    else this.sniper.set(this.def.sniper.x, this.def.sniper.y, this.def.sniper.z);
    this.guards = new GuardSystem(24, this.sniper);
    this.scene.add(this.guards.group);
    this.fx = new FX(radialSprite("rgba(255,255,255,1)", "rgba(255,220,180,0.6)"), radialSprite("rgba(255,255,255,0.9)", "rgba(220,220,220,0.35)"));
    this.scene.add(this.fx.group);

    this.scenario = buildScenario(this.def.id, {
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
    this.flashTex = flashSprite();
    this.rifle = new RifleView(this.loadout.rifle.id, this.sky.envTexture, this.flashTex);
    this.scene.add(this.tracers.lines);
    this.post = new PostFX(this.renderer, this.scene, this.camera, this.rifle.scene, this.rifle.camera, { samples: q.msaa, bloom: q.bloom, ao: q.ao, fogSteps: q.fogSteps });
    this.post.bloomStrength = BLOOM[this.def.id];
    this.syncAtmos();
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
    if (this.weapon !== "sniper") this.equip(this.weapon, true);
    this.teamEvent("start", `Mission start: ${this.def.titleFr}. ${this.mode === "assault" ? `Assault, ${this.def.positions?.length ?? 1} cover points, enemies shoot back.` : "Sniper overwatch."} Weapon: ${this.weaponName()}.`, 3);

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
      this.syncAtmos();
    });
  }

  /** height fog / fog banks follow the mission's haze colour and the real sun */
  private syncAtmos() {
    const fog = this.scene.fog as THREE.FogExp2;
    this.post.setAtmos(ATMOS[this.def.id], fog.color, this.sky.sunDir, new THREE.Color(this.def.sky.sun));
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
    Object.values(this.gunViews).forEach((g) => g?.dispose());
    this.tracers.dispose();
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
    if (this.weapon !== "sniper") {
      this.setAds(!this.ads);
      return;
    }
    this.setZoomIndex(this.zoomIndex + dir);
  }

  /** aim down sights (assault weapons) */
  setAds(on: boolean) {
    if (this.weapon === "sniper" || this.move) return;
    if (on !== this.ads) this.audio.ui("zoom");
    this.ads = on;
    if (on) this.crouched = false;
  }

  holdBreath(on: boolean) {
    if (this.weapon !== "sniper") return;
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
    this.post.setEffects({ samples: p.msaa, bloom: p.bloom, ao: p.ao, fogSteps: p.fogSteps });
    this.pixelScale = 1;
    this.resize(this.width, this.height);
  }

  // ===================================================== multi-role controls

  private gunDef(): GunDef | null {
    return this.weapon === "sniper" ? null : GUNS[this.weapon];
  }

  private weaponName(w = this.weapon) {
    return w === "sniper" ? this.loadout.rifle.name : GUNS[w].name;
  }

  private equip(w: WeaponClass, silent = false) {
    this.weapon = w;
    this.ads = false;
    this.triggerDown = false;
    this.reloadT = 0;
    this.zoomIndex = 0;
    this.holding = false;
    for (const [cls, v] of Object.entries(this.gunViews)) v?.setActive(cls === w);
    if (w === "sniper") this.rifle.setHidden(false);
    else {
      this.rifle.setHidden(true);
      let v = this.gunViews[w];
      if (!v) {
        v = new GunView(GUNS[w], this.rifle.camera, this.flashTex);
        this.gunViews[w] = v;
      }
      v.setActive(true);
    }
    this.cooldown = 0.45;
    if (!silent) {
      this.audio.ui("select");
      this.showToast(`🔁 ${this.weaponName()}`);
    }
  }

  switchWeapon(to?: WeaponClass) {
    if (this.phase !== "playing" || this.bulletCam.active) return;
    const next = to ?? this.weapons[(this.weapons.indexOf(this.weapon) + 1) % this.weapons.length];
    if (!this.weapons.includes(next) || next === this.weapon) return;
    this.equip(next);
  }

  /** hold-to-fire for automatic weapons (sniper fires on press) */
  trigger(down: boolean) {
    this.triggerDown = down;
    if (down && this.weapon === "sniper") this.fire();
    else if (down) this.fireGun();
  }

  private reloadSniper() {
    const a = this.sniperAmmo;
    if (this.reloadT > 0 || a.mag >= this.loadout.rifle.mag || a.reserve <= 0) return;
    this.reloadT = 2.6;
    this.audio.reload(2.6);
    this.showToast("🔄 شارجور جديد");
  }

  reload() {
    if (this.weapon === "sniper") {
      this.reloadSniper();
      return;
    }
    const g = this.gunDef();
    if (!g || this.reloadT > 0) return;
    const a = this.ammo[g.cls];
    if (a.mag >= g.mag || a.reserve <= 0) return;
    this.reloadT = g.reload;
    this.ads = false;
    this.gunViews[g.cls]?.reload(g.reload);
    this.audio.reload(g.reload);
    this.teamEvent("reload", `Player reloading ${g.name} (${a.reserve} rounds in reserve).`, 1);
  }

  toggleCover() {
    if (this.mode !== "assault" || this.move) return;
    this.crouched = !this.crouched;
    if (this.crouched) this.ads = false;
  }

  private zoneAlive(z: number) {
    let n = 0;
    for (const g of this.guards.guards) if (g.alive && g.zone === z && g.tag !== "hostage" && !g.attach) n++;
    return n;
  }

  /** push to the next cover point once the current zone is clear */
  advance(): boolean {
    const ps = this.def.positions;
    if (!ps || this.move || this.phase !== "playing" || this.posIndex >= ps.length - 1) return false;
    const left = this.zoneAlive(this.posIndex);
    if (left > 0) {
      this.showToast(`⛔ باقي ${left} فهاد المنطقة`);
      return false;
    }
    const to = ps[this.posIndex + 1];
    const from = this.sniper.clone();
    const dest = new THREE.Vector3(to.x, to.y, to.z);
    this.move = { from, to: dest, t: 0, dur: clamp(from.distanceTo(dest) / 9, 1.6, 5) };
    this.crouched = false;
    this.ads = false;
    this.holding = false;
    this.zoomIndex = 0;
    this.showToast(`🏃 تقدّم ← ${to.label}`);
    return true;
  }

  private arrive() {
    const ps = this.def.positions;
    if (!ps || !this.move) return;
    this.sniper.copy(this.move.to);
    this.move = null;
    this.posIndex++;
    this.guards.setTarget(this.sniper);
    // the zone ahead reacts to the breach
    for (const g of this.guards.guards) if (g.alive && g.tag !== "hostage" && g.zone === this.posIndex) this.guards.setAlerted(g, this.sniper);
    this.scenario.onEvent("advance", this.posIndex);
    this.crouched = true;
    const lbl = ps[this.posIndex].label;
    this.showToast(`📍 ${lbl}`);
    this.teamEvent("advance", `Player reached cover point ${this.posIndex + 1}/${ps.length}: "${lbl}". ${this.zoneAlive(this.posIndex)} hostiles in this zone, now alerted.`, 3);
  }

  private eye(out = new THREE.Vector3()) {
    return out.copy(this.sniper).setY(this.sniper.y - this.crouchAmt * 0.78);
  }

  private fireGun() {
    const g = this.gunDef();
    if (!g || this.phase !== "playing" || this.bulletCam.active || this.cooldown > 0 || this.reloadT > 0 || this.move) return;
    const a = this.ammo[g.cls];
    if (a.mag <= 0) {
      this.cooldown = 0.25;
      if (a.reserve > 0) this.reload();
      else {
        this.audio.dryFire();
        this.teamEvent("empty", `Player is OUT of ammo for ${g.name}.`, 3);
      }
      return;
    }
    a.mag--;
    this.cooldown = 60 / g.rpm;
    this.sinceShot = 0;
    this.crouched = false;
    this.stats.shots++;
    const sight = this.sightDir(new THREE.Vector3());
    const spread = ((this.ads ? g.adsSpread : g.hipSpread) / 1000) * (this.crouchAmt > 0.3 ? 1.3 : 1);
    const r = Math.sqrt(Math.random()) * spread;
    const th = Math.random() * Math.PI * 2;
    const up = Math.abs(sight.y) > 0.98 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(sight, up).normalize();
    const up2 = new THREE.Vector3().crossVectors(right, sight);
    const dir = sight.clone().addScaledVector(right, Math.cos(th) * r).addScaledVector(up2, Math.sin(th) * r).normalize();
    const eye = this.eye(new THREE.Vector3());
    const origin = eye.clone().addScaledVector(dir, 0.6);
    const p = new Projectile(origin, dir, g.ballistic, this.wind.clone().multiplyScalar(0.2), 700);
    this.projectiles.push(p);
    this.shotMeta.set(p, g);
    // recoil climb (recovers when the trigger is released)
    const k = this.ads ? 0.7 : 1;
    this.pitch += g.recoil.v * k;
    this.yaw += (Math.random() - 0.45) * 2 * g.recoil.h * k;
    this.recoilAcc += g.recoil.v * k;
    this.gunViews[g.cls]?.fire();
    this.audio.gun(g.cls);
    if (this.stats.shots % 2 === 0) {
      const muzzle = eye.clone().addScaledVector(right, this.ads ? 0.02 : 0.14).addScaledVector(up2, this.ads ? -0.06 : -0.12).addScaledVector(dir, 0.9);
      this.tracers.fire(muzzle, eye.clone().addScaledVector(dir, 220), "#ffd08a", 900);
    }
    this.guards.emitNoise(this.sniper, 140 * (1 - g.suppression), 2, this.sniper);
    if (a.mag === 0 && a.reserve > 0) this.reload();
  }

  // ===================================================== AI teammate ("صقر 2")

  private teamEvent(type: TeamEvent["type"], detail: string, priority: number) {
    this.onTeamEvent?.({ type, detail, priority });
  }

  private teammatePos(out = new THREE.Vector3()) {
    const f = this.tmp.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const r = new THREE.Vector3(-f.z, 0, f.x);
    if (this.mode === "assault") return out.copy(this.sniper).addScaledVector(r, 1.8).addScaledVector(f, -1.2);
    return out.copy(this.sniper).addScaledVector(r, 22).add(new THREE.Vector3(0, 3, 6));
  }

  private hostiles() {
    return this.guards.guards.filter((g) => g.alive && g.tag !== "hostage" && g.tag !== "vip" && g.tag !== "escort");
  }

  private clockOf(p: THREE.Vector3) {
    const d = this.tmp.subVectors(p, this.sniper);
    let rel = Math.atan2(-d.x, -d.z) - this.yaw;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    const c = Math.round(-rel / (Math.PI / 6));
    return ((c % 12) + 12) % 12 || 12;
  }

  private los(a: THREE.Vector3, b: THREE.Vector3) {
    return !this.world.segment(a, b);
  }

  /** voice tool: teammate takes the shot (cooldown) */
  teamEngage(): { ok: boolean; result: string } {
    if (this.phase !== "playing") return { ok: false, result: "mission over" };
    if (this.teamEngageCd > 0) return { ok: false, result: `teammate rifle cycling, ready in ${Math.ceil(this.teamEngageCd)} s` };
    const tp = this.teammatePos(new THREE.Vector3());
    const maxD = this.mode === "assault" ? 160 : 900;
    const chest = new THREE.Vector3();
    const cands = this.hostiles()
      .map((g) => ({ g, d: g.pos.distanceTo(tp) }))
      .filter(({ g, d }) => d < maxD && this.los(tp, chest.copy(g.pos).setY(g.pos.y + 1.3)) && (this.mode !== "assault" || g.zone <= this.posIndex + 1))
      .sort((a, b) => (a.g.state === "alerted" ? 0 : 1) - (b.g.state === "alerted" ? 0 : 1) || a.d - b.d);
    if (!cands.length) return { ok: false, result: "no hostile in the teammate's line of sight" };
    const g = cands[0].g;
    this.teamShot = { g, t: 0.45 };
    this.teamEngageCd = TEAM_ENGAGE_CD;
    return { ok: true, result: `engaging hostile at your ${this.clockOf(g.pos)} o'clock, ${Math.round(g.pos.distanceTo(this.sniper))} m` };
  }

  /** voice tool: ping every hostile within 400 m for 10 s */
  teamMark(): { count: number; contacts: Situation["contacts"] } {
    this.marked = this.hostiles().filter((g) => g.pos.distanceTo(this.sniper) < 400 && (this.mode !== "assault" || g.zone <= this.posIndex));
    this.markUntil = this.realTime + 10;
    if (this.marked.length) this.showToast(`📍 صقر 2 علّم ${this.marked.length} أهداف`);
    return { count: this.marked.length, contacts: this.contacts(8) };
  }

  /** voice tool: toss a magazine pair + field dressing */
  teamResupply(): { ok: boolean; result: string } {
    if (this.teamSupplyCd > 0) return { ok: false, result: `resupply ready in ${Math.ceil(this.teamSupplyCd)} s` };
    this.teamSupplyCd = TEAM_SUPPLY_CD;
    const g = this.gunDef();
    const heal = Math.min(100, this.health + 35) - this.health;
    this.health += heal;
    if (g) this.ammo[g.cls].reserve += g.mag * 2;
    else if (this.weapons.includes("ar")) this.ammo.ar.reserve += GUNS.ar.mag * 2;
    this.showToast("🎒 صقر 2: رصاص + بانسمان");
    return { ok: true, result: `gave ${g ? g.mag * 2 + " rounds for " + g.name : "AR magazines"} and healed ${Math.round(heal)} HP` };
  }

  private contacts(n: number): Situation["contacts"] {
    return this.hostiles()
      .map((g) => ({ g, d: g.pos.distanceTo(this.sniper) }))
      .filter(({ g, d }) => d < 1000 && (this.mode !== "assault" || g.zone <= this.posIndex + 1))
      .sort((a, b) => a.d - b.d)
      .slice(0, n)
      .map(({ g, d }) => ({
        clock: this.clockOf(g.pos),
        distanceM: Math.round(d),
        where: g.attach ? "in a vehicle" : g.pos.y - this.sniper.y > 2 ? "elevated (rooftop/balcony/container top)" : g.pos.y > 3 ? "on a rooftop" : "ground level",
        alerted: g.state === "alerted",
        peeking: g.state === "alerted" && g.crouch < 0.5,
      }));
  }

  /** voice tool: everything the teammate needs to call the fight */
  situation(): Situation {
    const ps = this.def.positions;
    const g = this.gunDef();
    const a = g ? this.ammo[g.cls] : null;
    const w = this.wind.length();
    return {
      mission: `${this.def.titleFr} (${this.def.titleAr})`,
      place: this.def.place,
      mode: this.mode,
      phase: this.phase,
      timeLeftSec: Math.round(Math.max(0, this.def.timeLimit - this.time)),
      health: Math.round(this.health),
      weapon: this.weaponName(),
      ammo: a ? `${a.mag}/${a.reserve}` : this.cooldown > 0 ? "bolting" : "ready",
      inCover: this.crouched,
      position: ps ? ps[this.posIndex].label : "sniper nest",
      canAdvance: !!ps && this.posIndex < ps.length - 1 && this.zoneAlive(this.posIndex) === 0,
      nextPosition: ps?.[this.posIndex + 1]?.label ?? null,
      enemiesLeftHere: this.mode === "assault" ? this.zoneAlive(this.posIndex) : this.hostiles().length,
      enemiesLeftTotal: this.hostiles().length,
      objectives: this.scenario.objectives().map((o) => `${o.state === "done" ? "[done]" : o.state === "failed" ? "[failed]" : "[active]"} ${o.label}${o.progress ? " " + o.progress : ""}`),
      contacts: this.contacts(6),
      wind: `${w.toFixed(1)} m/s from ${this.clockOf(this.tmp.copy(this.sniper).sub(this.wind))} o'clock`,
      zoom: this.weapon === "sniper" ? this.loadout.zooms[this.zoomIndex] : this.ads ? (g?.ads ?? 1) : 1,
      vision: this.vision,
      teammate: { engageReady: this.teamEngageCd <= 0, resupplyReady: this.teamSupplyCd <= 0 },
    };
  }

  private updateTeam(dt: number) {
    this.teamEngageCd = Math.max(0, this.teamEngageCd - dt);
    this.teamSupplyCd = Math.max(0, this.teamSupplyCd - dt);
    if (!this.teamShot) return;
    this.teamShot.t -= dt;
    if (this.teamShot.t > 0) return;
    const g = this.teamShot.g;
    this.teamShot = null;
    if (!g.alive) return;
    const tp = this.teammatePos(new THREE.Vector3());
    const head = new THREE.Vector3(g.pos.x, g.pos.y + 1.4, g.pos.z);
    this.tracers.fire(tp, head, "#9fe0ff", 1100);
    this.audio.enemyShot(Math.min(60, tp.distanceTo(this.sniper)));
    this.guards.kill(g);
    this.fx.impact(head, "hit");
    this.stats.score += 60;
    this.showToast("🎯 صقر 2: تحيّد!");
    for (const w of this.guards.alive()) if (w.pos.distanceTo(g.pos) < 18 && w.tag !== "hostage") this.guards.setAlerted(w, tp);
    this.scenario.onEvent("guard-killed", g);
    this.teamEvent("teammate-kill", `Teammate (you) neutralised a hostile at ${Math.round(g.pos.distanceTo(this.sniper))} m. ${this.hostiles().length} hostiles left.`, 2);
  }

  // ===================================================== return fire (assault)

  private hurt(dmg: number, from: THREE.Vector3) {
    this.health = Math.max(0, this.health - dmg);
    this.sinceHurt = 0;
    this.damageFlash = Math.min(1, this.damageFlash + 0.55);
    const d = this.tmp.subVectors(from, this.sniper);
    let rel = Math.atan2(-d.x, -d.z) - this.yaw;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    this.damageDir = -rel;
    this.audio.hurt();
    if (this.health <= 0) {
      this.end("failed", "طحتي فالمعركة — صقر 2 ما لحقش عليك");
      return;
    }
    if (this.health < 35 && this.realTime - this.hurtTold > 6) {
      this.hurtTold = this.realTime;
      this.teamEvent("critical", `Player badly hit! Health ${Math.round(this.health)}%. Shooter at ${this.clockOf(from)} o'clock.`, 4);
    } else if (this.realTime - this.hurtTold > 9) {
      this.hurtTold = this.realTime;
      this.teamEvent("hurt", `Player taking fire from ${this.clockOf(from)} o'clock, health ${Math.round(this.health)}%.`, 2);
    }
  }

  private enemyFire(dt: number) {
    if (this.mode !== "assault") return;
    const head = this.eye(new THREE.Vector3());
    const exposed = !(this.crouched && this.sinceShot > 0.5) || !!this.move;
    for (const g of this.guards.guards) {
      if (!g.alive || g.tag === "hostage" || g.state !== "alerted" || g.zone > this.posIndex) continue;
      let st = this.foes.get(g);
      if (!st) {
        st = { cd: 1.2 + Math.random() * 1.6, burst: 0, bt: 0 };
        this.foes.set(g, st);
        if (!this.contactTold) {
          this.contactTold = true;
          this.teamEvent("contact", `Contact! Hostiles engaging from ${this.clockOf(g.pos)} o'clock, ${Math.round(g.pos.distanceTo(this.sniper))} m.`, 3);
        }
      }
      if (g.crouch > 0.5 && st.burst === 0) continue;
      st.cd -= dt;
      if (st.burst > 0) {
        st.bt -= dt;
        if (st.bt <= 0) {
          st.burst--;
          st.bt = 0.12;
          const muzzle = new THREE.Vector3(g.pos.x + Math.sin(g.yaw) * 0.4, g.pos.y + 1.4, g.pos.z + Math.cos(g.yaw) * 0.4);
          const d = muzzle.distanceTo(head);
          const p = exposed ? 0.3 * clamp(1.2 - d / 90, 0.18, 1) * (this.move ? 0.55 : 1) : 0;
          const hit = Math.random() < p;
          const miss = hit ? 0.15 : 0.6 + Math.random() * 1.6;
          const target = head.clone().add(new THREE.Vector3((Math.random() - 0.5) * 2 * miss, (Math.random() - 0.6) * miss, (Math.random() - 0.5) * 2 * miss));
          const beyond = target.clone().sub(muzzle).normalize().multiplyScalar(d + 25).add(muzzle);
          this.tracers.fire(muzzle, hit ? target : beyond, "#ff8a4a", 650);
          this.fx.emit(true, { count: 3, pos: muzzle, speed: 1.5, color: new THREE.Color(4, 2, 0.6), size: 0.35, grow: 1, life: 0.06, spread: 0.1 });
          this.audio.enemyShot(d);
          if (hit) this.hurt(9 + Math.random() * 7, g.pos);
          else if (miss < 1.4 && Math.random() < 0.5) this.audio.whiz();
        }
      } else if (st.cd <= 0) {
        st.cd = 1.5 + Math.random() * 1.8;
        const muzzle = new THREE.Vector3(g.pos.x, g.pos.y + 1.4, g.pos.z);
        if (muzzle.distanceTo(head) < 220 && this.los(muzzle, head.clone().setY(head.y + (exposed ? 0 : 0.8)))) st.burst = 3 + Math.floor(Math.random() * 3);
      }
    }
  }

  // ===================================================== firing

  private euler = new THREE.Euler(0, 0, 0, "YXZ");
  private sightTmp = new THREE.Vector3();
  private sightDir(out = this.sightTmp) {
    this.euler.set(this.pitch + this.swayY, this.yaw + this.swayX, 0, "YXZ");
    return out.set(0, 0, -1).applyEuler(this.euler);
  }

  fire() {
    if (this.weapon !== "sniper") {
      this.fireGun();
      return;
    }
    if (this.phase !== "playing" || this.bulletCam.active || this.cooldown > 0 || this.move || this.reloadT > 0) return;
    if (this.sniperAmmo.mag <= 0) {
      if (this.sniperAmmo.reserve > 0) this.reloadSniper();
      else this.audio.dryFire();
      return;
    }
    this.sniperAmmo.mag--;
    this.crouched = false;
    this.sinceShot = 0;
    const r = this.loadout.rifle;
    this.cooldown = r.cycle;
    this.stats.shots++;
    const sight = this.sightDir(new THREE.Vector3());
    const dir = boreDirection(sight, r.ballistic);
    const origin = this.eye().addScaledVector(sight, 0.9);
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
        this.bulletInfo = {
          distance: Math.round(ph.distance),
          label: ph.headshot ? "ضربة رأس !" : ph.kind === "vehicle-tire" ? "الرويضة !" : ph.kind.endsWith("engine") ? "المحرك !" : ph.kind === "transformer" ? "الترانسفو !" : "إصابة !",
        };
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

  private resolveHit(hit: HitInfo, gun?: GunDef) {
    const pt = new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z);
    const d = hit.distance;
    const masked = this.scenario.thunderMask;
    switch (hit.kind) {
      case "guard":
      case "hostage": {
        const g = hit.ref as Guard;
        if (gun && hit.kind === "guard") {
          // assault rounds chip away at 100 HP; headshots multiply
          g.hp -= gunDamage(gun, d, hit.headshot);
          if (g.hp > 0) {
            this.stats.hits++;
            this.fx.impact(pt, "hit");
            this.audio.impact("flesh", d);
            this.guards.setAlerted(g, this.sniper);
            this.tickMarker(false, hit.headshot);
            break;
          }
          this.tickMarker(true, hit.headshot);
        }
        this.guards.kill(g);
        this.fx.impact(pt, "hit");
        this.audio.impact("flesh", d);
        if (hit.kind === "hostage") {
          this.scenario.onHit(hit);
          this.showToast("❌ ضربتي الرهينة!");
          this.teamEvent("hostage", "Player shot the HOSTAGE.", 4);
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
        if (hit.headshot && d > 60) this.teamEvent("headshot", `Player headshot kill at ${Math.round(d)} m with ${this.weaponName()}. ${this.hostiles().length} hostiles left.`, d > 400 ? 3 : 2);
        else if (d > 400) this.teamEvent("longshot", `Player long-range kill at ${Math.round(d)} m.`, 2);
        else this.teamEvent("kill", `Player killed a hostile at ${Math.round(d)} m${hit.headshot ? " (headshot)" : ""}. ${this.mode === "assault" ? this.zoneAlive(this.posIndex) + " left in this zone" : this.hostiles().length + " hostiles left"}.`, 1);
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
          this.teamEvent("vehicle", `Player disabled a ${v.kind} engine at ${Math.round(d)} m.`, 3);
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

  private tickMarker(kill: boolean, head: boolean) {
    this.hitTick = { id: ++this.toastId, kill, head };
    this.hitTickT = 0.25;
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
    const timeScale = this.bulletCam.active ? BULLET_CAM_SCALE : this.holding && this.weapon === "sniper" ? HOLD_BREATH_SCALE : 1;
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
    const gunDef = this.gunDef();
    const amp = gunDef
      ? 0.0007 * (this.ads ? 0.5 : 1) * (1 + (1 - this.health / 100) * 0.8)
      : 0.0019 * this.loadout.swayMul * (this.holding ? 0.18 : 1) * (1 + this.exhausted * 0.8) * (this.zoomIndex === 0 ? 2 : 1);
    const hb = Math.max(0, Math.sin(t * (this.heartRate / 60) * Math.PI * 2)) ** 8 * 0.25;
    this.swayX = amp * (Math.sin(t * 0.83) + 0.45 * Math.sin(t * 2.17 + 1.3));
    this.swayY = amp * (0.8 * Math.sin(t * 1.21 + 0.7) + 0.35 * Math.sin(t * 3.05) + hb);

    // wind gusts
    const w = this.def.wind;
    const gust = Math.sin(this.time * 0.35) * 0.6 + Math.sin(this.time * 0.9 + 2) * 0.4;
    this.wind.copy(this.windBase).multiplyScalar((w.speed + gust * w.gust) / Math.max(0.1, w.speed));

    // zoom / camera
    const zoom = gunDef ? (this.ads ? gunDef.ads : 1) : this.loadout.zooms[this.zoomIndex];
    const wantFov = BASE_FOV / zoom;
    this.fov += (wantFov - this.fov) * damp(gunDef ? 16 : 10, realDt);
    this.cooldown = Math.max(0, this.cooldown - realDt);

    // ---- multi-role combat (real time)
    if (playing) {
      if (this.triggerDown && gunDef) this.fireGun();
      if (this.reloadT > 0) {
        this.reloadT -= realDt;
        if (this.reloadT <= 0) {
          const size = gunDef ? gunDef.mag : this.loadout.rifle.mag;
          const a = gunDef ? this.ammo[gunDef.cls] : this.sniperAmmo;
          const take = Math.min(size - a.mag, a.reserve);
          a.mag += take;
          a.reserve -= take;
          this.reloadT = 0;
        }
      } else if (!gunDef && this.sniperAmmo.mag === 0 && this.sniperAmmo.reserve > 0 && this.cooldown <= 0) this.reloadSniper();
      this.sinceShot += realDt;
      if (this.sinceShot > 0.12 && this.recoilAcc > 0) {
        const rec = this.recoilAcc * Math.min(1, realDt * 7);
        this.pitch -= rec * 0.75;
        this.recoilAcc -= rec;
      }
      this.sinceHurt += realDt;
      if (this.sinceHurt > 4 && this.health < 100) this.health = Math.min(100, this.health + 24 * realDt);
      if (this.move) {
        this.move.t += realDt;
        const f = Math.min(1, this.move.t / this.move.dur);
        const e = f * f * (3 - 2 * f);
        this.sniper.lerpVectors(this.move.from, this.move.to, e);
        this.sniper.y += Math.abs(Math.sin(this.move.t * 9)) * 0.06;
        if (f >= 1) this.arrive();
      }
      // zone cleared → radio + toast
      if (this.mode === "assault" && this.def.positions && this.posIndex !== this.clearedTold && !this.move && this.zoneAlive(this.posIndex) === 0) {
        this.clearedTold = this.posIndex;
        const next = this.def.positions[this.posIndex + 1];
        if (next) {
          this.showToast(`✔ المنطقة نقية — تقدّم ← ${next.label}`);
          this.teamEvent("zone-clear", `Zone ${this.posIndex + 1} clear. Player can now advance to "${next.label}".`, 3);
        }
      }
    }
    this.damageFlash = Math.max(0, this.damageFlash - realDt * 0.9);
    this.crouchAmt += ((this.crouched ? 1 : 0) - this.crouchAmt) * damp(8, realDt);
    this.hitTickT -= realDt;
    if (this.hitTickT <= 0) this.hitTick = null;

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
          this.resolveHit(p.hit, this.shotMeta.get(p));
          p.hit = null;
        }
      }
      if (playing) {
        this.enemyFire(dt);
        this.updateTeam(dt);
      }
      this.projectiles = this.projectiles.filter((p) => !p.done);
    }
    this.fx.update(dt > 0 ? dt : realDt * 0.2, this.camera);
    this.tracers.update(dt > 0 ? dt : realDt * 0.2);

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
      this.eye(this.camera.position);
      this.camera.lookAt(this.tmp.copy(this.camera.position).add(sight));
      this.camera.fov = this.fov;
      this.camera.updateProjectionMatrix();
    }
    const scoped = !gunDef && zoom >= 4 && !this.bulletCam.active;
    this.rifle.update(realDt, this.swayX, this.swayY, scoped ? 1 : 0);
    if (gunDef) this.gunViews[gunDef.cls]?.update(realDt, this.swayX, this.swayY, this.ads ? 1 : 0, this.move ? 1 : 0);
    this.weather.update(this.time, this.camera.position, sight);
    this.weather.setVisible(this.vision !== "thermal");
    this.scenario.setThermal(this.vision === "thermal");

    // rangefinder + hold-over (10 Hz)
    this.sense -= realDt;
    if (this.sense <= 0) {
      this.sense = 0.1;
      const aimDir = this.sightDir();
      this.range = this.world.range(this.eye(), aimDir, 2000, (a, b) => {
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
    u.uDamage.value = this.mode === "assault" ? Math.max(0, 1 - this.health / 45) * 0.8 : 0;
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

  private clearedTold = -1;

  private end(phase: Phase, reason: string) {
    if (this.phase !== "playing") return;
    this.phase = phase;
    this.triggerDown = false;
    this.teamEvent(phase === "success" ? "success" : "failed", phase === "success" ? "MISSION SUCCESS." : `MISSION FAILED: ${reason}`, 5);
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
    this.emitHud(this.gunDef() ? 1 : this.loadout.zooms[this.zoomIndex], false, this.sightDir());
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

  private combatHud() {
    const g = this.gunDef();
    const a = g ? this.ammo[g.cls] : this.sniperAmmo;
    const ps = this.def.positions;
    const marks: HudState["marks"] = [];
    if (this.realTime < this.markUntil) {
      const v = new THREE.Vector3();
      for (const m of this.marked) {
        if (!m.alive) continue;
        v.set(m.pos.x, m.pos.y + 2.1, m.pos.z).project(this.camera);
        if (v.z > 1 || Math.abs(v.x) > 1.1 || Math.abs(v.y) > 1.1) continue;
        marks.push({ x: ((v.x + 1) / 2) * this.width, y: ((1 - v.y) / 2) * this.height, d: Math.round(m.pos.distanceTo(this.sniper)), alerted: m.state === "alerted" });
      }
    }
    return {
      mode: this.mode,
      weapon: this.weapon,
      weapons: this.weapons,
      ammo: { mag: a.mag, reserve: a.reserve, size: g ? g.mag : this.loadout.rifle.mag },
      caliber: g ? (g.cls === "ar" ? "5.56mm" : "9mm") : this.loadout.rifle.caliber,
      heading: Math.round(((((-this.yaw * 180) / Math.PI) % 360) + 360) % 360),
      bulletInfo: this.bulletCam.active ? this.bulletInfo : null,
      reloading: this.reloadT > 0,
      ads: this.ads,
      health: Math.round(this.health),
      damage: this.damageFlash,
      damageDir: this.damageFlash > 0.05 ? this.damageDir : null,
      inCover: this.crouched,
      moving: !!this.move,
      position: this.posIndex,
      positions: ps?.length ?? 1,
      canAdvance: !!ps && !this.move && this.posIndex < ps.length - 1 && this.zoneAlive(this.posIndex) === 0,
      nextLabel: ps?.[this.posIndex + 1]?.label ?? null,
      zoneLeft: this.mode === "assault" ? this.zoneAlive(this.posIndex) : 0,
      hitTick: this.hitTick,
      marks,
      team: { engage: 1 - this.teamEngageCd / TEAM_ENGAGE_CD, supply: 1 - this.teamSupplyCd / TEAM_SUPPLY_CD },
    };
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
      ...this.combatHud(),
    });
  }
}
