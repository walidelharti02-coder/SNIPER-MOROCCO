// Mission scenarios: builds each Moroccan environment (merged/instanced
// geometry, < 70 draw calls) and runs its objective logic.
//   1 Tangier night port · 2 Tizi n'Tichka convoy · 3 Merzouga kasbah
//   4 Casablanca storm rooftops · 5 Toubkal blackout

import * as THREE from "three";
import type { Loadout } from "../armory";
import type { TacticalAudio } from "../audio/tacticalAudio";
import type { FX } from "../effects/fx";
import { adobeTexture, concreteTexture, flagTexture, groundTexture, mosqueFacade, waterNormal, windowsTexture } from "../graphics/textures";
import { withHeat } from "../graphics/vision";
import { clamp, fbm2, makeRng, ridged, smoothstep } from "../math";
import type { HitInfo, MissionId, ObjectiveView, QualityProfile } from "../types";
import { Barrels, createVehicleMaterials, Floodlights, Transformer, Vehicle, type Guard, type GuardSystem } from "../world/actors";
import { MergeBuilder, type StaticWorld } from "../world/structures";
import { buildTerrain, upgradeTerrain } from "../world/terrain";
import { applyPBR, upgradeInstanced, type PropName } from "../graphics/assetLibrary";
import { FogWisps, LightShafts, ShoreFoam } from "../effects/atmosphere";
import { floodTower, stsCrane, WetStreaks } from "../world/harbour";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** Tangier ocean: gentle vertex swell + second, counter-scrolling normal layer */
export function oceanify(mat: THREE.MeshStandardMaterial, amp = 1) {
  const uTime = { value: 0 };
  mat.userData.uTime = uTime;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    shader.uniforms.uOceanTime = uTime;
    shader.vertexShader = "uniform float uOceanTime;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      // crossing wave trains (no parallel "pipes"), damped against the quay wall
      vec2 wp = position.xz;
      float sw = sin(dot(wp, vec2(0.031, 0.052)) + uOceanTime * 0.8) * 0.18
        + sin(dot(wp, vec2(-0.061, 0.038)) + uOceanTime * 1.15) * 0.12
        + sin(dot(wp, vec2(0.093, -0.071)) + uOceanTime * 1.7) * 0.07
        + sin(dot(wp, vec2(0.17, 0.13)) + uOceanTime * 2.4) * 0.035
        + sin(dot(wp, vec2(-0.23, 0.29)) + uOceanTime * 3.1) * 0.02;
      transformed.y += sw * ${amp.toFixed(2)} * clamp((1000.0 - position.z) / 30.0, 0.25, 1.0);`,
    );
    shader.fragmentShader = "uniform float uOceanTime;\n" + shader.fragmentShader.replace(
      "#include <normal_fragment_maps>",
      `#ifdef USE_NORMALMAP_TANGENTSPACE
        vec3 nA = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
        vec3 nB = texture2D( normalMap, vNormalMapUv * 1.73 + vec2(-uOceanTime * 0.011, uOceanTime * 0.007) ).xyz * 2.0 - 1.0;
        vec3 mapN = normalize(vec3((nA.xy + nB.xy * 0.7) * normalScale, 1.0));
        normal = normalize( tbn * mapN );
      #else
        #include <normal_fragment_maps>
      #endif`,
    );
    prev.call(mat, shader, renderer);
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|ocean${amp}`;
}

/** world-space puddle / wet-sheen variation on top of any PBR roughness */
export function wetVariation(mat: THREE.MeshStandardMaterial, scale: number) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vWetW;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvWetW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vWetW;
        float wh(vec2 p) { return fract(sin(dot(p, vec2(27.1, 61.7))) * 43758.5453); }
        float wn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(wh(i), wh(i + vec2(1, 0)), f.x), mix(wh(i + vec2(0, 1)), wh(i + vec2(1, 1)), f.x), f.y); }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        float wetN = wn(vWetW.xz * ${scale.toFixed(4)}) * 0.6 + wn(vWetW.xz * ${(scale * 4.3).toFixed(4)}) * 0.4;
        float puddle = smoothstep(0.55, 0.72, wetN);
        roughnessFactor = mix(roughnessFactor, 0.04, puddle);
        diffuseColor.rgb *= mix(1.0, 0.55, puddle) * (0.85 + 0.3 * wn(vWetW.xz * ${(scale * 0.25).toFixed(4)}));`,
      );
    prev.call(mat, shader, renderer);
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|wet${scale}`;
}

export interface ScenarioCtx {
  scene: THREE.Scene;
  world: StaticWorld;
  guards: GuardSystem;
  fx: FX;
  audio: TacticalAudio;
  sniper: THREE.Vector3;
  loadout: Loadout;
  quality: QualityProfile;
  toast: (msg: string) => void;
}

export type ScenarioStatus = "running" | "success" | "failed";

export interface Scenario {
  focus: THREE.Vector3;
  focusRadius: number;
  vehicles: Vehicle[];
  barrels: Barrels | null;
  transformer: Transformer | null;
  status: ScenarioStatus;
  failReason: string;
  /** 0 = sniper can't be spotted in this mission */
  detectionMul: number;
  /** lightning flash 0..1 for post FX / lights */
  flash: number;
  /** true while thunder masks gunshots */
  thunderMask: boolean;
  objectives(): ObjectiveView[];
  update(dt: number, t: number): void;
  onHit(hit: HitInfo): void;
  onEvent(e: "blackout" | "vehicle-disabled" | "vehicle-destroyed" | "guard-killed" | "advance", ref?: unknown): void;
  /** would this hit complete the mission (bullet-cam trigger) */
  wouldFinish(hit: HitInfo): boolean;
  /** hide colour-only atmosphere (shafts, wisps) in thermal optics */
  setThermal(on: boolean): void;
  dispose(): void;
}

// ---------------------------------------------------------------- base

export abstract class BaseScenario implements Scenario {
  focus = new THREE.Vector3(0, 0, -400);
  focusRadius = 120;
  vehicles: Vehicle[] = [];
  barrels: Barrels | null = null;
  transformer: Transformer | null = null;
  status: ScenarioStatus = "running";
  failReason = "";
  detectionMul = 1;
  flash = 0;
  thunderMask = false;
  protected disposables: { dispose: () => void }[] = [];
  protected animated: ((dt: number, t: number) => void)[] = [];
  protected shafts: LightShafts | null = null;
  protected wisps: FogWisps | null = null;
  protected shaftIntensity = 1;

  constructor(protected ctx: ScenarioCtx) {}

  abstract objectives(): ObjectiveView[];
  abstract update(dt: number, t: number): void;

  onHit(hit: HitInfo) {
    void hit;
  }
  onEvent(e: string, ref?: unknown) {
    void e;
    void ref;
  }
  wouldFinish(hit: HitInfo) {
    void hit;
    return false;
  }

  protected add(...objs: THREE.Object3D[]) {
    this.ctx.scene.add(...objs);
  }

  protected mat<T extends THREE.Material>(m: T): T {
    this.disposables.push(m);
    return m;
  }

  protected track<T extends { dispose: () => void }>(x: T): T {
    this.disposables.push(x);
    return x;
  }

  protected fail(reason: string) {
    if (this.status !== "running") return;
    this.status = "failed";
    this.failReason = reason;
  }

  setThermal(on: boolean) {
    this.wisps?.setVisible(!on);
    this.shafts?.setIntensity(on ? 0 : this.shaftIntensity);
  }

  protected addShafts(max: number) {
    this.shafts = this.track(new LightShafts(max));
    this.add(this.shafts.mesh);
    return this.shafts;
  }

  protected addWisps(center: THREE.Vector3, size: THREE.Vector3, count: number, color: string, opacity: number, sprite: number, drift: THREE.Vector3) {
    const h = this.ctx.world.height ?? (() => 0);
    this.wisps = this.track(new FogWisps(center, size, Math.max(8, Math.floor(count * this.ctx.quality.particles)), color, opacity, sprite, drift, h));
    this.add(this.wisps.points);
  }

  /** CC0 prop instances: primitive placeholder now, photoscanned model when loaded — 1 draw call */
  protected props(name: PropName, size: THREE.Vector3, items: { p: THREE.Vector3; yaw: number }[], o: { tint?: string; heat?: number; collide?: boolean; color?: string } = {}) {
    const geo = new THREE.BoxGeometry(size.x, size.y, size.z).translate(0, size.y / 2, 0);
    const heat = o.heat ?? 0.2;
    const mat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: o.color ?? "#6b6a63", roughness: 0.85 }), heat));
    const inst = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    items.forEach((it, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), it.yaw);
      inst.setMatrixAt(i, m4.compose(it.p, q, new THREE.Vector3(1, 1, 1)));
      if (o.collide !== false) this.ctx.world.addBox(it.p.clone().add(new THREE.Vector3(0, size.y / 2, 0)), size.clone().multiplyScalar(0.5), it.yaw);
    });
    inst.count = items.length;
    inst.castShadow = true;
    inst.receiveShadow = true;
    this.add(inst);
    upgradeInstanced(inst, name, { tint: o.tint, heat: (m) => this.mat(withHeat(m, heat)) });
    this.disposables.push({ dispose: () => inst.geometry.dispose() });
    return inst;
  }

  protected tick(dt: number, t: number) {
    this.animated.forEach((f) => f(dt, t));
    this.shafts?.update(t);
    this.wisps?.update(t);
    for (const v of this.vehicles) {
      v.update(dt, t);
      if ((v.state === "disabled" || v.state === "destroyed") && Math.random() < dt * 12) this.ctx.fx.smokeFrom(v.enginePoint().add(new THREE.Vector3(0, 0.8, 0)), true);
    }
  }

  protected staticMeshes(mb: MergeBuilder, mats: Record<string, THREE.Material>, cast = true) {
    const meshes = mb.build(mats, { cast, receive: true });
    // light sources (neon, lamps, windows strips) never need a shadow draw
    for (const m of meshes) {
      const mat = m.material as THREE.MeshStandardMaterial;
      if (mat.emissiveIntensity > 1 && !mat.emissiveMap) m.castShadow = false;
    }
    meshes.forEach((m) => this.disposables.push(m.geometry));
    this.add(...meshes);
    return meshes;
  }

  protected instancedRocks(count: number, place: (i: number, rng: () => number) => THREE.Vector3 | null, color: string, scale: [number, number], heat = 0.15) {
    const geo = this.track(new THREE.DodecahedronGeometry(1, 0));
    const m = this.mat(withHeat(new THREE.MeshStandardMaterial({ color, roughness: 0.95, flatShading: true }), heat));
    const inst = new THREE.InstancedMesh(geo, m, count);
    const rng = makeRng(count * 7 + 3);
    const mtx = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    let n = 0;
    for (let i = 0; i < count; i++) {
      const p = place(i, rng);
      if (!p) continue;
      const s = scale[0] + rng() * (scale[1] - scale[0]);
      q.setFromEuler(new THREE.Euler(rng() * 3, rng() * 3, rng() * 3));
      mtx.compose(p, q, new THREE.Vector3(s, s * (0.5 + rng() * 0.5), s * (0.8 + rng() * 0.4)));
      inst.setMatrixAt(n++, mtx);
    }
    inst.count = n;
    inst.castShadow = true;
    inst.receiveShadow = true;
    this.add(inst);
    upgradeInstanced(inst, "namaqualand_boulder_02", { fit: "max", tint: color, heat: (mm) => this.mat(withHeat(mm, heat)) });
    this.disposables.push({ dispose: () => inst.geometry.dispose() });
    return inst;
  }

  protected flags(positions: THREE.Vector3[], wind: THREE.Vector3, colors: [string, string]) {
    const tex = this.track(flagTexture(colors));
    const m = this.mat(withHeat(new THREE.MeshStandardMaterial({ map: tex, side: THREE.DoubleSide, roughness: 0.9 }), 0.15));
    const pole = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#888", metalness: 0.8, roughness: 0.4 }), 0.1));
    const flags: { geo: THREE.PlaneGeometry; base: Float32Array }[] = [];
    const dirYaw = Math.atan2(wind.x, wind.z) - Math.PI / 2;
    for (const p of positions) {
      const geo = this.track(new THREE.PlaneGeometry(2.4, 1.4, 10, 2).translate(1.2, 0, 0));
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(p.x, p.y + 7, p.z);
      mesh.rotation.y = dirYaw;
      const pm = new THREE.Mesh(this.track(new THREE.CylinderGeometry(0.05, 0.06, 8, 6).translate(0, 4, 0)), pole);
      pm.position.copy(p);
      this.add(mesh, pm);
      flags.push({ geo, base: Float32Array.from(geo.attributes.position.array as Float32Array) });
    }
    const strength = clamp(wind.length() / 10, 0.2, 1.2);
    this.animated.push((_dt, t) => {
      for (const f of flags) {
        const pos = f.geo.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < pos.count; i++) {
          const x = f.base[i * 3];
          const y = f.base[i * 3 + 1];
          pos.setZ(i, Math.sin(x * 2.2 - t * (6 + strength * 6)) * 0.22 * (x / 2.4) * strength + Math.sin(y * 3 + t * 4) * 0.03);
        }
        pos.needsUpdate = true;
      }
    });
  }

  protected countAlive(tag: string) {
    return this.ctx.guards.alive(tag).length;
  }

  dispose() {
    this.vehicles.forEach((v) => v.dispose());
    this.barrels?.dispose();
    this.transformer?.dispose();
    this.disposables.forEach((d) => d.dispose());
  }
}

export const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

// =============================================================== 1. TANGIER

class TangierPort extends BaseScenario {
  private streaks!: WetStreaks;
  private lampPositions: THREE.Vector3[] = [];
  private boat: Vehicle;
  private waterMat: THREE.MeshStandardMaterial;
  private normal: THREE.Texture;
  /** chapter 7: ground assault through the container rows */
  private raid: boolean;
  private reached = 0;

  constructor(ctx: ScenarioCtx, raid = false) {
    super(ctx);
    this.raid = raid;
    if (raid) this.detectionMul = 0;
    const { world } = ctx;
    world.height = (_x, z) => (z > -262 ? 0 : -60);
    world.water = -1;
    this.focus.set(0, 0, -300);
    this.focusRadius = 170;

    const mats: Record<string, THREE.Material> = {
      ground: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#5d5f63", roughness: 0.5, metalness: 0.05 }), 0.14)),
      edge: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#77736c", roughness: 0.8 }), 0.13)),
      wall: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#8c8f96", roughness: 0.8 }), 0.12)),
      crane: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#d39a16", roughness: 0.55, metalness: 0.45 }), 0.12)),
      steel: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3b3f45", roughness: 0.5, metalness: 0.8 }), 0.12)),
      house: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#c9ccd0", roughness: 0.6, metalness: 0.3 }), 0.14)),
      rail: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3a3936", roughness: 0.75, metalness: 0.3 }), 0.12)),
      lamp: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#fff2d6", emissive: "#ffd79a", emissiveIntensity: 9 }), 0.8)),
      paint: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#d8c35a", roughness: 0.6 }), 0.13)),
      far: this.mat(new THREE.MeshBasicMaterial({ color: "#0c1418" })),
      neonPink: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ff3fa4", emissive: "#ff2b96", emissiveIntensity: 2.2 }), 0.5)),
      neonCyan: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3ff2ff", emissive: "#22e0ff", emissiveIntensity: 2.2 }), 0.5)),
    };
    const mb = new MergeBuilder(world);
    // rain-soaked quay + concrete coping + painted lanes + crane rails
    mb.box("ground", 900, 2, 470, 0, -1, -26, 0, false, 12);
    mb.box("wall", 900, 4, 2, 0, -2, -262, 0, false, 6);
    for (const z of [-232, -256]) mb.box("rail", 900, 0.1, 0.18, 0, 0.05, z, 0, false, 2);
    for (const z of [-244, -216]) mb.box("paint", 900, 0.02, 0.22, 0, 0.012, z, 0, false, 2);
    for (let x = -440; x <= 440; x += 9) mb.box("paint", 0.22, 0.02, 4.5, x, 0.012, -224, 0, false, 1);
    // warehouses on the landside
    for (const x of [-170, 170, -300, 300]) mb.box("wall", 70, 18 + (x > 0 ? 6 : 0), 40, x, 9, -60, 0, true, 8);
    mb.box("wall", 46, 22, 34, 0, 11, 10, 0, true, 8);
    // ship-to-shore gantry cranes (lattice steel)
    for (const x of [-110, 0, 110]) stsCrane(mb, x, -232, -256, { paint: "crane", steel: "steel", lamp: "lamp", house: "house" });
    // floodlight towers along the apron, lamps aimed at the water
    const lamps: THREE.Vector3[] = [];
    for (const x of [222, 160, 60, -40, -150, -250]) lamps.push(floodTower(mb, x, -238, 30, Math.PI, { steel: "steel", lamp: "lamp", housing: "steel" }));
    // bollards on the coping
    for (let x = -300; x <= 300; x += 16) mb.cylinder("steel", 0.28, 0.36, 0.75, x, 0.7, -260.6, 10, true);
    // distant harbour across the bay (silhouettes)
    mb.box("far", 1400, 6, 30, -200, 0, -980, 0, false, 10);
    for (const x of [-620, -520, -420, -320]) {
      for (const dx of [-7, 7]) mb.box("far", 1.6, 40, 1.6, x + dx, 20, -960, 0, false, 2);
      mb.box("far", 3, 3, 90, x, 42, -985, 0, false, 2);
      mb.box("far", 16, 2, 3, x, 40, -960, 0, false, 2);
    }
    this.staticMeshes(mb, mats);
    (mats.far as THREE.MeshBasicMaterial).fog = true;
    const ground = mats.ground as THREE.MeshStandardMaterial;
    wetVariation(ground, 0.08);
    void applyPBR(ground, "worn_asphalt", { repeat: 0.5, tint: "#d4d8de", roughness: 0.55 });
    void applyPBR(mats.wall as THREE.MeshStandardMaterial, "brushed_concrete", { repeat: 1.5, tint: "#9aa0a8" });
    void applyPBR(mats.crane as THREE.MeshStandardMaterial, "rusty_metal_02", { repeat: 0.5, tint: "#e8b23a", roughness: 0.6 });
    for (const l of lamps.slice(0, 3)) {
      const pl = new THREE.PointLight("#ffcf8f", 160, 90, 1.5);
      pl.position.copy(l).add(v3(0, -1, -4));
      this.add(pl);
    }

    // shipping containers: photographic corrugation tinted per box + painted lettering
    const cGeo = this.track(new THREE.BoxGeometry(2.45, 2.6, 6.1));
    const cMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.62, metalness: 0.35 }), 0.18));
    cMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
          vec4 cs = texture2D(map, vMapUv);
          float lum = dot(cs.rgb, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb *= vec3(lum * 2.4) * (0.85 + 0.3 * cs.g);
        #endif`,
      );
    };
    cMat.customProgramCacheKey = () => "container-tint";
    const cols = ["#9e2a20", "#1d4f8f", "#2f6e4a", "#b8801c", "#5f646c", "#1d4f8f", "#c8ccd0", "#8a3a1c"];
    const rng = makeRng(42);
    const slots: { p: THREE.Vector3; yaw: number }[] = [];
    for (let row = 0; row < 6; row++) {
      for (let k = 0; k < 18; k++) {
        if (rng() < 0.18) continue;
        const x = -150 + k * 17 + (row % 2) * 4;
        const z = -125 - row * 20;
        if (Math.abs(x) < 6) continue;
        const stack = 1 + Math.floor(rng() * 3);
        for (let s = 0; s < stack; s++) slots.push({ p: v3(x, 1.3 + s * 2.6, z), yaw: Math.PI / 2 });
      }
    }
    // stacks on the apron framing the left of the sniper's view
    if (!raid)
      for (const [x, z, n, yaw] of [[246, -244, 2, 1.62], [234, -241, 3, 1.55], [218, -245, 2, 1.6], [200, -239, 1, 1.5], [180, -243, 2, 1.58]] as const)
        for (let s = 0; s < n; s++) slots.push({ p: v3(x, 1.3 + s * 2.6, z), yaw });
    const cont = new THREE.InstancedMesh(cGeo, cMat, slots.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const words = new THREE.InstancedMesh(this.track(new THREE.PlaneGeometry(4.6, 1.15)), this.mat(this.containerLettering()), slots.length * 2);
    const rows = new Float32Array(slots.length * 2);
    slots.forEach((s, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw);
      m4.compose(s.p, q, new THREE.Vector3(1, 1, 1));
      cont.setMatrixAt(i, m4);
      cont.setColorAt(i, new THREE.Color(cols[Math.floor(rng() * cols.length)]));
      world.addBox(s.p, v3(3.05, 1.3, 1.23), 0);
      // lettering on both long sides
      for (const side of [1, -1]) {
        const local = new THREE.Matrix4().makeRotationY(side > 0 ? Math.PI / 2 : -Math.PI / 2).setPosition(side * 1.232, 0.25, 0);
        words.setMatrixAt(i * 2 + (side > 0 ? 0 : 1), m4.clone().multiply(local));
        rows[i * 2 + (side > 0 ? 0 : 1)] = Math.floor(rng() * 4);
      }
    });
    words.geometry.setAttribute("aRow", new THREE.InstancedBufferAttribute(rows, 1));
    cont.castShadow = cont.receiveShadow = true;
    this.add(cont, words);
    void applyPBR(cMat, "container_side", { tint: "#ffffff", normalScale: 1.5, roughness: 0.65 });

    // storm sea: bigger swell, glossy PBR reflecting the HDRI
    this.normal = this.track(waterNormal());
    this.normal.repeat.set(60, 60);
    this.waterMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#07181f", roughness: 0.42, metalness: 0.05, envMapIntensity: 0.32, normalMap: this.normal, normalScale: new THREE.Vector2(1.1, 1.1) }), 0.2));
    new THREE.TextureLoader().load("/assets/water/waternormals.jpg", (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(80, 80);
      this.track(t);
      this.waterMat.normalMap = t;
      this.waterMat.needsUpdate = true;
      this.normal = t;
    });
    oceanify(this.waterMat, raid ? 0.8 : 1.6);
    const waterMesh = new THREE.Mesh(this.track(new THREE.PlaneGeometry(3000, 2000, 200, 130).rotateX(-Math.PI / 2)), this.waterMat);
    waterMesh.position.set(0, -1, -1262);
    this.add(waterMesh);
    const foam = this.track(new ShoreFoam(-450, 450, -262.5, 11, -0.8));
    this.add(foam.mesh);
    this.animated.push((_dt, t) => {
      foam.update(t);
      (this.waterMat.userData.uTime as { value: number }).value = t;
    });
    this.animated.push((_dt, t) => this.normal.offset.set(t * 0.014, t * 0.009));

    // wet-asphalt reflections of every lamp (one draw)
    this.streaks = this.track(new WetStreaks(16));
    for (const l of lamps) this.streaks.add(v3(l.x, 0, l.z - 9), 70, "#ffc070", 0.3, 1.7);
    for (const x of [-110, 0, 110]) this.streaks.add(v3(x, 0, -248), 60, "#ffd29a", 0.2, 1.5);
    this.add(this.streaks.mesh);
    this.lampPositions = lamps;

    // smuggling speedboat
    const boatMats = createVehicleMaterials("#1a1c20", 0.35);
    Object.values(boatMats).forEach((m) => this.mat(m));
    this.boat = new Vehicle(
      { kind: "boat", path: [v3(30, -0.6, -272), v3(-20, -0.6, -300), v3(-110, -0.6, -390), v3(-240, -0.6, -560), v3(-380, -0.6, -820)], speed: 9, delay: raid ? 9999 : 32, tag: "boat", engineShots: raid ? 4 : Math.max(1, ctx.loadout.engineShots - 1) },
      boatMats,
    );
    this.boat.group.rotation.y = -Math.PI / 2;
    this.vehicles.push(this.boat);
    this.add(this.boat.group);

    // smugglers + dock guards
    const g = ctx.guards;
    if (raid) {
      // standing on the nearest real container stack (never floating)
      const top = (x: number, z: number) => {
        let best = slots[0].p;
        let bd = Infinity;
        for (const sl of slots) {
          const d = Math.hypot(sl.p.x - x, sl.p.z - z) - sl.p.y * 0.01;
          if (d < bd || (Math.abs(d - bd) < 0.5 && sl.p.y > best.y)) {
            bd = d;
            best = sl.p;
          }
        }
        let y = 0;
        for (const sl of slots) if (sl.p.x === best.x && sl.p.z === best.z) y = Math.max(y, sl.p.y + 1.3);
        return v3(best.x, y, best.z);
      };
      const add = (zone: number, p: THREE.Vector3, cover?: THREE.Vector3, tag = "guard") => g.add({ pos: p, zone, outfit: 0, tag, cover: cover ?? null, yaw: 0 });
      add(0, v3(9, 0, -113), v3(10, 0, -117));
      add(0, v3(-16, 0, -114), v3(-13, 0, -118));
      add(0, top(-25, -125));
      add(0, v3(2, 0, -133), v3(3, 0, -131));
      add(1, v3(-24, 0, -136), v3(-22, 0, -140));
      add(1, v3(17, 0, -134), v3(15, 0, -139));
      add(1, top(14, -145));
      add(1, v3(-2, 0, -156), v3(-3, 0, -152));
      add(2, v3(-20, 0, -176), v3(-18, 0, -180));
      add(2, v3(13, 0, -174), v3(12, 0, -179));
      add(2, top(-12, -185));
      add(2, v3(2, 0, -194), v3(3, 0, -197));
      add(3, v3(20, 0, -252), v3(34, 0, -244), "smuggler");
      add(3, v3(-30, 0, -240), v3(-22, 0, -232), "smuggler");
      add(3, v3(-8, 0, -250), v3(-9, 0, -244), "smuggler");
      g.add({ pos: v3(0, 0, 0), zone: 3, outfit: 0, tag: "smuggler", attach: { vehicle: this.boat, local: v3(0.5, 0.95, -1.8), yaw: Math.PI } });
    } else {
      g.add({ pos: v3(20, 0, -252), waypoints: [v3(20, 0, -252), v3(55, 0, -250), v3(40, 0, -236)], outfit: 0, tag: "smuggler", cover: v3(45, 0, -232) });
      g.add({ pos: v3(-30, 0, -240), waypoints: [v3(-30, 0, -240), v3(5, 0, -254), v3(-14, 0, -228)], outfit: 0, tag: "smuggler", cover: v3(-28, 0, -236) });
      g.add({ pos: v3(0, 0, 0), outfit: 0, tag: "smuggler", attach: { vehicle: this.boat, local: v3(0.5, 0.95, -1.8), yaw: Math.PI } });
      g.add({ pos: v3(-80, 0, -150), waypoints: [v3(-80, 0, -150), v3(-80, 0, -205), v3(-40, 0, -205)], outfit: 0, tag: "guard", cover: v3(-75, 0, -165) });
      g.add({ pos: v3(90, 0, -210), waypoints: [v3(90, 0, -210), v3(120, 0, -150), v3(60, 0, -150)], outfit: 0, tag: "guard", cover: v3(100, 0, -165) });
    }

    this.barrels = new Barrels([v3(62, 0, -246), v3(63, 0, -247.2), v3(61.6, 0, -248), v3(-8, 0, -245), v3(-9.2, 0, -244.5), v3(-150, 0, -230)]);
    this.add(this.barrels.mesh);

    // smuggled cargo crates + concrete quay barriers (photoscanned CC0)
    const crates: { p: THREE.Vector3; yaw: number }[] = [];
    for (const [cx, cz] of [[34, -244], [-22, -232], [74, -228], [-60, -246]] as const)
      for (let k = 0; k < 6; k++) crates.push({ p: v3(cx + (k % 3) * 1.3, Math.floor(k / 3) * 0.75, cz + (k % 2) * 0.2), yaw: (k * 0.4) % 1 });
    this.props("wooden_military_crate", v3(1.2, 0.75, 0.75), crates, { heat: 0.2 });
    const barriers: { p: THREE.Vector3; yaw: number }[] = [];
    for (let x = -240; x <= 130; x += 7) if (Math.abs(x - 30) > 18) barriers.push({ p: v3(x, 0, -249.5), yaw: 0 });
    this.props("concrete_road_barrier", v3(2.2, 0.85, 0.6), barriers, { heat: 0.14 });

    // volumetric lamp shafts + harbor mist
    const sh = this.addShafts(14);
    for (const l of this.lampPositions) sh.add(l, v3(l.x, -1, l.z - 26), 0.42, "#ffcf8a", 0.65);
    for (const x of [-110, 0, 110]) sh.add(v3(x, 44.5, -266), v3(x + 2, -1, -268), 0.26, "#ffd9a8", 0.45);
    this.shaftIntensity = 1.0;
    sh.setIntensity(this.shaftIntensity);
    this.addWisps(v3(0, 0, -330), v3(640, 5, 260), 60, "#6f8096", 0.2, 46, v3(1.2, 0, 0.4));
  }

  /** stencil-painted container lettering atlas (4 rows), picked per instance */
  private containerLettering() {
    const c = document.createElement("canvas");
    c.width = 1024;
    c.height = 1024;
    const g = c.getContext("2d")!;
    const rows: [string, string][] = [
      ["طنجة", "TANGER MED"],
      ["ATLAS LINES", "MAROC"],
      ["طنجة", "TMSA 40'"],
      ["HAWK CARGO", "صقر"],
    ];
    rows.forEach(([a, b], i) => {
      const y = i * 256;
      g.fillStyle = "rgba(240,240,235,0.92)";
      g.font = "900 120px 'Cairo', 'Arial Black', sans-serif";
      g.textBaseline = "middle";
      g.fillText(a, 40, y + 105);
      g.font = "700 56px 'Arial', sans-serif";
      g.fillText(b, 44, y + 205);
      g.fillStyle = "rgba(240,240,235,0.75)";
      g.font = "700 34px monospace";
      g.fillText(`HWKU ${300000 + i * 71713} ${i}`, 640, y + 205);
    });
    const tex = this.track(new THREE.CanvasTexture(c));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const m = withHeat(new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), 0.18);
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aRow;")
        .replace("#include <uv_vertex>", "#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = vec2(uv.x, (uv.y + 3.0 - aRow) / 4.0);\n#endif");
    };
    m.customProgramCacheKey = () => "container-lettering";
    return m;
  }

  setThermal(on: boolean) {
    super.setThermal(on);
    this.thermalOn = on;
  }

  private thermalOn = false;

  private zoneLeft(z: number) {
    return this.ctx.guards.guards.filter((g) => g.alive && g.zone === z && g.tag !== "hostage").length;
  }

  onEvent(e: string, ref?: unknown) {
    if (e === "advance" && this.raid) {
      this.reached = ref as number;
      // the crew hears the firefight and starts the outboard
      if (this.reached >= 2 && this.boat.state === "waiting") this.boat.delay = Math.min(this.boat.delay, 30);
    }
  }

  objectives(): ObjectiveView[] {
    const b = this.boat;
    if (this.raid) {
      const rows = this.zoneLeft(0) + this.zoneLeft(1) + this.zoneLeft(2);
      return [
        { id: "rows", label: "نظّف صفوف الكونتونيرات", state: rows === 0 ? "done" : "active", progress: `${12 - rows}/12` },
        { id: "quay", label: "وصل للرصيف", state: this.reached >= 3 ? "done" : "active" },
        { id: "engine", label: "عطّل محرك الزودياك", state: b.state === "disabled" || b.state === "destroyed" ? "done" : b.state === "arrived" ? "failed" : "active", progress: b.state === "waiting" ? "واقفة" : `${Math.round(b.progress * 100)}%` },
      ];
    }
    const killed = 3 - this.countAlive("smuggler");
    return [
      { id: "engine", label: "عطّل محرك الزودياك", state: b.state === "disabled" || b.state === "destroyed" ? "done" : b.state === "arrived" ? "failed" : "active", progress: b.state === "waiting" ? "كيشارجيو…" : `${Math.round(b.progress * 100)}%` },
      { id: "smugglers", label: "صفّي المهربين", state: killed >= 3 ? "done" : "active", progress: `${killed}/3` },
    ];
  }

  update(dt: number, t: number) {
    this.tick(dt, t);
    this.streaks.update(this.ctx.sniper, t, !this.thermalOn);
    if (this.boat.state === "arrived") this.fail("الزودياك هربت للبحر");
    const engineDone = this.boat.state === "disabled" || this.boat.state === "destroyed";
    if (this.raid) {
      // late-game pressure: the boat leaves anyway after 4 minutes
      if (t > 240 && this.boat.state === "waiting") this.boat.delay = Math.min(this.boat.delay, 5);
      const left = this.ctx.guards.guards.filter((g) => g.alive && g.tag !== "hostage").length;
      if (engineDone && left === 0 && this.status === "running") this.status = "success";
      return;
    }
    if (engineDone && this.countAlive("smuggler") === 0 && this.status === "running") this.status = "success";
    // smugglers on the quay run to the boat when alerted
  }

  wouldFinish(hit: HitInfo) {
    if (this.raid) return false;
    const engineDone = this.boat.state === "disabled" || this.boat.state === "destroyed";
    const left = this.countAlive("smuggler");
    if (hit.kind === "boat-engine") return left === 0 && this.boat.engineHits + 1 >= this.boat.engineShots;
    if (hit.kind === "guard" && hit.lethal) return engineDone && left === 1 && (hit.ref as Guard).tag === "smuggler";
    return false;
  }
}

