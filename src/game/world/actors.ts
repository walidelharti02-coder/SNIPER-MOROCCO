// Dynamic actors:
//  • GuardSystem — every guard (and the hostage) rendered through 4 shared
//    InstancedMeshes, with Patrol → Suspicious → Alerted / Taking Cover AI,
//    noise propagation and analytic head/body hitboxes.
//  • Vehicle — path-following trucks / cars / speedboat with engine, tyre and
//    body hit zones (merged meshes, 3-4 draw calls each).
//  • Barrels (instanced, explosive), Transformer, Floodlights.

import * as THREE from "three";
import { clamp, damp } from "../math";
import { withHeat } from "../graphics/vision";
import { MergeBuilder, segmentOBB, type OBox } from "./structures";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";
import type { LoadedModel } from "../assets/glbLoader";
import { upgradeInstanced } from "../graphics/assetLibrary";

// ------------------------------------------------------------- helpers

const tmpM = new THREE.Matrix4();
const tmpM2 = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const tmpS = new THREE.Vector3();
const yAxis = new THREE.Vector3(0, 1, 0);

/** segment vs sphere → t in [0,1] or -1 */
export function segmentSphere(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, r: number): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const fx = a.x - c.x, fy = a.y - c.y, fz = a.z - c.z;
  const A = dx * dx + dy * dy + dz * dz;
  const B = 2 * (fx * dx + fy * dy + fz * dz);
  const C = fx * fx + fy * fy + fz * fz - r * r;
  const disc = B * B - 4 * A * C;
  if (disc < 0 || A < 1e-12) return -1;
  const s = Math.sqrt(disc);
  const t1 = (-B - s) / (2 * A);
  if (t1 >= 0 && t1 <= 1) return t1;
  const t2 = (-B + s) / (2 * A);
  if (t1 < 0 && t2 >= 0) return 0;
  return -1;
}

/** swept segment a→b vs capsule (p0→p1, radius r) → t in [0,1] or -1 */
export function segmentCapsule(a: THREE.Vector3, b: THREE.Vector3, p0: THREE.Vector3, p1: THREE.Vector3, r: number): number {
  // closest approach between the two segments, then refine along a→b
  const steps = 10;
  let bestT = -1;
  let prevInside = false;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    tmpSeg.copy(a).lerp(b, t);
    const inside = distPointSegment(tmpSeg, p0, p1) <= r;
    if (inside && !prevInside) {
      let lo = Math.max(0, (i - 1) / steps);
      let hi = t;
      if (i === 0) return 0;
      for (let k = 0; k < 10; k++) {
        const m = (lo + hi) / 2;
        tmpSeg.copy(a).lerp(b, m);
        if (distPointSegment(tmpSeg, p0, p1) <= r) hi = m;
        else lo = m;
      }
      bestT = hi;
      break;
    }
    prevInside = inside;
  }
  if (bestT >= 0) return bestT;
  // fast segments: a single interval may skip the capsule → analytic closest points
  const u = tmpU.subVectors(b, a);
  const v = tmpW.subVectors(p1, p0);
  const w0 = tmpS.subVectors(a, p0);
  const A = u.dot(u), B = u.dot(v), C = v.dot(v), D = u.dot(w0), E = v.dot(w0);
  const den = A * C - B * B;
  let sc = den > 1e-9 ? clamp((B * E - C * D) / den, 0, 1) : 0;
  const tc = C > 1e-9 ? clamp((B * sc + E) / C, 0, 1) : 0;
  sc = A > 1e-9 ? clamp((tc * B - D) / A, 0, 1) : 0;
  const pa = tmpSeg.copy(a).addScaledVector(u, sc);
  const pb = tmpQ2.copy(p0).addScaledVector(v, tc);
  if (pa.distanceTo(pb) > r) return -1;
  // back off to the entry point
  return clamp(sc - Math.sqrt(Math.max(0, r * r - pa.distanceToSquared(pb))) / Math.sqrt(A), 0, 1);
}

const tmpSeg = new THREE.Vector3();
const tmpU = new THREE.Vector3();
const tmpW = new THREE.Vector3();
const tmpQ2 = new THREE.Vector3();
const tmpP = new THREE.Vector3();
function distPointSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) {
  const ab = tmpU.subVectors(b, a);
  const t = clamp(tmpP.subVectors(p, a).dot(ab) / Math.max(1e-9, ab.lengthSq()), 0, 1);
  return tmpP.copy(a).addScaledVector(ab, t).distanceTo(p);
}

// ------------------------------------------------------------- guards

export type GuardState = "patrol" | "suspicious" | "alerted" | "dead";

