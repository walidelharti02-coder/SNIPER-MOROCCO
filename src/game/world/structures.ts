// Static world: geometry merged per material (few draw calls) and an
// analytic collider set (oriented boxes + heightfield + water plane) used by
// ballistics and the laser rangefinder — no triangle raycasts at runtime.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface OBox {
  c: THREE.Vector3;
  h: THREE.Vector3;
  yaw: number;
  tag?: string;
}

export interface StaticHit {
  t: number;
  point: THREE.Vector3;
  kind: "static" | "terrain" | "water";
  tag?: string;
}

const la = new THREE.Vector3();
const lb = new THREE.Vector3();

/** segment a→b vs oriented box; returns param t in [0,1] or -1 */
export function segmentOBB(a: THREE.Vector3, b: THREE.Vector3, box: OBox): number {
  const cs = Math.cos(-box.yaw);
  const sn = Math.sin(-box.yaw);
  const toLocal = (p: THREE.Vector3, out: THREE.Vector3) => {
    const x = p.x - box.c.x;
    const z = p.z - box.c.z;
    return out.set(x * cs - z * sn, p.y - box.c.y, x * sn + z * cs);
  };
  toLocal(a, la);
  toLocal(b, lb);
  let t0 = 0;
  let t1 = 1;
  const d = [lb.x - la.x, lb.y - la.y, lb.z - la.z];
  const o = [la.x, la.y, la.z];
  const h = [box.h.x, box.h.y, box.h.z];
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) {
      if (o[i] < -h[i] || o[i] > h[i]) return -1;
    } else {
      let ta = (-h[i] - o[i]) / d[i];
      let tb = (h[i] - o[i]) / d[i];
      if (ta > tb) [ta, tb] = [tb, ta];
      t0 = Math.max(t0, ta);
      t1 = Math.min(t1, tb);
      if (t0 > t1) return -1;
    }
  }
  return t0;
}

export class StaticWorld {
  boxes: OBox[] = [];
  height: ((x: number, z: number) => number) | null = null;
  water: number | null = null;

  addBox(c: THREE.Vector3, h: THREE.Vector3, yaw = 0, tag?: string) {
    this.boxes.push({ c: c.clone(), h: h.clone(), yaw, tag });
  }

  segment(a: THREE.Vector3, b: THREE.Vector3): StaticHit | null {
    let best: StaticHit | null = null;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    const minZ = Math.min(a.z, b.z);
    const maxZ = Math.max(a.z, b.z);
    for (const box of this.boxes) {
      const r = Math.max(box.h.x, box.h.z) * 1.42;
      if (box.c.x + r < minX || box.c.x - r > maxX || box.c.z + r < minZ || box.c.z - r > maxZ) continue;
      const t = segmentOBB(a, b, box);
      if (t >= 0 && (!best || t < best.t)) best = { t, point: a.clone().lerp(b, t), kind: "static", tag: box.tag };
    }
    if (this.height) {
      const ha = this.height(a.x, a.z);
      const hb = this.height(b.x, b.z);
      if (b.y < hb) {
        // bisect the crossing
        let lo = 0;
        let hi = 1;
        if (a.y < ha) hi = 0;
        for (let i = 0; i < 12; i++) {
          const m = (lo + hi) / 2;
          const p = la.copy(a).lerp(b, m);
          if (p.y < this.height(p.x, p.z)) hi = m;
          else lo = m;
        }
        const t = hi;
        if (!best || t < best.t) {
          const p = a.clone().lerp(b, t);
          p.y = this.height(p.x, p.z);
          best = { t, point: p, kind: "terrain" };
        }
      }
    }
    if (this.water !== null && a.y >= this.water && b.y < this.water) {
      const t = (a.y - this.water) / (a.y - b.y);
      if (!best || t < best.t) best = { t, point: a.clone().lerp(b, t), kind: "water" };
    }
    return best;
  }