// =============================================================== 3. MERZOUGA

class MerzougaKasbah extends BaseScenario {
  private hostage: Guard;
  private lz = v3(150, 0, -372);
  private hostagePath: THREE.Vector3[];
  private threat = 0;
  private hunter: Guard | null = null;
  private nearHostage = 0;
  private rescued = false;
  private rotor: THREE.Mesh;

  constructor(ctx: ScenarioCtx) {
    super(ctx);
    const height = (x: number, z: number) => {
      const dunes = 14 * Math.sin(x * 0.012 + Math.sin(z * 0.006) * 2) * Math.cos(z * 0.009) + 10 * fbm2(x * 0.005, z * 0.005, 4);
      const flat = smoothstep(120, 260, Math.hypot(x - 40, z + 410));
      const nest = 26 * Math.exp(-(x * x + z * z) / (2 * 90 * 90));
      return dunes * flat + nest;
    };
    ctx.world.height = height;
    ctx.sniper.set(0, height(0, 0) + 1.6, 0);
    this.focus.set(40, 0, -400);
    this.focusRadius = 170;
    const sand = this.track(groundTexture("#c48a52", ["#b57a45", "#d29a62", "#a86d3c", "#dba56c"], 31));
    const terrain = buildTerrain({
      size: 2400, segments: ctx.quality.terrainSegments, center: new THREE.Vector2(0, -500), height, map: sand, repeat: 140, heat: 0.18,
      color: (_x, _z, h) => new THREE.Color("#d79a5c").lerp(new THREE.Color("#f2c088"), clamp(h / 30, 0, 1) * 0.5),
    });
    this.disposables.push(terrain.geometry, terrain.material as THREE.Material);
    this.add(terrain);
    upgradeTerrain(terrain, "sand_02", { tint: "#f6c690", normalScale: 1.2, repeat: 0.45 });

    // kasbah: walls, crenellated towers, gate
    const adobe = this.track(adobeTexture());
    const mats: Record<string, THREE.Material> = {
      adobe: this.mat(withHeat(new THREE.MeshStandardMaterial({ map: adobe, roughness: 0.95 }), 0.22)),
      dark: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3a2316", roughness: 0.9 }), 0.15)),
      palm: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3e5a2a", roughness: 0.9, flatShading: true }), 0.22)),
      trunk: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#6b4e33", roughness: 0.95 }), 0.18)),
      flare: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ff3b2b", emissive: "#ff2a1a", emissiveIntensity: 10 }), 1)),
      heli: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#5a5f48", roughness: 0.5, metalness: 0.5 }), 0.55)),
    };
    const mb = new MergeBuilder(ctx.world);
    const kx = 0;
    const kz = -455;
    const W = 70;
    const D = 55;
    mb.box("adobe", W, 11, 2.5, kx, 5.5, kz + D / 2, 0, true, 4);
    mb.box("adobe", W, 11, 2.5, kx, 5.5, kz - D / 2, 0, true, 4);
    mb.box("adobe", 2.5, 11, D, kx - W / 2, 5.5, kz, 0, true, 4);
    mb.box("adobe", 2.5, 11, D, kx + W / 2, 5.5, kz, 0, true, 4);
    mb.box("dark", 6, 7, 0.4, kx, 3.5, kz + D / 2 + 1.3, 0, false, 2);
    for (const [tx, tz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const x = kx + (tx * W) / 2;
      const z = kz + (tz * D) / 2;
      mb.box("adobe", 9, 20, 9, x, 10, z, 0, true, 4);
      mb.box("adobe", 7.6, 4, 7.6, x, 22, z, 0, true, 4);
      for (let k = -1; k <= 1; k++) {
        mb.box("adobe", 1.4, 1.6, 1.4, x + k * 3, 24.8, z + 3.3, 0, false, 2);
        mb.box("adobe", 1.4, 1.6, 1.4, x + k * 3, 24.8, z - 3.3, 0, false, 2);
      }
      mb.box("dark", 1.2, 2, 0.3, x, 14, z + 4.6, 0, false, 2);
    }
    for (let k = 0; k < 14; k++) mb.box("adobe", 1.4, 1.4, 1.4, kx - W / 2 + 4 + k * 4.7, 11.7, kz + D / 2, 0, false, 2);
    mb.box("adobe", 24, 14, 20, kx - 8, 7, kz - 4, 0, true, 4);
    // tighremt: a tall tapered kasbah tower with crenellated corner turrets
    const tx0 = 118;
    const tz0 = -470;
    const th = height(tx0, tz0);
    const tower = new THREE.CylinderGeometry(5.2, 7.2, 22, 4, 1).rotateY(Math.PI / 4).translate(tx0, th + 11, tz0);
    mb.add("adobe", tower);
    for (const [cx, cz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const turret = new THREE.CylinderGeometry(1.2, 1.6, 6, 4, 1).rotateY(Math.PI / 4).translate(tx0 + cx * 3.9, th + 24, tz0 + cz * 3.9);
      mb.add("adobe", turret);
      for (let k = 0; k < 2; k++) mb.box("adobe", 0.7, 1.1, 0.7, tx0 + cx * 3.9 + (k ? 0.6 : -0.6), th + 27.5, tz0 + cz * 3.9, 0, false, 1);
    }
    for (let k = 0; k < 4; k++) for (const s2 of [-1, 1]) mb.box("dark", 0.5, 1.6, 0.2, tx0 + s2 * 1.5, th + 6 + k * 4.2, tz0 + 6.4 - k * 0.45, 0, false, 1);
    mb.box("dark", 1.4, 2.4, 0.2, tx0, th + 18.5, tz0 + 5.4, 0, false, 1);
    // ruined walls trailing off the tower
    mb.box("adobe", 18, 5 + 2, 2, tx0 - 14, th + 2.5, tz0 + 2, 0.1, true, 4);
    mb.box("adobe", 2, 3.5, 12, tx0 + 9, th + 1.7, tz0 - 4, 0.2, true, 4);
    // helicopter at the LZ + red flares
    const ly = height(this.lz.x, this.lz.z);
    this.lz.y = ly;
    mb.box("heli", 3, 2.6, 9, this.lz.x, ly + 1.8, this.lz.z, 0.4, true, 2);
    mb.box("heli", 0.8, 0.8, 7, this.lz.x - 2.6 * Math.sin(0.4) - 0, ly + 2.4, this.lz.z - 7 * Math.cos(0.4) * 0.8, 0.4, false, 2);
    for (const o of [-6, 6]) mb.cylinder("flare", 0.15, 0.15, 0.4, this.lz.x + o, ly + 0.2, this.lz.z + 5, 6, false);
    this.staticMeshes(mb, mats);
    void applyPBR(mats.adobe as THREE.MeshStandardMaterial, "patterned_clay_plaster", { tint: "#e7a77a", normalScale: 1.5 });

    // date palms of the oasis (instanced trunk + crown: 2 draws)
    const palmSpots: THREE.Vector3[] = [];
    const pr = makeRng(808);
    for (const c of [v3(60, 0, -405), v3(-50, 0, -400), v3(110, 0, -395), v3(25, 0, -385), v3(150, 0, -440), v3(-90, 0, -430)])
      for (let k = 0; k < 4; k++) {
        const p = c.clone().add(v3((pr() - 0.5) * 18, 0, (pr() - 0.5) * 14));
        p.y = height(p.x, p.z);
        palmSpots.push(p);
      }
    this.palms(palmSpots, pr, mats.palm as THREE.MeshStandardMaterial);

    // a technical (pickup + DShK) parked by the oasis, engine still hot
    const tech = createVehicleMaterials("#b89a72", 0.62);
    Object.values(tech).forEach((m) => this.mat(m));
    const tp = v3(88, 0, -402);
    tp.y = height(tp.x, tp.z);
    const truck = new Vehicle({ kind: "technical", path: [tp, tp.clone().add(v3(-1, 0, 4))], speed: 0, delay: 1e6, tag: "technical", engineShots: ctx.loadout.engineShots }, tech);
    truck.group.rotation.y = -0.9;
    this.vehicles.push(truck);
    this.add(truck.group);

    // dry desert scrub
    const scrub: { p: THREE.Vector3; yaw: number }[] = [];
    for (let k = 0; k < 160; k++) {
      const x = (pr() - 0.5) * 700;
      const z = -180 - pr() * 480;
      scrub.push({ p: v3(x, height(x, z) - 0.1, z), yaw: pr() * 6 });
    }
    const sc = this.props("shrub_04", v3(1.4, 0.6, 1.1), scrub, { tint: "#9a8a5c", heat: 0.3, collide: false, color: "#7a6a44" });
    sc.castShadow = false;
    const rotorGeo = this.track(new THREE.BoxGeometry(14, 0.12, 0.6));
    this.rotor = new THREE.Mesh(rotorGeo, mats.heli);
    this.rotor.position.set(this.lz.x, ly + 3.4, this.lz.z);
    this.add(this.rotor);
    this.animated.push((dt) => (this.rotor.rotation.y += dt * 9));

    // dune rocks
    this.instancedRocks(90, (_i, r) => {
      const x = (r() - 0.5) * 900;
      const z = -200 - r() * 500;
      return v3(x, height(x, z) - 0.4, z);
    }, "#8a5a36", [0.8, 3], 0.2);

    // guards hidden in the storm
    const spots = [v3(70, 0, -418), v3(-45, 0, -410), v3(100, 0, -388), v3(-20, 0, -395), v3(38, 0, -430), v3(130, 0, -415)];
    spots.forEach((p, i) => {
      p.y = height(p.x, p.z);
      const wp = [p.clone(), p.clone().add(v3(8 * Math.cos(i), 0, 6 * Math.sin(i)))];
      wp[1].y = height(wp[1].x, wp[1].z);
      ctx.guards.add({ pos: p, waypoints: wp, outfit: 1, tag: "guard", speed: 0.9, cover: p.clone().add(v3(1.5, 0, 1.5)) });
    });
    const gate = v3(kx, height(kx, kz + D / 2 + 4), kz + D / 2 + 4);
    this.hostagePath = [gate, v3(40, 0, -395), v3(90, 0, -380), this.lz.clone().add(v3(-4, 0, 3))].map((p) => p.setY(height(p.x, p.z)));
    this.hostage = ctx.guards.add({ pos: gate, outfit: 3, tag: "hostage", waypoints: [], speed: 1.45 });
    this.hostage.wait = 12;

    this.barrels = new Barrels([v3(52, height(52, -414), -414), v3(53.2, height(53, -415), -415), v3(-30, height(-30, -404), -404)]);
    this.add(this.barrels.mesh);

    // golden sunset beams raking over the kasbah + swirling dust wisps
    const sun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 9), THREE.MathUtils.degToRad(222));
    const sh = this.addShafts(4);
    for (const [ox, oz, w] of [[-30, -440, 0.16], [40, -470, 0.12], [110, -420, 0.14]] as const) {
      const to = v3(ox, height(ox, oz), oz);
      sh.add(to.clone().addScaledVector(sun, 420).add(v3(0, 60, 0)), to, w, "#ffb066", 0.3);
    }
    this.shaftIntensity = 0.75;
    sh.setIntensity(this.shaftIntensity);
    this.addWisps(v3(40, 0, -410), v3(520, 14, 320), 70, "#d9a36a", 0.32, 52, v3(-3, 0, 2));
  }