export const OUTFITS = [
  { torso: "#2b2f36", legs: "#1d2026", head: "#6b4a35" }, // smuggler: dark jacket
  { torso: "#a88d63", legs: "#7a6447", head: "#d9cba8" }, // desert guard + shemagh
  { torso: "#17191d", legs: "#111214", head: "#22252a" }, // urban gunman, balaclava
  { torso: "#f2f0ea", legs: "#c9c3b6", head: "#b07a52" }, // hostage
  { torso: "#4d5538", legs: "#3c4230", head: "#2b2e24" }, // mountain soldier
];

export interface Guard {
  id: number;
  pos: THREE.Vector3;
  yaw: number;
  state: GuardState;
  waypoints: THREE.Vector3[];
  wp: number;
  wait: number;
  speed: number;
  timer: number;
  crouch: number;
  fall: number;
  outfit: number;
  tag: string;
  cover: THREE.Vector3 | null;
  lookYaw: number;
  peek: number;
  attach: { vehicle: Vehicle; local: THREE.Vector3; yaw: number } | null;
  alive: boolean;
  /** seconds spent aiming at something (scenario use) */
  aim: number;
  wasAlerted: boolean;
  /** 100 = healthy; sniper rounds always kill, AR/SMG rounds chip */
  hp: number;
  /** assault missions: engaged from cover point `zone` */
  zone: number;
}

export interface GuardHit {
  guard: Guard;
  t: number;
  headshot: boolean;
  point: THREE.Vector3;
}

export interface GuardOpts {
  pos: THREE.Vector3;
  waypoints?: THREE.Vector3[];
  yaw?: number;
  outfit?: number;
  tag?: string;
  speed?: number;
  cover?: THREE.Vector3 | null;
  attach?: { vehicle: Vehicle; local: THREE.Vector3; yaw: number };
  zone?: number;
  hp?: number;
}

export class GuardSystem {
  readonly group = new THREE.Group();
  readonly guards: Guard[] = [];
  private parts: THREE.InstancedMesh[];
  private geos: THREE.BufferGeometry[];
  private mats: THREE.Material[];
  everAlerted = false;
  private sniper: THREE.Vector3;

  constructor(max: number, sniper: THREE.Vector3) {
    this.sniper = sniper.clone();
    const legs = new THREE.BoxGeometry(0.36, 1, 0.24).translate(0, 0.5, 0);
    const torso = new THREE.BoxGeometry(0.48, 0.62, 0.28);
    const head = new THREE.SphereGeometry(0.14, 10, 8);
    const gun = new THREE.BoxGeometry(0.07, 0.09, 0.9);
    this.geos = [legs, torso, head, gun];
    const heats = [0.78, 0.92, 1.0, 0.3];
    this.mats = heats.map((h, i) => withHeat(new THREE.MeshStandardMaterial({ color: i === 3 ? "#1a1a1a" : "#ffffff", roughness: i === 3 ? 0.4 : 0.85, metalness: i === 3 ? 0.6 : 0 }), h));
    this.parts = this.geos.map((g, i) => {
      const m = new THREE.InstancedMesh(g, this.mats[i], max);
      m.count = 0;
      m.castShadow = true;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    });
  }

  add(o: GuardOpts): Guard {
    const g: Guard = {
      id: this.guards.length,
      pos: o.pos.clone(),
      yaw: o.yaw ?? 0,
      state: "patrol",
      waypoints: o.waypoints ?? [],
      wp: 0,
      wait: Math.random() * 2,
      speed: o.speed ?? 1.25,
      timer: 0,
      crouch: 0,
      fall: 0,
      outfit: o.outfit ?? 0,
      tag: o.tag ?? "guard",
      cover: o.cover ?? null,
      lookYaw: o.yaw ?? 0,
      peek: Math.random() * 3,
      attach: o.attach ?? null,
      alive: true,
      aim: 0,
      wasAlerted: false,
      hp: o.hp ?? 100,
      zone: o.zone ?? 0,
    };
    this.guards.push(g);
    const i = g.id;
    const out = OUTFITS[g.outfit];
    const c = new THREE.Color();
    this.parts[0].setColorAt(i, c.set(out.legs));
    this.parts[1].setColorAt(i, c.set(out.torso));
    this.parts[2].setColorAt(i, c.set(out.head));
    this.parts[3].setColorAt(i, c.set("#ffffff"));
    this.parts.forEach((p) => {
      p.count = this.guards.length;
      if (p.instanceColor) p.instanceColor.needsUpdate = true;
    });
    return g;
  }

  /** the player moved (assault missions): guards now face the new position */
  setTarget(p: THREE.Vector3) {
    this.sniper.copy(p);
  }

  alive(tag?: string) {
    return this.guards.filter((g) => g.alive && (!tag || g.tag === tag));
  }