  /** laser rangefinder: march the ray in chunks */
  range(origin: THREE.Vector3, dir: THREE.Vector3, max = 2000, extra?: (a: THREE.Vector3, b: THREE.Vector3) => number | null): number | null {
    const a = origin.clone();
    const b = new THREE.Vector3();
    const step = 8;
    for (let d = 0; d < max; d += step) {
      b.copy(origin).addScaledVector(dir, d + step);
      const hit = this.segment(a, b);
      const ex = extra ? extra(a, b) : null;
      let t = hit ? hit.t : 2;
      if (ex !== null && ex < t) t = ex;
      if (t <= 1) return d + step * t;
      a.copy(b);
    }
    return null;
  }
}

/** accumulates transformed geometries per material key, then merges */
export class MergeBuilder {
  private parts = new Map<string, THREE.BufferGeometry[]>();
  constructor(readonly world: StaticWorld | null = null) {}

  add(key: string, geo: THREE.BufferGeometry) {
    const g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    if (!g.attributes.uv) g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    const list = this.parts.get(key);
    if (list) list.push(g);
    else this.parts.set(key, [g]);
  }

  /** box with metric UVs (uvScale metres per texture repeat) */
  box(key: string, w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0, collide = true, uvScale = 4, tag?: string) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const dims: [number, number][] = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
    for (let f = 0; f < 6; f++)
      for (let k = 0; k < 4; k++) {
        const i = f * 4 + k;
        uv.setXY(i, (uv.getX(i) * dims[f][0]) / uvScale, (uv.getY(i) * dims[f][1]) / uvScale);
      }
    g.rotateY(yaw);
    g.translate(x, y, z);
    this.add(key, g);
    if (collide && this.world) this.world.addBox(new THREE.Vector3(x, y, z), new THREE.Vector3(w / 2, h / 2, d / 2), yaw, tag);
  }

  cylinder(key: string, rt: number, rb: number, h: number, x: number, y: number, z: number, seg = 10, collide = true, rx = 0, rz = 0) {
    const g = new THREE.CylinderGeometry(rt, rb, h, seg);
    g.rotateX(rx);
    g.rotateZ(rz);
    g.translate(x, y, z);
    this.add(key, g);
    if (collide && this.world && rx === 0 && rz === 0) {
      const r = Math.max(rt, rb);
      this.world.addBox(new THREE.Vector3(x, y, z), new THREE.Vector3(r * 0.85, h / 2, r * 0.85));
    }
  }

  /** merge every part into one geometry with vertex colour + packed PBR (vehicles) */
  buildUber(looks: Record<string, { color: THREE.Color; rough: number; metal: number; emissive: number; heat: number }>): THREE.BufferGeometry | null {
    const all: THREE.BufferGeometry[] = [];
    this.parts.forEach((list, key) => {
      const l = looks[key];
      if (!l) return;
      for (const g of list) {
        const n = g.attributes.position.count;
        const col = new Float32Array(n * 3);
        const pbr = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) {
          col[i * 3] = l.color.r;
          col[i * 3 + 1] = l.color.g;
          col[i * 3 + 2] = l.color.b;
          pbr[i * 4] = l.rough;
          pbr[i * 4 + 1] = l.metal;
          pbr[i * 4 + 2] = l.emissive;
          pbr[i * 4 + 3] = l.heat;
        }
        g.setAttribute("color", new THREE.BufferAttribute(col, 3));
        g.setAttribute("aPBR", new THREE.BufferAttribute(pbr, 4));
        if (!g.attributes.normal) g.computeVertexNormals();
        all.push(g);
      }
    });
    const merged = all.length ? mergeGeometries(all, false) : null;
    all.forEach((g) => g.dispose());
    this.parts.clear();
    merged?.computeBoundingSphere();
    return merged;
  }

  build(materials: Record<string, THREE.Material>, opts: { cast?: boolean; receive?: boolean } = {}): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    this.parts.forEach((list, key) => {
      const mat = materials[key];
      if (!mat || list.length === 0) return;
      const merged = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!merged) return;
      merged.computeBoundingSphere();
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = opts.cast ?? true;
      m.receiveShadow = opts.receive ?? true;
      m.name = `static:${key}`;
      out.push(m);
    });
    this.parts.clear();
    return out;
  }
}