  /** feathered date palms: ringed trunk + 14 arching fronds with leaflets */
  private palms(spots: THREE.Vector3[], rng: () => number, frondMat: THREE.MeshStandardMaterial) {
    const trunkGeo = this.track(new THREE.CylinderGeometry(0.28, 0.42, 1, 10, 24));
    trunkGeo.translate(0, 0.5, 0);
    const tp = trunkGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tp.count; i++) {
      const y = tp.getY(i);
      const ring = 1 + 0.06 * Math.max(0, Math.sin(y * 24 * Math.PI));
      tp.setX(i, tp.getX(i) * ring);
      tp.setZ(i, tp.getZ(i) * ring);
    }
    trunkGeo.computeVertexNormals();
    const leaves: THREE.BufferGeometry[] = [];
    for (let f = 0; f < 14; f++) {
      const yaw = (f / 14) * Math.PI * 2 + rng() * 0.3;
      const lift = 0.5 - (f % 3) * 0.35;
      const pts: THREE.Vector3[] = [];
      for (let k = 0; k <= 8; k++) {
        const t = k / 8;
        pts.push(new THREE.Vector3(t * 4.6, Math.sin(t * Math.PI * 0.9) * (1.2 + lift) - t * t * 2.4, 0));
      }
      for (let k = 0; k < 8; k++) {
        const a = pts[k];
        const b = pts[k + 1];
        const w = 0.55 * Math.sin(((k + 0.5) / 8) * Math.PI);
        const g = new THREE.BufferGeometry();
        const v = new Float32Array([a.x, a.y, 0, b.x, b.y, 0, (a.x + b.x) / 2, (a.y + b.y) / 2 - 0.25, w, a.x, a.y, 0, (a.x + b.x) / 2, (a.y + b.y) / 2 - 0.25, -w, b.x, b.y, 0]);
        g.setAttribute("position", new THREE.BufferAttribute(v, 3));
        g.computeVertexNormals();
        g.rotateY(yaw).translate(0, 1, 0);
        leaves.push(g);
      }
    }
    const crownGeo = this.track(mergeGeometries(leaves, false) ?? new THREE.BufferGeometry());
    leaves.forEach((g) => g.dispose());
    const trunkMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#7a6046", roughness: 0.95 }), 0.24));
    void applyPBR(trunkMat, "palm_tree_bark", { repeat: 1, tint: "#c9a882", normalScale: 1.4 });
    frondMat.side = THREE.DoubleSide;
    frondMat.flatShading = false;
    frondMat.color.set("#4b6a2e");
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, spots.length);
    const crowns = new THREE.InstancedMesh(crownGeo, frondMat, spots.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    spots.forEach((p, i) => {
      const h = 8 + rng() * 7;
      const lean = (rng() - 0.5) * 0.18;
      q.setFromEuler(new THREE.Euler(lean, rng() * 6, lean * 0.6));
      trunks.setMatrixAt(i, m4.compose(p, q, new THREE.Vector3(1, h, 1)));
      const top = new THREE.Vector3(0, h, 0).applyQuaternion(q).add(p);
      const s = 0.9 + rng() * 0.35;
      crowns.setMatrixAt(i, m4.compose(top.sub(new THREE.Vector3(0, 1, 0)), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rng() * 6, 0)), new THREE.Vector3(s, s, s)));
      this.ctx.world.addBox(p.clone().add(new THREE.Vector3(0, h / 2, 0)), new THREE.Vector3(0.35, h / 2, 0.35), 0);
    });
    for (const im of [trunks, crowns]) {
      im.castShadow = true;
      im.receiveShadow = true;
      this.add(im);
    }
  }

  objectives(): ObjectiveView[] {
    const killed = 6 - this.countAlive("guard");
    return [
      { id: "guards", label: "صفّي الحراس المخبيين", state: killed >= 6 ? "done" : "active", progress: `${killed}/6` },
      { id: "hostage", label: "الرهينة توصل للهيليكوبتر", state: !this.hostage.alive ? "failed" : this.rescued ? "done" : "active", progress: this.rescued ? "✓" : "🚶" },
    ];
  }

  update(dt: number, t: number) {
    this.tick(dt, t);
    const h = this.hostage;
    if (!h.alive) this.fail("الرهينة ماتت");
    // hostage walks once released
    if (h.alive && !this.rescued) {
      if (h.wait > 0) h.wait -= dt;
      else {
        if (h.waypoints.length === 0) {
          h.waypoints = this.hostagePath.slice(1);
          h.wp = 0;
        }
        const target = h.waypoints[h.wp];
        const d = new THREE.Vector3().subVectors(target, h.pos).setY(0);
        if (d.length() < 0.6) {
          if (h.wp < h.waypoints.length - 1) h.wp++;
          else this.rescued = true;
        } else {
          h.pos.addScaledVector(d.normalize(), 1.45 * dt);
          h.pos.y = this.ctx.world.height ? this.ctx.world.height(h.pos.x, h.pos.z) : 0;
          h.yaw = Math.atan2(d.x, d.z);
        }
      }
      h.state = "suspicious";
      h.timer = 1;
    }
    // every ~14 s a guard goes hunting for the hostage
    this.threat += dt;
    if ((!this.hunter || !this.hunter.alive) && this.threat > 14 && !this.rescued) {
      const alive = this.ctx.guards.alive("guard");
      if (alive.length) {
        this.hunter = alive[Math.floor(Math.random() * alive.length)];
        this.threat = 0;
        this.ctx.toast("⚠️ حارس متوجه للرهينة!");
      }
    }
    const hunter = this.hunter;
    if (hunter && hunter.alive && h.alive && !this.rescued) {
      hunter.state = "patrol";
      hunter.waypoints = [h.pos.clone()];
      hunter.wp = 0;
      hunter.wait = 0;
      hunter.speed = 2.6;
      if (hunter.pos.distanceTo(h.pos) < 5) {
        this.nearHostage += dt;
        if (this.nearHostage > 3.5) {
          this.ctx.guards.kill(h);
          this.fail("الحارس وصل للرهينة");
        }
      } else this.nearHostage = 0;
    }
    if (this.rescued && this.countAlive("guard") === 0 && this.status === "running") this.status = "success";
  }

  onHit(hit: HitInfo) {
    if (hit.kind === "hostage") this.fail("ضربتي الرهينة!");
  }

  wouldFinish(hit: HitInfo) {
    return hit.kind === "guard" && hit.lethal && this.rescued && this.countAlive("guard") === 1;
  }
}