  kill(g: Guard) {
    if (!g.alive) return;
    g.alive = false;
    g.state = "dead";
  }

  setAlerted(g: Guard, from: THREE.Vector3) {
    if (!g.alive || g.tag === "hostage") return;
    if (g.state !== "alerted") g.timer = 0;
    g.state = "alerted";
    g.lookYaw = Math.atan2(from.x - g.pos.x, from.z - g.pos.z);
    g.wasAlerted = true;
    this.everAlerted = true;
  }

  /** level 1 = suspicious, 2 = alerted */
  emitNoise(pos: THREE.Vector3, radius: number, level: 1 | 2, source: THREE.Vector3) {
    for (const g of this.guards) {
      if (!g.alive || g.tag === "hostage") continue;
      if (g.pos.distanceTo(pos) > radius) continue;
      if (level === 2) this.setAlerted(g, source);
      else if (g.state === "patrol") {
        g.state = "suspicious";
        g.timer = 5 + Math.random() * 2;
        g.lookYaw = Math.atan2(source.x - g.pos.x, source.z - g.pos.z);
      }
    }
  }

  /** guards currently exposed & looking for the sniper */
  spotters(): number {
    let n = 0;
    for (const g of this.guards) if (g.alive && g.state === "alerted" && g.crouch < 0.5) n++;
    return n;
  }

  update(dt: number) {
    for (const g of this.guards) {
      if (g.attach) {
        const v = g.attach.vehicle;
        g.pos.copy(g.attach.local).applyQuaternion(v.group.quaternion).add(v.group.position);
        if (g.alive && g.state !== "alerted") g.yaw = v.yaw + g.attach.yaw;
      }
      if (!g.alive) {
        g.fall = Math.min(Math.PI / 2, g.fall + dt * 4.2);
        continue;
      }
      switch (g.state) {
        case "patrol": {
          g.crouch = Math.max(0, g.crouch - dt * 2);
          if (g.attach || g.waypoints.length === 0) break;
          if (g.wait > 0) {
            g.wait -= dt;
            break;
          }
          const target = g.waypoints[g.wp];
          tmpV.subVectors(target, g.pos).setY(0);
          const d = tmpV.length();
          if (d < 0.3) {
            g.wp = (g.wp + 1) % g.waypoints.length;
            g.wait = 1.5 + Math.random() * 2.5;
          } else {
            g.pos.addScaledVector(tmpV.normalize(), Math.min(d, g.speed * dt));
            g.pos.y = target.y;
            g.yaw = turn(g.yaw, Math.atan2(tmpV.x, tmpV.z), dt * 4);
          }
          break;
        }
        case "suspicious": {
          g.yaw = turn(g.yaw, g.lookYaw, dt * 3);
          g.timer -= dt;
          if (g.timer <= 0) g.state = "patrol";
          break;
        }
        case "alerted": {
          g.timer += dt;
          if (g.cover && !g.attach) {
            tmpV.subVectors(g.cover, g.pos).setY(0);
            const d = tmpV.length();
            if (d > 0.4) {
              g.pos.addScaledVector(tmpV.normalize(), Math.min(d, 3.6 * dt));
              g.pos.y = g.cover.y;
              g.yaw = turn(g.yaw, Math.atan2(tmpV.x, tmpV.z), dt * 6);
              g.crouch = Math.max(0, g.crouch - dt * 3);
              break;
            }
          }
          // in cover: crouch, then peek toward the sniper
          g.peek += dt;
          const up = g.peek % 5 > 3.2;
          g.crouch += ((up ? 0 : 1) - g.crouch) * damp(5, dt);
          g.yaw = turn(g.yaw, Math.atan2(this.sniper.x - g.pos.x, this.sniper.z - g.pos.z), dt * 3);
          break;
        }
      }
    }
    this.writeMatrices();
    this.syncModels(dt);
  }

  private writeMatrices() {
    for (const g of this.guards) {
      const i = g.id;
      const legH = 0.88 - 0.38 * g.crouch;
      const torsoY = legH + 0.3;
      const headY = torsoY + 0.44;
      tmpQ.setFromAxisAngle(yAxis, g.yaw);
      tmpM.compose(g.pos, tmpQ, tmpS.set(1, 1, 1));
      if (g.fall > 0) tmpM.multiply(tmpM2.makeRotationX(-g.fall));
      const set = (p: number, x: number, y: number, z: number, sy = 1, rx = 0) => {
        tmpM2.makeRotationX(rx).setPosition(x, y, z);
        tmpM2.scale(tmpS.set(1, sy, 1));
        this.parts[p].setMatrixAt(i, tmpM2.premultiply(tmpM));
      };
      set(0, 0, 0, 0, legH);
      set(1, 0, torsoY, 0.04 * g.crouch, 1, 0.25 * g.crouch);
      set(2, 0, headY, 0.06 * g.crouch);
      if (g.tag === "hostage") set(3, 0, -5, 0, 0.001);
      else set(3, 0.2, torsoY + 0.06, 0.28, 1, g.state === "alerted" ? -0.05 : 0.5);
    }
    this.parts.forEach((p) => (p.instanceMatrix.needsUpdate = true));
  }

