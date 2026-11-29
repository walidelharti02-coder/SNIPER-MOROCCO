// Mission scenarios: builds each Moroccan environment (merged/instanced
// geometry, < 70 draw calls) and runs its objective logic.
//   1 Tangier night port · 2 Tizi n'Tichka convoy · 3 Merzouga kasbah
//   4 Casablanca storm rooftops · 5 Toubkal blackout

import * as THREE from "three";
import type { Loadout } from "../armory";
import type { TacticalAudio } from "../audio/tacticalAudio";
import type { FX } from "../effects/fx";
import { adobeTexture, concreteTexture, containerTexture, flagTexture, groundTexture, waterNormal, windowsTexture } from "../graphics/textures";
import { withHeat } from "../graphics/vision";
import { clamp, fbm2, makeRng, ridged, smoothstep } from "../math";
import type { HitInfo, MissionId, ObjectiveView, QualityProfile } from "../types";
import { Barrels, createVehicleMaterials, Floodlights, Transformer, Vehicle, type Guard, type GuardSystem } from "../world/actors";
import { MergeBuilder, type StaticWorld } from "../world/structures";
import { buildTerrain, upgradeTerrain } from "../world/terrain";
import { applyPBR, upgradeInstanced, type PropName } from "../graphics/assetLibrary";
import { FogWisps, LightShafts, ShoreFoam } from "../effects/atmosphere";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** Tangier ocean: gentle vertex swell + second, counter-scrolling normal layer */
function oceanify(mat: THREE.MeshStandardMaterial) {
  const uTime = { value: 0 };
  mat.userData.uTime = uTime;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    shader.uniforms.uOceanTime = uTime;
    shader.vertexShader = "uniform float uOceanTime;\n" + shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      transformed.y += sin(position.x * 0.045 + uOceanTime * 0.9) * 0.22 + sin(position.z * 0.07 - uOceanTime * 1.3) * 0.16 + sin((position.x + position.z) * 0.13 + uOceanTime * 1.9) * 0.06;`,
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
  mat.customProgramCacheKey = () => `${prevKey()}|ocean`;
}

/** world-space puddle / wet-sheen variation on top of any PBR roughness */
function wetVariation(mat: THREE.MeshStandardMaterial, scale: number) {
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

    const concrete = this.track(concreteTexture(4, "#6f6c68"));
    const mats: Record<string, THREE.Material> = {
      ground: this.mat(withHeat(new THREE.MeshStandardMaterial({ map: concrete, color: "#7b7974", roughness: 0.55, metalness: 0.1 }), 0.14)),
      wall: this.mat(withHeat(new THREE.MeshStandardMaterial({ map: concrete, color: "#8c8f96", roughness: 0.8 }), 0.12)),
      crane: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#d9a21b", roughness: 0.5, metalness: 0.6 }), 0.12)),
      steel: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3b3f45", roughness: 0.5, metalness: 0.8 }), 0.12)),
      neonPink: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ff3fa4", emissive: "#ff2b96", emissiveIntensity: 2.2 }), 0.5)),
      neonCyan: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3ff2ff", emissive: "#22e0ff", emissiveIntensity: 2.2 }), 0.5)),
      sodium: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ffcf8a", emissive: "#ffa23a", emissiveIntensity: 2.6 }), 0.7)),
    };
    const mb = new MergeBuilder(world);
    // land + quay
    mb.box("ground", 900, 2, 470, 0, -1, -26, 0, false, 12);
    mb.box("wall", 900, 4, 2, 0, -2, -262, 0, false, 6);
    // sniper warehouse + side warehouses
    mb.box("wall", 46, 32, 34, 0, 16, 10, 0, true, 8);
    for (const x of [-170, 170, -300, 300]) mb.box("wall", 70, 18 + (x > 0 ? 6 : 0), 40, x, 9, -60, 0, true, 8);
    mb.box("neonPink", 30, 1.2, 0.3, -170, 15, -40.2, 0, false);
    mb.box("neonCyan", 26, 1.2, 0.3, 170, 21, -40.2, 0, false);
    // gantry cranes
    for (const x of [-110, 0, 110]) {
      for (const dx of [-8, 8]) for (const dz of [-6, 6]) mb.box("crane", 1.4, 46, 1.4, x + dx, 23, -250 + dz, 0, true, 4);
      mb.box("crane", 20, 3, 15, x, 46, -250, 0, true, 4);
      mb.box("crane", 3, 2.5, 90, x, 48, -280, 0, false, 4);
      mb.box("steel", 2, 1, 2, x, 30, -300, 0, false, 2);
      mb.box("sodium", 1.5, 0.6, 1.5, x, 46, -305, 0, false);
    }
    // light poles
    for (let x = -240; x <= 240; x += 80) {
      mb.box("steel", 0.4, 16, 0.4, x, 8, -200, 0, true, 2);
      mb.box("sodium", 1.6, 0.5, 0.8, x, 16.2, -200, 0, false);
    }
    // bollards & quay edge
    for (let x = -300; x <= 300; x += 20) mb.cylinder("steel", 0.3, 0.35, 0.8, x, 0.4, -259, 8, true);
    this.staticMeshes(mb, mats);
    void applyPBR(mats.ground as THREE.MeshStandardMaterial, "brushed_concrete", { repeat: 3, tint: "#8f8d88", roughness: 0.75 });
    void applyPBR(mats.wall as THREE.MeshStandardMaterial, "brushed_concrete", { repeat: 1.5, tint: "#9aa0a8" });

    // shipping containers: one instanced draw call
    const cTex = this.track(containerTexture());
    const cGeo = this.track(new THREE.BoxGeometry(2.45, 2.6, 6.1));
    const cMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ map: cTex, roughness: 0.6, metalness: 0.4 }), 0.18));
    const cols = ["#b3261e", "#1f5fa8", "#2e7d4f", "#c98a1b", "#6b6f78", "#7a2f6a", "#d0d4d8"];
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
    const cont = new THREE.InstancedMesh(cGeo, cMat, slots.length);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    slots.forEach((s, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw);
      m4.compose(s.p, q, new THREE.Vector3(1, 1, 1));
      cont.setMatrixAt(i, m4);
      cont.setColorAt(i, new THREE.Color(cols[Math.floor(rng() * cols.length)]));
      world.addBox(s.p, v3(3.05, 1.3, 1.23), 0);
    });
    cont.castShadow = cont.receiveShadow = true;
    this.add(cont);
    void applyPBR(cMat, "corrugated_iron_02", { tint: "#ffffff", normalScale: 1.4 });

    // animated sea: glossy PBR water reflecting the HDRI (no extra reflection render pass)
    this.normal = this.track(waterNormal());
    this.normal.repeat.set(60, 60);
    this.waterMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#0b2633", roughness: 0.48, metalness: 0.05, envMapIntensity: 0.14, normalMap: this.normal, normalScale: new THREE.Vector2(0.6, 0.6) }), 0.2));
    new THREE.TextureLoader().load("/assets/water/waternormals.jpg", (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(80, 80);
      this.track(t);
      this.waterMat.normalMap = t;
      this.waterMat.needsUpdate = true;
      this.normal = t;
    });
    oceanify(this.waterMat);
    const waterMesh = new THREE.Mesh(this.track(new THREE.PlaneGeometry(3000, 2000, 150, 100).rotateX(-Math.PI / 2)), this.waterMat);
    waterMesh.position.set(0, -1, -1262);
    this.add(waterMesh);
    const foam = this.track(new ShoreFoam(-450, 450, -262.5, 9, -0.8));
    this.add(foam.mesh);
    this.animated.push((_dt, t) => {
      foam.update(t);
      (this.waterMat.userData.uTime as { value: number }).value = t;
    });
    this.animated.push((_dt, t) => this.normal.offset.set(t * 0.01, t * 0.006));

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
    for (let x = -240; x <= 240; x += 7) if (Math.abs(x - 30) > 18) barriers.push({ p: v3(x, 0, -257.5), yaw: 0 });
    this.props("concrete_road_barrier", v3(2.2, 0.85, 0.6), barriers, { heat: 0.14 });

    // volumetric lamp shafts + harbor mist
    const sh = this.addShafts(12);
    for (const x of [-110, 0, 110]) sh.add(v3(x, 45.6, -305), v3(x + 6, -1, -300), 0.3, "#ffb35a", 0.5);
    for (let x = -240; x <= 240; x += 80) sh.add(v3(x, 15.8, -200), v3(x, 0, -199), 0.42, "#ffb35a", 0.55);
    this.shaftIntensity = 0.9;
    sh.setIntensity(this.shaftIntensity);
    this.addWisps(v3(0, 0, -330), v3(640, 5, 260), 60, "#6f8096", 0.2, 46, v3(1.2, 0, 0.4));
  }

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

// =============================================================== 2. ATLAS

class AtlasPass extends BaseScenario {
  private trucks: Vehicle[] = [];
  private stoppedCount = 0;

  constructor(ctx: ScenarioCtx) {
    super(ctx);
    const roadZ = (x: number) => -705 + 85 * Math.sin(x / 170);
    const raw = (x: number, z: number) => {
      const h0 = 70 * ridged(x * 0.0018 + 3, z * 0.0018) + 35 * fbm2(x * 0.006, z * 0.006, 4);
      const valley = -190 * Math.exp(-(((z + 380) / 180) ** 2));
      const far = 0.2 * Math.max(0, -z - 380);
      const near = 0.12 * Math.max(0, z);
      return 200 + h0 + valley + far + near;
    };
    const roadH = (x: number) => raw(x, roadZ(x));
    const height = (x: number, z: number) => {
      const d = Math.abs(z - roadZ(x));
      const w = 1 - smoothstep(6, 16, d);
      return w > 0 ? raw(x, z) * (1 - w) + roadH(x) * w : raw(x, z);
    };
    ctx.world.height = height;
    ctx.sniper.set(0, height(0, 0) + 1.6, 0);
    this.focus.set(0, roadH(0), roadZ(0));
    this.focusRadius = 260;

    const tex = this.track(groundTexture("#7d7466", ["#6b6357", "#8d8475", "#5c564c", "#9a907f"], 21));
    const terrain = buildTerrain({
      size: 2600, segments: ctx.quality.terrainSegments, center: new THREE.Vector2(0, -500), height, map: tex, repeat: 120,
      color: (_x, _z, h, slope) => {
        const c = new THREE.Color("#8b8170");
        if (slope < 0.35) c.lerp(new THREE.Color("#6f7a4a"), 0.45);
        if (h > 330) c.lerp(new THREE.Color("#e9edf0"), smoothstep(330, 380, h));
        return c;
      },
    });
    this.disposables.push(terrain.geometry, terrain.material as THREE.Material);
    this.add(terrain);
    upgradeTerrain(terrain, "aerial_rocks_02", { tint: "#f2ece0", normalScale: 1.4, repeat: 0.3, keepVertexColors: true });

    // road ribbon
    const pts: THREE.Vector3[] = [];
    for (let x = -650; x <= 650; x += 10) pts.push(v3(x, roadH(x) + 0.15, roadZ(x)));
    const pos: number[] = [];
    const idx: number[] = [];
    const ruv: number[] = [];
    pts.forEach((p, i) => {
      ruv.push(0, i * 1.1, 1, i * 1.1);
      const nx = pts[Math.min(i + 1, pts.length - 1)].x - pts[Math.max(0, i - 1)].x;
      const nz = pts[Math.min(i + 1, pts.length - 1)].z - pts[Math.max(0, i - 1)].z;
      const l = Math.hypot(nx, nz);
      const ox = (-nz / l) * 4.5;
      const oz = (nx / l) * 4.5;
      pos.push(p.x + ox, p.y, p.z + oz, p.x - ox, p.y, p.z - oz);
      if (i > 0) {
        const k = (i - 1) * 2;
        idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    });
    const rg = this.track(new THREE.BufferGeometry());
    rg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    rg.setAttribute("uv", new THREE.Float32BufferAttribute(ruv, 2));
    rg.setIndex(idx);
    rg.computeVertexNormals();
    const road = new THREE.Mesh(rg, this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3b3b3d", roughness: 0.85, side: THREE.DoubleSide }), 0.2)));
    road.receiveShadow = true;
    this.add(road);
    void applyPBR(road.material as THREE.MeshStandardMaterial, "asphalt_02", { tint: "#c9c9c9" });

    // rocks & junipers
    const clusters = Array.from({ length: 34 }, (_, i) => {
      const cr = makeRng(500 + i);
      return { x: (cr() - 0.5) * 1500, z: -150 - cr() * 1000, r: 25 + cr() * 60 };
    });
    this.instancedRocks(320, (i, r) => {
      const c = clusters[i % clusters.length];
      const a = r() * Math.PI * 2;
      const d = Math.pow(r(), 0.6) * c.r;
      const x = c.x + Math.cos(a) * d;
      const z = c.z + Math.sin(a) * d;
      if (Math.abs(z - roadZ(x)) < 14) return null;
      return v3(x, height(x, z), z);
    }, "#7a7266", [1.2, 6]);
    const treeGeo = this.track(new THREE.ConeGeometry(2.2, 7, 7).translate(0, 3.5, 0));
    const treeMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#2f4a2b", roughness: 0.9, flatShading: true }), 0.2));
    const trees = new THREE.InstancedMesh(treeGeo, treeMat, 220);
    const rng = makeRng(77);
    const m4 = new THREE.Matrix4();
    let n = 0;
    for (let i = 0; i < 220; i++) {
      const c = clusters[(i * 7) % clusters.length];
      const a = rng() * Math.PI * 2;
      const dd = Math.pow(rng(), 0.7) * c.r * 1.3;
      const x = c.x + Math.cos(a) * dd;
      const z = c.z + Math.sin(a) * dd;
      if (Math.abs(z - roadZ(x)) < 16 || height(x, z) > 330) continue;
      const s = 0.7 + rng() * 0.8;
      m4.makeScale(s, s, s).setPosition(x, height(x, z), z);
      trees.setMatrixAt(n++, m4);
    }
    trees.count = n;
    trees.castShadow = true;
    this.add(trees);

    // valley mist banks drifting with the crosswind
    this.addWisps(v3(0, 0, -420), v3(1300, 40, 520), 55, "#d5dde2", 0.2, 90, v3(3.5, 0, 0.3));

    // wind flags (near the sniper and on the road)
    const wind = new THREE.Vector3(Math.cos(0), 0, 0).multiplyScalar(9);
    this.flags([v3(14, height(14, -30), -30), v3(-120, roadH(-120), roadZ(-120) + 9), v3(160, roadH(160), roadZ(160) + 9)], wind, ["#c1272d", "#006233"]);

    // armored convoy
    const mats = createVehicleMaterials("#4a4f3a", 0.45);
    Object.values(mats).forEach((m) => this.mat(m));
    const path = pts.slice(5).map((p) => p.clone().setY(p.y - 0.1));
    for (let i = 0; i < 3; i++) {
      const tr = new Vehicle({ kind: "truck", path, speed: 10.5, delay: 6 + i * 3.2, tag: `truck${i}`, engineShots: ctx.loadout.engineShots }, mats);
      this.trucks.push(tr);
      this.vehicles.push(tr);
      this.add(tr.group);
    }
    // soldiers riding on the trucks' cargo beds (bonus targets)
    ctx.guards.add({ pos: v3(0, 0, 0), outfit: 4, tag: "soldier", attach: { vehicle: this.trucks[1], local: v3(0, 3.35, -3), yaw: Math.PI / 2 } });
  }

  objectives(): ObjectiveView[] {
    const stopped = this.trucks.filter((t) => t.state === "disabled" || t.state === "destroyed").length;
    return [{ id: "convoy", label: "وقّف الكاميونات المدرعة", state: stopped >= 3 ? "done" : this.status === "failed" ? "failed" : "active", progress: `${stopped}/3` }];
  }

  update(dt: number, t: number) {
    // trucks behind a stopped vehicle get blocked on the narrow road
    for (let i = 1; i < this.trucks.length; i++) {
      const me = this.trucks[i];
      for (let j = 0; j < i; j++) {
        const ahead = this.trucks[j];
        if ((ahead.state === "disabled" || ahead.state === "destroyed") && ahead.s - me.s < 16 && ahead.s > me.s) me.speed = Math.min(me.speed, Math.max(0, (ahead.s - me.s - 12) * 0.8));
      }
    }
    this.tick(dt, t);
    this.stoppedCount = this.trucks.filter((x) => x.state === "disabled" || x.state === "destroyed").length;
    if (this.trucks.some((x) => x.state === "arrived")) this.fail("كاميون فلت من الممر");
    if (this.stoppedCount === 3 && this.status === "running") this.status = "success";
  }

  wouldFinish(hit: HitInfo) {
    if (this.stoppedCount !== 2) return false;
    if (hit.kind === "vehicle-tire") return true;
    if (hit.kind === "vehicle-engine") {
      const v = hit.ref as Vehicle;
      return v.engineHits + 1 >= v.engineShots;
    }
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
    upgradeTerrain(terrain, "aerial_sand", { tint: "#ffd2a6", normalScale: 1.1, repeat: 0.5 });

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
    // palms (cover)
    const palms = [v3(60, 0, -405), v3(80, 0, -420), v3(-50, 0, -400), v3(110, 0, -395), v3(25, 0, -385)];
    for (const p of palms) {
      const y = height(p.x, p.z);
      mb.cylinder("trunk", 0.35, 0.5, 11, p.x, y + 5.5, p.z, 7, true);
      for (let a = 0; a < 6; a++) {
        const geo = new THREE.ConeGeometry(0.8, 5, 4).rotateZ(Math.PI / 2 + 0.4).translate(2.4, 0, 0).rotateY((a / 6) * Math.PI * 2).translate(p.x, y + 11, p.z);
        mb.add("palm", geo);
      }
    }
    // helicopter at the LZ + red flares
    const ly = height(this.lz.x, this.lz.z);
    this.lz.y = ly;
    mb.box("heli", 3, 2.6, 9, this.lz.x, ly + 1.8, this.lz.z, 0.4, true, 2);
    mb.box("heli", 0.8, 0.8, 7, this.lz.x - 2.6 * Math.sin(0.4) - 0, ly + 2.4, this.lz.z - 7 * Math.cos(0.4) * 0.8, 0.4, false, 2);
    for (const o of [-6, 6]) mb.cylinder("flare", 0.15, 0.15, 0.4, this.lz.x + o, ly + 0.2, this.lz.z + 5, 6, false);
    this.staticMeshes(mb, mats);
    void applyPBR(mats.adobe as THREE.MeshStandardMaterial, "patterned_clay_plaster", { tint: "#e7a77a", normalScale: 1.5 });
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
      neonA: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ff3d7f", emissive: "#ff2266", emissiveIntensity: 7 }), 0.5)),
      neonB: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#3dd2ff", emissive: "#1fbfff", emissiveIntensity: 7 }), 0.5)),
      street: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ffcf8a", emissive: "#ffb45a", emissiveIntensity: 6 }), 0.6)),
    };
    wins.forEach((w, i) => {
      mats[`b${i}`] = this.mat(withHeat(new THREE.MeshStandardMaterial({ map: w.map, emissiveMap: w.emissive, emissive: "#ffffff", emissiveIntensity: 1.4, roughness: 0.6 }), 0.16));
    });
    const mb = new MergeBuilder(ctx.world);
    mb.box("ground", 1600, 1, 1600, 0, -0.5, -400, 0, false, 20);
    mb.box("b0", 24, 60, 24, 0, 30, 4, 0, true, 14);
    const rng = makeRng(99);
    const roofs: { x: number; y: number; z: number; w: number; d: number }[] = [];
    // city blocks; streets every 60 m (z = -300 is the convoy avenue)
    for (let bx = -480; bx <= 480; bx += 60) {
      for (let bz = -720; bz <= -60; bz += 60) {
        if (Math.abs(bz + 300) < 20) continue;
        if (Math.abs(bx - 270) < 20 && bz < -300) continue;
        if (Math.abs(bx) < 40 && bz > -100) continue;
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
    this.staticMeshes(mb, mats);
    this.rooftopClutter(roofs, rng);
    const sh = this.addShafts(24);
    for (let x = -420; x <= 420; x += 40) sh.add(v3(x, 8.8, -291), v3(x, 0, -290.5), 0.55, "#ffcf8a", 0.5);
    this.shaftIntensity = 0.85;
    sh.setIntensity(this.shaftIntensity);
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

export function createScenario(id: Exclude<MissionId, "fes">, ctx: ScenarioCtx): Scenario {
  switch (id) {
    case "tangier":
      return new TangierPort(ctx);
    case "tangier_raid":
      return new TangierPort(ctx, true);
    case "atlas":
      return new AtlasPass(ctx);
    case "merzouga":
      return new MerzougaKasbah(ctx);
    case "casablanca":
      return new CasablancaStorm(ctx);
    case "toubkal":
      return new ToubkalBlackout(ctx);
  }
}