// =============================================================== 4. CASABLANCA

interface Gunman {
  guard: Guard;
  spawn: number;
  aim: number;
  shots: number;
}

class CasablancaStorm extends BaseScenario {
  private convoy: Vehicle[] = [];
  private vip: Vehicle;
  private gunmen: Gunman[] = [];
  private nextFlash = 8;
  private flashT = -1;
  private maskUntil = -1;
  private time = 0;
  private rooftops: THREE.Vector3[] = [];

  constructor(ctx: ScenarioCtx) {
    super(ctx);
    this.detectionMul = 0;
    ctx.world.height = () => 0;
    ctx.world.water = null;
    this.focus.set(0, 20, -330);
    this.focusRadius = 260;
    const wins = [windowsTexture(3, "#6f6a66"), windowsTexture(8, "#8a8178"), windowsTexture(12, "#4f5560")];
    wins.forEach((w) => {
      this.track(w.map);
      this.track(w.emissive);
    });
    const mats: Record<string, THREE.Material> = {
      ground: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#1d1f24", roughness: 0.25, metalness: 0.2 }), 0.12)),
      roof: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3a3c40", roughness: 0.4, metalness: 0.2 }), 0.14)),
      neonA: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ff3d7f", emissive: "#ff2266", emissiveIntensity: 4 }), 0.5)),
      neonB: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3dd2ff", emissive: "#1fbfff", emissiveIntensity: 4 }), 0.5)),
      street: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ffcf8a", emissive: "#ffb45a", emissiveIntensity: 1.3 }), 0.6)),
      greenTile: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#1d6b4c", roughness: 0.3, metalness: 0.2, emissive: "#0f5a38", emissiveIntensity: 0.6 }), 0.2)),
      brass: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#e0b860", roughness: 0.25, metalness: 1, emissive: "#ffcf7a", emissiveIntensity: 1.2 }), 0.3)),
      lit: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#fff1d0", emissive: "#ffd9a0", emissiveIntensity: 4 }), 0.6)),
      plaster: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#8a877f", roughness: 0.9 }), 0.13)),
      brick: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#7a4e3a", roughness: 0.9 }), 0.13)),
      dish: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#a39d92", roughness: 0.6, metalness: 0.35, side: THREE.DoubleSide }), 0.2)),
      cable: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#121212", roughness: 0.5 }), 0.25)),
      laser: this.mat(new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 2.2, 0.6), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false })),
    };
    const fac = mosqueFacade(7);
    this.track(fac.map);
    this.track(fac.emissive);
    mats.mosque = this.mat(withHeat(new THREE.MeshStandardMaterial({ map: fac.map, emissiveMap: fac.emissive, emissive: "#ffffff", emissiveIntensity: 1.6, roughness: 0.5 }), 0.18));
    wins.forEach((w, i) => {
      mats[`b${i}`] = this.mat(withHeat(new THREE.MeshStandardMaterial({ map: w.map, emissiveMap: w.emissive, emissive: "#ffffff", emissiveIntensity: 0.42, roughness: 0.6 }), 0.16));
    });
    const mb = new MergeBuilder(ctx.world);
    mb.box("ground", 1600, 1, 1600, 0, -0.5, -400, 0, false, 20);
    mb.box("b0", 24, 46, 24, 0, 23, 4, 0, true, 14);
    this.sniperRoof(mb, 46);
    this.hassanII(mb, -250, -660);
    const bulb = new THREE.PointLight("#ffc98a", 14, 26, 1.6);
    bulb.position.set(4.5, 49.8, 9.6);
    this.add(bulb);
    const rng = makeRng(99);
    const roofs: { x: number; y: number; z: number; w: number; d: number }[] = [];
    // city blocks; streets every 60 m (z = -300 is the convoy avenue)
    for (let bx = -480; bx <= 480; bx += 60) {
      for (let bz = -720; bz <= -60; bz += 60) {
        if (Math.abs(bz + 300) < 20) continue;
        if (Math.abs(bx - 270) < 20 && bz < -300) continue;
        if (Math.abs(bx) < 40 && bz > -100) continue;
        if (bx > -440 && bx < -80 && bz < -540) continue; // Hassan II esplanade
        const h = 14 + Math.floor(rng() * 7) * 5;
        const w = 30 + rng() * 14;
        const d = 30 + rng() * 14;
        const key = `b${Math.floor(rng() * 3)}`;
        mb.box(key, w, h, d, bx, h / 2, bz, 0, true, 14);
        mb.box("roof", w + 0.6, 0.6, d + 0.6, bx, h + 0.3, bz, 0, false, 8);
        // parapet walls around every terrace
        mb.box("roof", w + 0.6, 1.1, 0.35, bx, h + 1.15, bz + d / 2 + 0.12, 0, false, 4);
        mb.box("roof", w + 0.6, 1.1, 0.35, bx, h + 1.15, bz - d / 2 - 0.12, 0, false, 4);
        mb.box("roof", 0.35, 1.1, d + 0.6, bx + w / 2 + 0.12, h + 1.15, bz, 0, false, 4);
        mb.box("roof", 0.35, 1.1, d + 0.6, bx - w / 2 - 0.12, h + 1.15, bz, 0, false, 4);
        roofs.push({ x: bx, z: bz, y: h + 0.6, w, d });
        if (rng() < 0.3) mb.box(rng() < 0.5 ? "neonA" : "neonB", w * 0.6, 1.6, 0.3, bx, h - 3, bz + d / 2 + 0.2, 0, false);
        if (Math.abs(bz + 300) < 75 || (Math.abs(bx - 270) < 75 && bz < -260)) this.rooftops.push(v3(bx + (rng() - 0.5) * w * 0.5, h + 0.6, bz + (bz < -300 ? d / 2 - 2 : -d / 2 + 2)));
      }
    }
    for (let x = -420; x <= 420; x += 40) {
      mb.box("roof", 0.25, 9, 0.25, x, 4.5, -290, 0, false, 2);
      mb.box("street", 1.2, 0.3, 0.6, x, 9, -291, 0, false);
    }
    const noShadow = new Set(["static:laser", "static:cable", "static:dish", "static:brick", "static:greenTile", "static:brass", "static:lit", "static:mosque", "static:neonA", "static:neonB", "static:street"]);
    for (const m of this.staticMeshes(mb, mats)) if (noShadow.has(m.name)) m.castShadow = false;
    this.rooftopClutter(roofs, rng);
    const barriers: { p: THREE.Vector3; yaw: number }[] = [];
    for (let x = -360; x <= 240; x += 26) barriers.push({ p: v3(x, 0, -313), yaw: 0 }, { p: v3(x + 13, 0, -293.5), yaw: 0 });
    this.props("concrete_road_barrier", v3(2.2, 0.85, 0.6), barriers, { heat: 0.14, collide: false });
    wetVariation(mats.ground as THREE.MeshStandardMaterial, 0.035);
    wetVariation(mats.roof as THREE.MeshStandardMaterial, 0.08);
    void applyPBR(mats.ground as THREE.MeshStandardMaterial, "asphalt_02", { repeat: 4, tint: "#5d6068", roughness: 0.45, normalScale: 1.2 });
    void applyPBR(mats.roof as THREE.MeshStandardMaterial, "brushed_concrete", { repeat: 2, tint: "#6c6f75" });

    // VIP convoy along the avenue, then north to the safe house
    const path = [v3(-380, 0, -303), v3(270, 0, -303), v3(273, 0, -480)];
    const black = createVehicleMaterials("#0d0f12", 0.45);
    const silver = createVehicleMaterials("#8f959c", 0.45);
    [...Object.values(black), ...Object.values(silver)].forEach((m) => this.mat(m));
    for (let i = 0; i < 3; i++) {
      const car = new Vehicle({ kind: "car", path, speed: 7, delay: 3 + (2 - i) * 1.6, tag: i === 1 ? "vip" : "escort", engineShots: 99 }, i === 1 ? black : silver);
      this.convoy.push(car);
      this.vehicles.push(car);
      this.add(car.group);
    }
    this.vip = this.convoy[1];
    // gunmen schedule
    const order = [...this.rooftops].sort(() => rng() - 0.5);
    [8, 22, 38, 54, 72].forEach((spawn, i) => {
      const p = order[i % order.length] ?? v3(i * 40 - 80, 20, -340);
      const g = ctx.guards.add({ pos: p.clone().setY(-50), outfit: 2, tag: "gunman" });
      this.gunmen.push({ guard: g, spawn, aim: 0, shots: 0 });
      g.waypoints = [p];
    });
  }

  /** the sniper's own terrace: stepped parapet, broken brickwork, big dishes, tangled cables */
  private sniperRoof(mb: MergeBuilder, h: number) {
    const y = h + 0.6;
    mb.box("roof", 25, 0.6, 25, 0, h + 0.3, 4, 0, false, 6);
    const rng = makeRng(404);
    // parapet with Moroccan stepped merlons (front + sides), one collapsed bay
    for (const [x0, z0, x1, z1] of [[-12.4, -8.4, 12.4, -8.4], [-12.4, -8.4, -12.4, 16.4], [12.4, -8.4, 12.4, 16.4]] as const) {
      const len = Math.hypot(x1 - x0, z1 - z0);
      const yaw = Math.atan2(x1 - x0, z1 - z0);
      const n = Math.floor(len / 1.25);
      for (let k = 0; k < n; k++) {
        const t = (k + 0.5) / n;
        const px = x0 + (x1 - x0) * t;
        const pz = z0 + (z1 - z0) * t;
        const broken = z0 === -8.4 && z1 === -8.4 && px > -6.5 && px < -3;
        if (broken) {
          mb.box("brick", 1.25, 0.35 + rng() * 0.3, 0.32, px, y + 0.2, pz, yaw + Math.PI / 2, true, 1);
          continue;
        }
        mb.box("plaster", 1.25, 0.85, 0.34, px, y + 0.42, pz, yaw + Math.PI / 2, true, 2);
        if (k % 2 === 0) mb.box("plaster", 0.62, 0.3, 0.34, px, y + 1.0, pz, yaw + Math.PI / 2, false, 1);
        if (rng() < 0.15) mb.box("brick", 0.4, 0.25, 0.36, px + 0.2, y + 0.6, pz, yaw + Math.PI / 2, false, 1);
      }
    }
    // stair housing + water tank on a stand
    mb.box("plaster", 4.2, 2.8, 4.2, 7.5, y + 1.4, 12, 0, true, 2);
    mb.box("cable", 1.0, 2.0, 0.08, 7.0, y + 1.0, 9.86, 0, false, 1);
    for (const [dx, dz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) mb.box("cable", 0.08, 1.4, 0.08, -8 + dx, y + 0.7, 11 + dz, 0, false, 1);
    mb.cylinder("dish", 0.95, 0.95, 1.6, -8, y + 2.2, 11, 16, false);
    // big rusty satellite dishes at the front-left corner (the concept shot)
    const dish = (x: number, z: number, r: number, yaw: number, tilt: number, hgt: number) => {
      const prof: THREE.Vector2[] = [];
      for (let k = 0; k <= 10; k++) {
        const rr = (k / 10) * r;
        prof.push(new THREE.Vector2(rr, (rr * rr) / (4 * r * 0.55)));
      }
      const g = new THREE.LatheGeometry(prof, 28);
      g.rotateX(-Math.PI / 2 + tilt).rotateY(yaw).translate(x, y + hgt, z);
      mb.add("dish", g);
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      // feed arm + LNB
      const arm = new THREE.CylinderGeometry(0.025, 0.025, r * 1.1, 6);
      arm.rotateX(Math.PI / 2 - 0.35).rotateY(yaw).translate(x + fx * r * 0.45, y + hgt - r * 0.2, z + fz * r * 0.45);
      mb.add("cable", arm);
      mb.box("cable", 0.12, 0.12, 0.2, x + fx * r * 0.9, y + hgt - r * 0.05, z + fz * r * 0.9, yaw, false, 1);
      mb.box("cable", 0.08, hgt, 0.08, x, y + hgt / 2, z, 0, false, 1);
      mb.box("cable", 0.5, 0.06, 0.5, x, y + 0.03, z, 0, false, 1);
    };
    // lower neighbouring terrace (front-left) crowded with dishes, like the concept
    const ty = y - 6.8;
    mb.box("roof", 15, 0.5, 16, -10.5, ty - 0.25, -17, 0, false, 5);
    mb.box("b1", 15, ty - 0.5, 16, -10.5, (ty - 0.5) / 2, -17, 0, true, 14);
    for (const [px, pz, w, d] of [[-10.5, -25.1, 15, 0.3], [-18.1, -17, 0.3, 16]] as const) mb.box("plaster", w, 0.9, d, px, ty + 0.45, pz, 0, false, 2);
    const dishAt = (x: number, z: number, r: number, yaw: number, tilt: number, hgt: number) => dish(x, z, r, yaw, tilt, hgt - 6.8);
    dishAt(-8.5, -14.5, 1.0, Math.PI * -0.1, 0.5, 8.3);
    dishAt(-12.5, -18.5, 0.8, Math.PI * 0.08, 0.45, 8.1);
    dishAt(-6.0, -21.0, 0.7, Math.PI * -0.22, 0.55, 8.4);
    dishAt(-15.5, -13.0, 0.6, Math.PI * 0.2, 0.5, 8.0);
    mb.box("dish", 1.4, 0.9, 0.8, -4.8, ty + 0.45, -12, 0.3, false, 1);
    mb.box("dish", 1.4, 0.9, 0.8, -14, ty + 0.45, -22.5, -0.2, false, 1);
    // tangled cables: catenaries over the parapet + loops on the floor
    const cable = (a: THREE.Vector3, b: THREE.Vector3, sag: number, r = 0.018) => {
      const mid = a.clone().lerp(b, 0.5).add(new THREE.Vector3(0, -sag, 0));
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      mb.add("cable", new THREE.TubeGeometry(curve, 20, r, 4, false));
    };
    for (let k = 0; k < 9; k++) {
      const a = v3(-11 + rng() * 6, y + 0.05 + rng() * 1.4, -7 + rng() * 5);
      const b = v3(-6 + rng() * 14, y + 0.02, -6 + rng() * 14);
      cable(a, b, 0.2 + rng() * 0.6);
    }
    for (let k = 0; k < 6; k++) cable(v3(-12.3, y + 1.2 + rng() * 0.6, -6 + k * 2.2), v3(-46 - rng() * 20, y - 6 - rng() * 10, -10 + k * 6), 3 + rng() * 3, 0.025);
    for (let k = 0; k < 4; k++) cable(v3(-11 + k * 1.1, y + 1.4, -8.2), v3(-30 + k * 12, y - 12, -60 - k * 8), 6, 0.025);
  }

  /** Hassan II Mosque on the skyline: 200 m minaret with zellige bands, lantern,
   *  brass finial and the green laser toward Mecca; floodlit prayer hall */
  private hassanII(mb: MergeBuilder, x: number, z: number) {
    mb.box("plaster", 300, 1.2, 230, x + 30, 0.6, z + 10, 0, false, 20);
    // prayer hall with arcades + green pyramid roofs
    mb.box("mosque", 170, 30, 96, x + 55, 15, z + 25, 0, false, 30);
    mb.box("mosque", 186, 12, 104, x + 55, 6, z + 25, 0, false, 15);
    for (const dx of [-55, 0, 55]) {
      const roof = new THREE.ConeGeometry(34, 14, 4, 1).rotateY(Math.PI / 4).scale(1, 1, 1.2).translate(x + 55 + dx, 37, z + 25);
      mb.add("greenTile", roof);
    }
    mb.box("lit", 186, 0.6, 0.6, x + 55, 1.6, z + 25 + 52.4, 0, false, 4);
    // minaret
    const mx = x - 60;
    const mz = z - 10;
    mb.box("mosque", 26, 176, 26, mx, 88, mz, 0, false, 26);
    for (const hy of [30, 72, 116, 160, 174]) mb.box("greenTile", 26.8, 3.6, 26.8, mx, hy, mz, 0, false, 6);
    mb.box("plaster", 30, 3, 30, mx, 177.5, mz, 0, false, 8);
    for (let k = -3; k <= 3; k++)
      for (const s of [-1, 1]) {
        mb.box("plaster", 1.6, 2.4, 1.6, mx + k * 4.2, 180.2, mz + s * 14.2, 0, false, 2);
        mb.box("plaster", 1.6, 2.4, 1.6, mx + s * 14.2, 180.2, mz + k * 4.2, 0, false, 2);
      }
    mb.box("mosque", 12, 18, 12, mx, 188, mz, 0, false, 12);
    mb.add("greenTile", new THREE.ConeGeometry(7.5, 6, 4, 1).rotateY(Math.PI / 4).translate(mx, 200, mz));
    mb.cylinder("lit", 0.4, 0.4, 10, mx, 206, mz, 8, false);
    for (const [hy, r] of [[203.5, 1.6], [206.5, 1.25], [209, 0.9]] as const) mb.add("lit", new THREE.SphereGeometry(r, 14, 10).translate(mx, hy, mz));
    for (const s of [-1, 1]) {
      mb.box("lit", 0.8, 170, 0.8, mx + s * 13.4, 88, mz + 13.4, 0, false, 4);
      mb.box("lit", 0.8, 170, 0.8, mx + s * 13.4, 88, mz - 13.4, 0, false, 4);
    }
    // laser toward Mecca (east), drawn as a long additive beam
    const beam = new THREE.CylinderGeometry(0.35, 0.9, 2600, 8, 1, true);
    beam.translate(0, 1300, 0).rotateZ(-Math.PI / 2 + 0.06).rotateY(0.25).translate(mx, 208, mz);
    mb.add("laser", beam);
  }

  /** AC units, satellite dishes, water tanks & vents — 3 instanced draw calls */
  private rooftopClutter(roofs: { x: number; y: number; z: number; w: number; d: number }[], rng: () => number) {
    const acGeo = this.track(new THREE.BoxGeometry(1.4, 0.9, 0.8));
    const acMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#c9ccd0", roughness: 0.5, metalness: 0.5 }), 0.75));
    const dishGeo = this.track(
      mergeGeometries([
        new THREE.SphereGeometry(0.55, 14, 6, 0, Math.PI * 2, 0, Math.PI / 3.2).rotateX(-Math.PI / 2.4).translate(0, 1.25, 0),
        new THREE.CylinderGeometry(0.04, 0.05, 1.2, 6).translate(0, 0.6, 0),
      ].map((g) => g.toNonIndexed())) ?? new THREE.BoxGeometry(),
    );
    const dishMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#e7e7e2", roughness: 0.35, metalness: 0.3, side: THREE.DoubleSide }), 0.2));
    const tankGeo = this.track(new THREE.CylinderGeometry(0.6, 0.6, 1.6, 12).translate(0, 0.8, 0));
    const tankMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#2f3a4a", roughness: 0.4, metalness: 0.4 }), 0.3));
    const n = roofs.length;
    const ac = new THREE.InstancedMesh(acGeo, acMat, n * 3);
    const dish = new THREE.InstancedMesh(dishGeo, dishMat, n * 2);
    const tank = new THREE.InstancedMesh(tankGeo, tankMat, n * 2);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    let na = 0;
    let nd = 0;
    let nt = 0;
    for (const r of roofs) {
      const spot = () => new THREE.Vector3(r.x + (rng() - 0.5) * (r.w - 4), r.y, r.z + (rng() - 0.5) * (r.d - 4));
      for (let k = 0; k < 1 + Math.floor(rng() * 3); k++) {
        const p = spot().add(new THREE.Vector3(0, 0.45, 0));
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.floor(rng() * 4) * (Math.PI / 2));
        ac.setMatrixAt(na++, m4.compose(p, q, one));
      }
      for (let k = 0; k < (rng() < 0.7 ? 1 + Math.floor(rng() * 2) : 0); k++) {
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 0.8 + rng() * 0.6);
        dish.setMatrixAt(nd++, m4.compose(spot(), q, one));
      }
      if (rng() < 0.6) {
        for (let k = 0; k < 1 + Math.floor(rng() * 2); k++) tank.setMatrixAt(nt++, m4.compose(spot(), q.identity(), one));
      }
    }
    ac.count = na;
    dish.count = nd;
    tank.count = nt;
    for (const im of [ac, dish, tank]) {
      im.castShadow = true;
      im.receiveShadow = true;
      this.add(im);
    }
  }

  objectives(): ObjectiveView[] {
    const killed = this.gunmen.filter((g) => !g.guard.alive).length;
    return [
      { id: "vip", label: "حمي موكب الـ VIP", state: this.vip.state === "arrived" ? "done" : this.vip.hp <= 0 ? "failed" : "active", progress: `${"❤️".repeat(Math.max(0, this.vip.hp))} ${Math.round(this.vip.progress * 100)}%` },
      { id: "gunmen", label: "صفّي المسلحين فالسطوح", state: killed >= 5 ? "done" : "active", progress: `${killed}/5` },
    ];
  }

  update(dt: number, t: number) {
    this.time = t;
    this.tick(dt, t);
    // convoy spacing
    for (let i = 1; i < this.convoy.length; i++) {
      const gap = this.convoy[i - 1].s - this.convoy[i].s;
      if (gap < 12 && this.convoy[i - 1].s > 0) this.convoy[i].speed = Math.min(this.convoy[i].speed, Math.max(0, gap - 8));
    }
    // lightning & thunder (thunder masks gunshots)
    this.nextFlash -= dt;
    if (this.nextFlash <= 0) {
      this.nextFlash = 10 + Math.random() * 8;
      this.flashT = 0;
      this.maskUntil = t + 3.2;
      this.ctx.audio.thunder(0.35 + Math.random() * 0.7, 1);
    }
    if (this.flashT >= 0) {
      this.flashT += dt;
      const f = this.flashT;
      this.flash = f < 0.08 ? 1 : f < 0.16 ? 0.2 : f < 0.24 ? 0.85 : Math.max(0, 0.6 - (f - 0.24) * 2.5);
      if (f > 0.6) {
        this.flashT = -1;
        this.flash = 0;
      }
    }
    this.thunderMask = t < this.maskUntil;

    // gunmen appear, aim, and fire at the VIP car
    for (const gm of this.gunmen) {
      const g = gm.guard;
      if (!g.alive) continue;
      if (t < gm.spawn) continue;
      if (g.pos.y < -10) {
        g.pos.copy(g.waypoints[0]);
        g.state = "alerted";
        this.ctx.toast("🎯 مسلح طلع للسطح!");
        this.ctx.audio.ui("alert");
      }
      g.state = "alerted";
      g.crouch = 0;
      g.peek = 0;
      g.yaw = Math.atan2(this.vip.group.position.x - g.pos.x, this.vip.group.position.z - g.pos.z);
      const aimTime = this.ctx.guards.everAlerted ? 6.5 : 9;
      gm.aim += dt;
      g.aim = gm.aim / aimTime;
      if (gm.aim >= aimTime && this.vip.state !== "arrived") {
        gm.aim = 0;
        gm.shots++;
        this.vip.hp--;
        this.ctx.fx.impact(this.vip.group.position.clone().add(v3(0, 1.2, 0)), "metal");
        this.ctx.fx.emit(true, { count: 6, pos: g.pos.clone().add(v3(0, 1.4, 0)), speed: 1, color: new THREE.Color(4, 2.5, 1), size: 1.2, grow: 1, life: 0.12 });
        this.ctx.toast("💥 الـ VIP تصاب!");
        if (this.vip.hp <= 0) {
          this.vip.destroy();
          this.fail("الـ VIP تقتل");
        }
      }
    }
    // the gunman's own guard AI should not walk away
    for (const gm of this.gunmen) gm.guard.cover = null;
    const allDead = this.gunmen.every((g) => !g.guard.alive);
    if (this.vip.state === "arrived" && allDead && this.status === "running") this.status = "success";
    if (this.vip.state === "arrived" && !allDead && t > 150) this.fail("بقاو مسلحين حيين");
  }

  wouldFinish(hit: HitInfo) {
    const alive = this.gunmen.filter((g) => g.guard.alive);
    return hit.kind === "guard" && hit.lethal && alive.length === 1 && alive[0].guard === hit.ref && this.vip.progress > 0.85;
  }

  get maskedAt() {
    return this.time;
  }
}