  // ---------------------------------------------------- GLB characters
  private skinned: { root: THREE.Object3D; mixer: THREE.AnimationMixer; actions: Record<string, THREE.AnimationAction | undefined>; current: string }[] = [];
  private glbInst: THREE.InstancedMesh | null = null;
  private glbRoots: THREE.Object3D[] = [];

  /** replace the procedural bodies with guard.glb (keeps instanced rifles) */
  useModel(m: LoadedModel) {
    const bodyParts = this.parts.slice(0, 3);
    if (m.skinned && m.animations.length && this.guards.length <= 14) {
      const pick = (re: RegExp) => m.animations.find((c) => re.test(c.name)) ?? m.animations[0];
      for (const g of this.guards) {
        const root = cloneSkinned(m.scene);
        const mixer = new THREE.AnimationMixer(root);
        const actions = {
          idle: mixer.clipAction(pick(/idle|stand/i)),
          patrol: mixer.clipAction(pick(/walk|patrol/i)),
          alert: mixer.clipAction(pick(/alert|aim|run/i)),
        };
        actions.idle.play();
        this.group.add(root);
        this.glbRoots.push(root);
        this.skinned.push({ root, mixer, actions, current: "idle" });
        void g;
      }
    } else {
      const geos: THREE.BufferGeometry[] = [];
      let mat: THREE.Material | null = null;
      m.scene.updateMatrixWorld(true);
      m.scene.traverse((n) => {
        if (!(n instanceof THREE.Mesh)) return;
        mat ??= Array.isArray(n.material) ? n.material[0] : n.material;
        const g = (n.geometry.index ? n.geometry.toNonIndexed() : n.geometry.clone()).applyMatrix4(n.matrixWorld);
        for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "uv") g.deleteAttribute(k);
        geos.push(g);
      });
      const merged = geos.length ? mergeGeometries(geos, false) : null;
      geos.forEach((g) => g.dispose());
      if (!merged || !mat) return;
      this.glbInst = new THREE.InstancedMesh(merged, mat, this.parts[0].instanceMatrix.count);
      this.glbInst.castShadow = true;
      this.glbInst.frustumCulled = false;
      this.group.add(this.glbInst);
    }
    bodyParts.forEach((p) => (p.visible = false));
  }

  private syncModels(dt: number) {
    if (this.glbInst) {
      for (const g of this.guards) {
        tmpQ.setFromAxisAngle(yAxis, g.yaw);
        tmpM.compose(g.pos, tmpQ, tmpS.set(1, 1 - 0.3 * g.crouch, 1));
        if (g.fall > 0) tmpM.multiply(tmpM2.makeRotationX(-g.fall));
        this.glbInst.setMatrixAt(g.id, tmpM);
      }
      this.glbInst.count = this.guards.length;
      this.glbInst.instanceMatrix.needsUpdate = true;
    }
    this.skinned.forEach((sk, i) => {
      const g = this.guards[i];
      if (!g) return;
      sk.root.position.copy(g.pos);
      sk.root.rotation.set(-g.fall, g.yaw, 0, "YXZ");
      const want = !g.alive ? sk.current : g.state === "alerted" ? "alert" : g.state === "patrol" && g.wait <= 0 && g.waypoints.length ? "patrol" : "idle";
      if (want !== sk.current) {
        const from = sk.actions[sk.current];
        const to = sk.actions[want];
        if (from && to) {
          to.reset().play();
          from.crossFadeTo(to, 0.35, false);
        }
        sk.current = want;
      }
      if (g.alive) sk.mixer.update(dt);
    });
  }

  hitTest(a: THREE.Vector3, b: THREE.Vector3): GuardHit | null {
    let best: GuardHit | null = null;
    for (const g of this.guards) {
      if (!g.alive) continue;
      if (Math.abs(g.pos.x - (a.x + b.x) / 2) > 30 + Math.abs(a.x - b.x) && Math.abs(g.pos.z - (a.z + b.z) / 2) > 30 + Math.abs(a.z - b.z)) continue;
      const legH = 0.88 - 0.38 * g.crouch;
      const torsoY = legH + 0.3;
      const headC = tmpV.set(g.pos.x + Math.sin(g.yaw) * 0.06 * g.crouch, g.pos.y + torsoY + 0.44, g.pos.z + Math.cos(g.yaw) * 0.06 * g.crouch);
      const th = segmentSphere(a, b, headC, 0.17);
      if (th >= 0 && (!best || th < best.t)) best = { guard: g, t: th, headshot: true, point: a.clone().lerp(b, th) };
      // body capsule: feet → shoulders (swept segment test, no tunnelling)
      capA.set(g.pos.x, g.pos.y + 0.25, g.pos.z);
      capB.set(g.pos.x + Math.sin(g.yaw) * 0.05 * g.crouch, g.pos.y + torsoY + 0.2, g.pos.z + Math.cos(g.yaw) * 0.05 * g.crouch);
      const tb = segmentCapsule(a, b, capA, capB, 0.27);
      if (tb >= 0 && (!best || tb < best.t - 1e-4)) best = { guard: g, t: tb, headshot: false, point: a.clone().lerp(b, tb) };
    }
    return best;
  }

  dispose() {
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.glbInst?.geometry.dispose();
    this.skinned.forEach((s) => s.mixer.stopAllAction());
  }
}

