// External ballistics: muzzle velocity, quadratic air drag relative to the
// moving air mass (which is what makes crosswind drift appear), gravity drop
// (≈ ½·g·t²), substepped segment hit-tests, plus scope hold-over solving.

import * as THREE from "three";
import type { HitInfo } from "./types";

export const GRAVITY = 9.81;
/** gameplay multiplier: makes crosswind drift readable on a phone scope */
export const WIND_GAIN = 2.2;
export const ZERO_RANGE = 100;

export interface BallisticProfile {
  muzzle: number;
  /** quadratic drag coefficient (1/m) */
  drag: number;
}

export type SegmentTest = (a: THREE.Vector3, b: THREE.Vector3) => HitInfo | null;

const tmpA = new THREE.Vector3();
const tmpRel = new THREE.Vector3();

/** one live projectile, advanced in (time-scaled) simulation seconds */
export class Projectile {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  readonly origin = new THREE.Vector3();
  time = 0;
  travelled = 0;
  done = false;
  hit: HitInfo | null = null;
  readonly trail: THREE.Vector3[] = [];

  constructor(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    readonly profile: BallisticProfile,
    readonly wind: THREE.Vector3,
    readonly maxRange = 1600,
  ) {
    this.pos.copy(origin);
    this.origin.copy(origin);
    this.vel.copy(dir).normalize().multiplyScalar(profile.muzzle);
    this.trail.push(origin.clone());
  }

  /** integrate `dt` seconds; returns true when the bullet stopped */
  advance(dt: number, test: SegmentTest): boolean {
    if (this.done) return true;
    const sub = 1 / 600;
    let remaining = dt;
    while (remaining > 1e-6 && !this.done) {
      const h = Math.min(sub, remaining);
      remaining -= h;
      tmpA.copy(this.pos);
      step(this.pos, this.vel, this.profile, this.wind, h);
      this.time += h;
      this.travelled += tmpA.distanceTo(this.pos);
      const hit = test(tmpA, this.pos);
      if (hit) {
        hit.distance = this.origin.distanceTo(new THREE.Vector3(hit.point.x, hit.point.y, hit.point.z));
        this.hit = hit;
        this.pos.set(hit.point.x, hit.point.y, hit.point.z);
        this.done = true;
      } else if (this.travelled > this.maxRange || this.pos.y < -50) {
        this.done = true;
      }
    }
    if (this.trail.length > 400) this.trail.shift();
    this.trail.push(this.pos.clone());
    return this.done;
  }
}

function step(p: THREE.Vector3, v: THREE.Vector3, prof: BallisticProfile, wind: THREE.Vector3, h: number) {
  // drag acts on the velocity relative to the moving air → lateral drift
  tmpRel.copy(v).addScaledVector(wind, -WIND_GAIN);
  const s = tmpRel.length();
  v.addScaledVector(tmpRel, -prof.drag * s * h);
  v.y -= GRAVITY * h;
  p.addScaledVector(v, h);
}

/** angle (rad) the bore sits above the line of sight so it hits at ZERO_RANGE */
export function zeroAngle(prof: BallisticProfile): number {
  const p = new THREE.Vector3();
  const v = new THREE.Vector3(0, 0, -prof.muzzle);
  const still = new THREE.Vector3();
  while (-p.z < ZERO_RANGE) step(p, v, prof, still, 1 / 1000);
  return Math.atan2(-p.y, ZERO_RANGE);
}

export interface Holdover {
  /** + = aim higher (mils) */
  elevationMil: number;
  /** + = aim right (mils) */
  windageMil: number;
  tof: number;
  impactVelocity: number;
}

/**
 * Where to hold at `range` metres when aiming along `forward` (zeroed at 100 m):
 * simulates the shot in the shooter's frame and measures the angular miss.
 */
export function solveHoldover(range: number, prof: BallisticProfile, wind: THREE.Vector3, forward: THREE.Vector3): Holdover {
  const f = forward.clone().normalize();
  const right = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, f).normalize();
  const za = zeroAngle(prof);
  const dir = f.clone().multiplyScalar(Math.cos(za)).addScaledVector(up, Math.sin(za)).normalize();
  const p = new THREE.Vector3();
  const v = dir.multiplyScalar(prof.muzzle);
  let t = 0;
  const r = Math.max(10, Math.min(range, 1500));
  while (p.dot(f) < r && t < 6) {
    step(p, v, prof, wind, 1 / 800);
    t += 1 / 800;
  }
  const along = p.dot(f) || 1;
  return {
    elevationMil: (-p.dot(up) / along) * 1000,
    windageMil: (-p.dot(right) / along) * 1000,
    tof: t,
    impactVelocity: v.length(),
  };
}

/** muzzle direction for a given sight line (bore tilted up by the zero angle) */
export function boreDirection(sight: THREE.Vector3, prof: BallisticProfile, out = new THREE.Vector3()): THREE.Vector3 {
  const f = sight.clone().normalize();
  const right = new THREE.Vector3().crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
  const up = new THREE.Vector3().crossVectors(right, f).normalize();
  const za = zeroAngle(prof);
  return out.copy(f).multiplyScalar(Math.cos(za)).addScaledVector(up, Math.sin(za)).normalize();
}