// =============================================================== 5. TOUBKAL

class ToubkalBlackout extends BaseScenario {
  private lights: Floodlights;
  private blackout = false;

  constructor(ctx: ScenarioCtx) {
    super(ctx);
    const padC = v3(0, 0, -540);
    const raw = (x: number, z: number) => {
      const m = 120 * ridged(x * 0.0016 + 7, z * 0.0016) + 40 * fbm2(x * 0.005, z * 0.005, 4);
      const valley = -150 * Math.exp(-(((z + 300) / 150) ** 2));
      return 260 + m + valley + 0.15 * Math.max(0, -z - 300);
    };
    const padH = raw(padC.x, padC.z) - 10;
    const height = (x: number, z: number) => {
      const d = Math.hypot((x - padC.x) / 1.3, z - padC.z);
      const w = 1 - smoothstep(95, 150, d);
      return raw(x, z) * (1 - w) + padH * w;
    };
    ctx.world.height = height;
    ctx.sniper.set(0, height(0, 0) + 1.6, 0);
    padC.y = padH;
    this.focus.copy(padC);
    this.focusRadius = 150;
    this.detectionMul = 2;

    const snow = this.track(groundTexture("#d7dde6", ["#c4ccd8", "#e6ebf1", "#b6bfcc"], 51));
    const terrain = buildTerrain({
      size: 2400, segments: ctx.quality.terrainSegments, center: new THREE.Vector2(0, -500), height, map: snow, repeat: 130, heat: 0.06,
      color: (_x, _z, _h, slope) => new THREE.Color("#eef3f8").lerp(new THREE.Color("#5b5f66"), smoothstep(0.55, 1.1, slope)),
    });
    this.disposables.push(terrain.geometry, terrain.material as THREE.Material);
    this.add(terrain);
    upgradeTerrain(terrain, "snow_02", { steep: "aerial_rocks_02", tint: "#eef3fa", repeat: 0.45 });

    const conc = this.track(concreteTexture(9, "#6b6e72"));
    const mats: Record<string, THREE.Material> = {
      wall: this.mat(withHeat(new THREE.MeshStandardMaterial({ map: conc, roughness: 0.8 }), 0.2)),
      steel: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#41464d", roughness: 0.5, metalness: 0.8 }), 0.15)),
      window: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ffd89a", emissive: "#ffb85a", emissiveIntensity: 4 }), 0.6)),
      green: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3f4a34", roughness: 0.8 }), 0.2)),
    };
    const mb = new MergeBuilder(ctx.world);
    const y = padH;
    const bld = (x: number, z: number, w: number, h: number, d: number, yaw = 0) => {
      mb.box("wall", w, h, d, padC.x + x, y + h / 2, padC.z + z, yaw, true, 6);
      mb.box("window", w * 0.5, 0.8, 0.1, padC.x + x, y + h * 0.65, padC.z + z + d / 2 + 0.06, yaw, false);
    };
    bld(-40, -20, 30, 7, 12);
    bld(30, -35, 24, 8, 14);
    bld(0, 30, 36, 6, 10);
    bld(55, 25, 14, 10, 14);
    mb.box("steel", 2, 40, 2, padC.x - 70, y + 20, padC.z - 40, 0, true, 2);
    for (let k = 0; k < 4; k++) mb.box("steel", 6 - k, 0.3, 0.3, padC.x - 70, y + 12 + k * 8, padC.z - 40, k, false, 2);
    // perimeter fence posts
    for (let a = 0; a < 48; a++) {
      const ang = (a / 48) * Math.PI * 2;
      mb.box("steel", 0.2, 3, 0.2, padC.x + Math.cos(ang) * 95, y + 1.5, padC.z + Math.sin(ang) * 70, 0, false, 2);
    }
    // crates
    const crates: { p: THREE.Vector3; yaw: number }[] = [];
    for (let k = 0; k < 10; k++) crates.push({ p: v3(padC.x - 10 + (k % 5) * 1.4, y + Math.floor(k / 5) * 0.75, padC.z - 5), yaw: 0 });
    this.props("wooden_military_crate", v3(1.2, 0.75, 0.75), crates, { heat: 0.18 });
    const barriers: { p: THREE.Vector3; yaw: number }[] = [];
    for (let k = 0; k < 9; k++) barriers.push({ p: v3(padC.x - 40 + k * 2.4, y, padC.z + 42), yaw: 0 });
    this.props("concrete_road_barrier", v3(2.2, 0.85, 0.6), barriers, { heat: 0.12 });
    this.props("portable_searchlight", v3(0.9, 1.4, 0.9), [{ p: v3(padC.x - 55, y, padC.z + 14), yaw: 2.2 }, { p: v3(padC.x + 34, y, padC.z - 30), yaw: -0.6 }], { heat: 0.7 });
    this.lights = new Floodlights(
      [
        { pos: v3(padC.x - 80, y, padC.z + 40), aim: v3(padC.x - 10, y, padC.z) },
        { pos: v3(padC.x + 80, y, padC.z + 40), aim: v3(padC.x + 15, y, padC.z - 5) },
        { pos: v3(padC.x - 70, y, padC.z - 60), aim: v3(padC.x - 5, y, padC.z - 10) },
        { pos: v3(padC.x + 75, y, padC.z - 55), aim: v3(padC.x + 10, y, padC.z + 10) },
      ],
      mb,
    );
    this.staticMeshes(mb, mats);
    void applyPBR(mats.wall as THREE.MeshStandardMaterial, "brushed_concrete", { repeat: 1.2, tint: "#8f939a" });
    this.add(this.lights.group);
    const sh = this.addShafts(this.lights.beams.length);
    for (const b of this.lights.beams) sh.add(b.from, b.to, 0.24, "#fff1cc", 0.5);
    this.shaftIntensity = 0.8;
    sh.setIntensity(this.shaftIntensity);
    this.addWisps(padC.clone(), v3(420, 6, 320), 45, "#7f93b8", 0.16, 44, v3(0.8, 0, 0.2));
    this.disposables.push(this.lights);

    this.transformer = new Transformer(v3(padC.x - 62, y, padC.z + 8), 0.3);
    this.add(this.transformer.group);
    this.barrels = new Barrels([v3(padC.x + 22, y, padC.z + 8), v3(padC.x + 23.2, y, padC.z + 8.6), v3(padC.x + 22.4, y, padC.z + 9.8), v3(padC.x - 30, y, padC.z - 28)]);
    this.add(this.barrels.mesh);

    const rng = makeRng(5);
    for (let i = 0; i < 8; i++) {
      const p = v3(padC.x + (rng() - 0.5) * 120, y, padC.z + (rng() - 0.5) * 80);
      const q = p.clone().add(v3((rng() - 0.5) * 40, 0, (rng() - 0.5) * 30));
      ctx.guards.add({ pos: p, waypoints: [p, q], outfit: 4, tag: "guard", cover: p.clone().add(v3(2, 0, 2)), speed: 1.1 });
    }
    this.instancedRocks(160, (_i, r) => {
      const x = (r() - 0.5) * 1400;
      const z = -100 - r() * 900;
      if (Math.hypot(x - padC.x, z - padC.z) < 130) return null;
      return v3(x, height(x, z), z);
    }, "#4f535a", [1.5, 7], 0.08);
  }