const capA = new THREE.Vector3();
const capB = new THREE.Vector3();

const turn = (from: number, to: number, k: number) => {
  let d = to - from;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return from + clamp(d, -k, k);
};

// ------------------------------------------------------------- vehicles

export type VehicleKind = "truck" | "car" | "boat";
export type VehicleState = "waiting" | "moving" | "disabled" | "destroyed" | "arrived";

export interface VehicleMaterials {
  paint: THREE.Material;
  dark: THREE.Material;
  glass: THREE.Material;
  tire: THREE.Material;
  engine: THREE.Material;
  light: THREE.Material;
}

export function createVehicleMaterials(paint: string, paintHeat = 0.4): VehicleMaterials {
  return {
    paint: withHeat(new THREE.MeshPhysicalMaterial({ color: paint, roughness: 0.45, metalness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.2 }), paintHeat),
    dark: withHeat(new THREE.MeshStandardMaterial({ color: "#1c1d1f", roughness: 0.7, metalness: 0.3 }), 0.35),
    glass: withHeat(new THREE.MeshPhysicalMaterial({ color: "#0b1116", roughness: 0.05, metalness: 0.2, clearcoat: 1 }), 0.25),
    tire: withHeat(new THREE.MeshStandardMaterial({ color: "#101010", roughness: 0.9 }), 0.55),
    engine: withHeat(new THREE.MeshStandardMaterial({ color: "#3a3a3a", roughness: 0.5, metalness: 0.7 }), 0.95),
    light: withHeat(new THREE.MeshStandardMaterial({ color: "#fff5d6", emissive: "#fff1c4", emissiveIntensity: 3 }), 0.7),
  };
}

export interface VehicleHit {
  part: "engine" | "tire" | "body";
  t: number;
  point: THREE.Vector3;
}

export interface VehicleOpts {
  kind: VehicleKind;
  path: THREE.Vector3[];
  speed: number;
  delay?: number;
  tag?: string;
  engineShots: number;
}

export class Vehicle {
  readonly group = new THREE.Group();
  readonly kind: VehicleKind;
  state: VehicleState;
  tag: string;
  yaw = 0;
  speed = 0;
  maxSpeed: number;
  engineHits = 0;
  engineShots: number;
  hp = 3;
  delay: number;
  smoke = 0;
  private path: THREE.Vector3[];
  private cum: number[] = [];
  s = 0;
  readonly length: number;
  private boxes: { part: "engine" | "body"; c: THREE.Vector3; h: THREE.Vector3 }[] = [];
  private tires: THREE.Vector3[] = [];
  private meshes: THREE.Mesh[] = [];

  constructor(o: VehicleOpts, mats: VehicleMaterials) {
    this.kind = o.kind;
    this.path = o.path;
    this.maxSpeed = o.speed;
    this.delay = o.delay ?? 0;
    this.tag = o.tag ?? o.kind;
    this.engineShots = o.engineShots;
    this.state = this.delay > 0 ? "waiting" : "moving";
    let acc = 0;
    this.cum.push(0);
    for (let i = 1; i < this.path.length; i++) {
      acc += this.path[i].distanceTo(this.path[i - 1]);
      this.cum.push(acc);
    }
    this.length = acc;
    const mb = new MergeBuilder();
    if (o.kind === "truck") {
      mb.box("paint", 2.5, 2.2, 2.3, 0, 1.55, 2.6, 0, false, 2);
      mb.box("glass", 2.3, 0.8, 0.1, 0, 2.15, 3.76, 0, false, 2);
      mb.box("paint", 2.6, 2.8, 5.4, 0, 1.95, -1.4, 0, false, 2);
      mb.box("dark", 2.62, 0.25, 5.42, 0, 0.6, -1.4, 0, false, 2);
      mb.box("engine", 2.2, 0.9, 1.1, 0, 1.0, 3.6, 0, false, 2);
      mb.box("dark", 2.6, 0.3, 0.25, 0, 0.6, 3.95, 0, false, 2);
      mb.box("light", 0.35, 0.22, 0.05, 0.85, 1.25, 4.0, 0, false, 2);
      mb.box("light", 0.35, 0.22, 0.05, -0.85, 1.25, 4.0, 0, false, 2);
      for (const z of [2.6, -1.5, -2.9])
        for (const x of [-1.2, 1.2]) {
          mb.cylinder("tire", 0.55, 0.55, 0.45, x, 0.55, z, 14, false, 0, Math.PI / 2);
          this.tires.push(new THREE.Vector3(x, 0.55, z));
        }
      this.boxes.push({ part: "engine", c: new THREE.Vector3(0, 1.1, 3.4), h: new THREE.Vector3(1.05, 0.65, 0.65) });
      this.boxes.push({ part: "body", c: new THREE.Vector3(0, 1.8, 0), h: new THREE.Vector3(1.3, 1.25, 4.1) });
      this.length = acc;
    } else if (o.kind === "car") {
      mb.box("paint", 2.0, 0.85, 4.9, 0, 0.75, 0, 0, false, 2);
      mb.box("glass", 1.8, 0.6, 2.6, 0, 1.45, -0.3, 0, false, 2);
      mb.box("paint", 1.84, 0.08, 2.4, 0, 1.78, -0.35, 0, false, 2);
      mb.box("light", 0.4, 0.15, 0.05, 0.7, 0.85, 2.46, 0, false, 2);
      mb.box("light", 0.4, 0.15, 0.05, -0.7, 0.85, 2.46, 0, false, 2);
      for (const z of [1.55, -1.55])
        for (const x of [-0.95, 0.95]) mb.cylinder("tire", 0.38, 0.38, 0.3, x, 0.38, z, 14, false, 0, Math.PI / 2);
      this.boxes.push({ part: "body", c: new THREE.Vector3(0, 1.0, 0), h: new THREE.Vector3(1.0, 0.9, 2.45) });
    } else {
      // speedboat
      mb.box("paint", 2.2, 0.9, 6.2, 0, 0.45, 0, 0, false, 2);
      const bow = new THREE.ConeGeometry(1.1, 1.8, 4, 1).rotateX(Math.PI / 2).rotateZ(Math.PI / 4).scale(1, 0.45, 1).translate(0, 0.55, 3.9);
      mb.add("paint", bow);
      mb.box("dark", 1.4, 0.8, 1.0, 0, 1.2, 0.6, 0, false, 2);
      mb.box("glass", 1.3, 0.5, 0.08, 0, 1.75, 1.1, 0, false, 2);
      mb.box("engine", 0.55, 1.1, 0.55, 0, 0.8, -3.35, 0, false, 2);
      mb.box("dark", 0.2, 0.9, 0.2, 0, 0.1, -3.4, 0, false, 2);
      mb.box("light", 0.18, 0.18, 0.06, 0, 1.9, 1.15, 0, false, 2);
      this.boxes.push({ part: "engine", c: new THREE.Vector3(0, 0.85, -3.35), h: new THREE.Vector3(0.34, 0.6, 0.34) });
      this.boxes.push({ part: "body", c: new THREE.Vector3(0, 0.6, 0.2), h: new THREE.Vector3(1.1, 0.7, 3.4) });
    }
    this.meshes = mb.build(mats as unknown as Record<string, THREE.Material>, { cast: true, receive: false });
    this.meshes.forEach((m) => this.group.add(m));
    this.place();
  }