  objectives(): ObjectiveView[] {
    const killed = 8 - this.countAlive("guard");
    return [
      { id: "power", label: "طفي الضو (الترانسفورماتور)", state: this.blackout ? "done" : "active", progress: this.blackout ? "OFF" : "ON" },
      { id: "guards", label: "صفّي الحراس", state: killed >= 8 ? "done" : "active", progress: `${killed}/8` },
    ];
  }

  update(dt: number, t: number) {
    this.tick(dt, t);
    this.detectionMul = this.blackout ? 0.8 : 2;
    if (this.blackout && this.countAlive("guard") === 0 && this.status === "running") this.status = "success";
  }

  onEvent(e: string) {
    if (e === "blackout" && !this.blackout) {
      this.blackout = true;
      this.lights.setOn(false);
      this.shaftIntensity = 0;
      this.shafts?.setIntensity(0);
      this.ctx.toast("🌑 الضو طفا! شعل الرؤية الليلية");
      for (const g of this.ctx.guards.alive("guard")) {
        g.state = "suspicious";
        g.timer = 8;
        g.lookYaw = Math.atan2(this.transformer!.group.position.x - g.pos.x, this.transformer!.group.position.z - g.pos.z);
      }
    }
  }

  wouldFinish(hit: HitInfo) {
    if (hit.kind === "transformer") return this.countAlive("guard") === 0;
    return hit.kind === "guard" && hit.lethal && this.blackout && this.countAlive("guard") === 1;
  }
}

export function createScenario(id: Exclude<MissionId, "fes" | "atlas">, ctx: ScenarioCtx): Scenario {
  switch (id) {
    case "tangier":
      return new TangierPort(ctx);
    case "tangier_raid":
      return new TangierPort(ctx, true);
    case "merzouga":
      return new MerzougaKasbah(ctx);
    case "casablanca":
      return new CasablancaStorm(ctx);
    case "toubkal":
      return new ToubkalBlackout(ctx);
  }
}