  /** world position for path distance s */
  private sample(s: number, out: THREE.Vector3): number {
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < s) i++;
    const a = this.path[i - 1];
    const b = this.path[i];
    const seg = this.cum[i] - this.cum[i - 1] || 1;
    const f = clamp((s - this.cum[i - 1]) / seg, 0, 1);
    out.copy(a).lerp(b, f);
    return Math.atan2(b.x - a.x, b.z - a.z);
  }

  private place() {
    const yaw = this.sample(this.s, this.group.position);
    this.yaw += ((yaw - this.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    this.group.rotation.y = this.yaw;
    this.group.updateMatrixWorld();
  }

  get progress() {
    return this.s / this.length;
  }

  update(dt: number, time: number) {
    if (this.state === "waiting") {
      this.delay -= dt;
      if (this.delay <= 0) this.state = "moving";
    }
    const target = this.state === "moving" ? this.maxSpeed : 0;
    const acc = this.state === "moving" ? 2.5 : 3.5;
    this.speed += clamp(target - this.speed, -acc * dt, acc * dt);
    if (this.speed > 0.01) {
      this.s = Math.min(this.length, this.s + this.speed * dt);
      if (this.s >= this.length && this.state === "moving") this.state = "arrived";
    }
    this.place();
    if (this.kind === "boat") {
      this.group.position.y += Math.sin(time * 2.1) * 0.08;
      this.group.rotation.x = -0.06 * (this.speed / Math.max(1, this.maxSpeed)) + Math.sin(time * 1.7) * 0.02;
    }
    if (this.state === "disabled" || this.state === "destroyed") this.smoke += dt;
  }

  disable() {
    if (this.state === "moving" || this.state === "waiting") this.state = "disabled";
  }

  destroy() {
    this.state = "destroyed";
    this.meshes.forEach((m) => {
      const mat = m.material as THREE.MeshStandardMaterial;
      if (m.name.endsWith("paint")) m.material = blackened(mat);
    });
  }

  worldPoint(local: THREE.Vector3, out = new THREE.Vector3()) {
    return out.copy(local).applyMatrix4(this.group.matrixWorld);
  }

  enginePoint(out = new THREE.Vector3()) {
    return this.worldPoint(this.boxes[0].c, out);
  }

  hitTest(a: THREE.Vector3, b: THREE.Vector3): VehicleHit | null {
    const p = this.group.position;
    const mid = tmpV.copy(a).add(b).multiplyScalar(0.5);
    if (mid.distanceTo(p) > a.distanceTo(b) / 2 + 8) return null;
    let best: VehicleHit | null = null;
    const inv = new THREE.Matrix4().copy(this.group.matrixWorld).invert();
    const la = a.clone().applyMatrix4(inv);
    const lb = b.clone().applyMatrix4(inv);
    for (const t of this.tires) {
      const tt = segmentSphere(la, lb, t, 0.6);
      if (tt >= 0 && (!best || tt < best.t)) best = { part: "tire", t: tt, point: a.clone().lerp(b, tt) };
    }
    for (const box of this.boxes) {
      const tt = segmentOBB(la, lb, { c: box.c, h: box.h, yaw: 0 });
      if (tt >= 0 && (!best || tt < best.t - 1e-4)) best = { part: box.part, t: tt, point: a.clone().lerp(b, tt) };
    }
    return best;
  }

  dispose() {
    this.meshes.forEach((m) => m.geometry.dispose());
  }
}

const charred = new Map<THREE.Material, THREE.Material>();
function blackened(m: THREE.MeshStandardMaterial): THREE.Material {
  let c = charred.get(m);
  if (!c) {
    c = withHeat(new THREE.MeshStandardMaterial({ color: "#141210", roughness: 1 }), 0.9);
    charred.set(m, c);
  }
  return c;
}

// ------------------------------------------------------------- props

export class Barrels {
  readonly mesh: THREE.InstancedMesh;
  readonly items: { pos: THREE.Vector3; alive: boolean; fuse: number }[] = [];
  private geo = new THREE.CylinderGeometry(0.3, 0.3, 0.92, 12);
  private mat = withHeat(new THREE.MeshStandardMaterial({ color: "#b3241b", roughness: 0.5, metalness: 0.4 }), 0.55);

  constructor(positions: THREE.Vector3[]) {
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, Math.max(1, positions.length));
    positions.forEach((p, i) => {
      this.items.push({ pos: p.clone(), alive: true, fuse: -1 });
      tmpM.makeTranslation(p.x, p.y + 0.46, p.z);
      this.mesh.setMatrixAt(i, tmpM);
    });
    this.mesh.count = positions.length;
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    // photoscanned CC0 steel drum, painted fuel-red
    upgradeInstanced(this.mesh, "barrel_03", { tint: "#e0473a", heat: (m) => withHeat(m, 0.55) });
  }

  hitTest(a: THREE.Vector3, b: THREE.Vector3): { index: number; t: number } | null {
    let best: { index: number; t: number } | null = null;
    this.items.forEach((it, i) => {
      if (!it.alive) return;
      const t = segmentOBB(a, b, { c: tmpV.set(it.pos.x, it.pos.y + 0.46, it.pos.z), h: new THREE.Vector3(0.3, 0.46, 0.3), yaw: 0 });
      if (t >= 0 && (!best || t < best.t)) best = { index: i, t };
    });
    return best;
  }

  remove(i: number) {
    this.items[i].alive = false;
    tmpM.makeScale(0, 0, 0);
    this.mesh.setMatrixAt(i, tmpM);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}

export class Transformer {
  readonly group = new THREE.Group();
  alive = true;
  readonly box: OBox;
  private meshes: THREE.Mesh[];
  readonly glowMat: THREE.MeshStandardMaterial;

  constructor(pos: THREE.Vector3, yaw: number) {
    const mb = new MergeBuilder();
    mb.box("body", 3.2, 2.6, 2.0, 0, 1.3, 0, 0, false, 2);
    mb.box("body", 3.6, 0.3, 2.4, 0, 0.15, 0, 0, false, 2);
    for (const x of [-1.0, 0, 1.0]) {
      mb.cylinder("ins", 0.14, 0.2, 1.1, x, 3.15, 0, 8, false);
      mb.cylinder("glow", 0.1, 0.1, 0.25, x, 3.8, 0, 8, false);
    }
    for (const z of [-1.05, 1.05]) for (let k = 0; k < 6; k++) mb.box("fins", 0.08, 2.0, 0.25, -1.3 + k * 0.52, 1.3, z, 0, false, 1);
    this.glowMat = withHeat(new THREE.MeshStandardMaterial({ color: "#9fe8ff", emissive: "#59d4ff", emissiveIntensity: 4 }), 1);
    const mats = {
      body: withHeat(new THREE.MeshStandardMaterial({ color: "#5a6a5c", roughness: 0.6, metalness: 0.6 }), 0.85),
      ins: withHeat(new THREE.MeshStandardMaterial({ color: "#c9c2b0", roughness: 0.3 }), 0.6),
      glow: this.glowMat,
      fins: withHeat(new THREE.MeshStandardMaterial({ color: "#3c463e", roughness: 0.6, metalness: 0.7 }), 0.95),
    };
    this.meshes = mb.build(mats);
    this.meshes.forEach((m) => this.group.add(m));
    this.group.position.copy(pos);
    this.group.rotation.y = yaw;
    this.box = { c: pos.clone().add(new THREE.Vector3(0, 1.9, 0)), h: new THREE.Vector3(1.8, 1.9, 1.25), yaw };
  }

  hitTest(a: THREE.Vector3, b: THREE.Vector3): number {
    return this.alive ? segmentOBB(a, b, this.box) : -1;
  }

  blowUp() {
    this.alive = false;
    this.glowMat.emissiveIntensity = 0;
    this.glowMat.color.set("#222");
  }

  dispose() {
    this.meshes.forEach((m) => {
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    });
  }
}

/** floodlight towers: emissive heads + additive beams + 2 real spot lights */
export class Floodlights {
  readonly group = new THREE.Group();
  on = true;
  private headMat = withHeat(new THREE.MeshStandardMaterial({ color: "#fffbe8", emissive: "#fff3cf", emissiveIntensity: 6 }), 0.9);
  private beamMat = new THREE.MeshBasicMaterial({ color: "#fff1cc", transparent: true, opacity: 0.035, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  private lights: THREE.SpotLight[] = [];
  readonly beams: { from: THREE.Vector3; to: THREE.Vector3 }[] = [];
  private meshes: THREE.Mesh[];

  constructor(towers: { pos: THREE.Vector3; aim: THREE.Vector3 }[], mb: MergeBuilder) {
    const heads = new MergeBuilder();

    towers.forEach((t, i) => {
      mb.box("steel", 0.5, 14, 0.5, t.pos.x, t.pos.y + 7, t.pos.z, 0, true, 2);
      const dir = t.aim.clone().sub(t.pos).normalize();
      const yaw = Math.atan2(dir.x, dir.z);
      heads.box("h", 2.2, 1.0, 0.4, t.pos.x, t.pos.y + 14.2, t.pos.z, yaw, false, 1);
      const len = t.aim.distanceTo(t.pos.clone().setY(t.pos.y + 14));
      // volumetric beams are drawn by the batched LightShafts (atmosphere.ts)
      this.beams.push({ from: t.pos.clone().setY(t.pos.y + 14.2), to: t.aim.clone() });
      if (i < 2) {
        const s = new THREE.SpotLight("#fff3d6", 2600, len * 2.2, 0.5, 0.5, 1.6);
        s.position.set(t.pos.x, t.pos.y + 14, t.pos.z);
        s.target.position.copy(t.aim);
        this.group.add(s, s.target);
        this.lights.push(s);
      }
    });
    this.meshes = heads.build({ h: this.headMat }, { cast: false });
    this.meshes.forEach((m) => this.group.add(m));
  }

  setOn(on: boolean) {
    this.on = on;
    this.headMat.emissiveIntensity = on ? 6 : 0;
    this.headMat.color.set(on ? "#fffbe8" : "#2a2a2a");
    this.beamMat.visible = on;
    this.lights.forEach((l) => (l.intensity = on ? 2600 : 0));
  }

  dispose() {
    this.meshes.forEach((m) => m.geometry.dispose());
    this.headMat.dispose();
    this.beamMat.dispose();
    this.lights.forEach((l) => l.dispose());
  }
}
