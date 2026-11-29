// Bullet tracers for the firefight (player, enemies, teammate): one
// additive LineSegments, every streak flies at bullet speed and fades.
// 1 draw call for all tracers.

import * as THREE from "three";

interface Streak {
  a: THREE.Vector3;
  b: THREE.Vector3;
  t: number;
  len: number;
  speed: number;
  color: THREE.Color;
  alive: boolean;
}

export class Tracers {
  readonly lines: THREE.LineSegments;
  private pos: Float32Array;
  private col: Float32Array;
  private items: Streak[] = [];
  private cursor = 0;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();

  constructor(max = 48) {
    this.pos = new Float32Array(max * 6);
    this.col = new Float32Array(max * 6);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("color", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.lines = new THREE.LineSegments(geo, mat);
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 9;
    this.lines.visible = false;
    for (let i = 0; i < max; i++) this.items.push({ a: new THREE.Vector3(), b: new THREE.Vector3(), t: 0, len: 0, speed: 0, color: new THREE.Color(), alive: false });
  }

  fire(from: THREE.Vector3, to: THREE.Vector3, color = "#ffcf7a", speed = 700) {
    const s = this.items[this.cursor];
    this.cursor = (this.cursor + 1) % this.items.length;
    s.a.copy(from);
    s.b.copy(to);
    s.len = from.distanceTo(to);
    s.t = 0;
    s.speed = speed;
    s.color.set(color).multiplyScalar(3);
    s.alive = true;
  }

  update(dt: number) {
    let any = false;
    this.items.forEach((s, i) => {
      const o = i * 6;
      if (!s.alive) {
        this.col.fill(0, o, o + 6);
        return;
      }
      s.t += dt;
      const head = Math.min(s.len, s.t * s.speed);
      const tail = Math.max(0, head - Math.min(9, s.len * 0.35));
      const fade = head >= s.len ? Math.max(0, 1 - (s.t - s.len / s.speed) / 0.05) : 1;
      if (fade <= 0) {
        s.alive = false;
        this.col.fill(0, o, o + 6);
        return;
      }
      any = true;
      const dir = this.tmp2.subVectors(s.b, s.a).normalize();
      this.tmp.copy(s.a).addScaledVector(dir, tail).toArray(this.pos, o);
      this.tmp.copy(s.a).addScaledVector(dir, head).toArray(this.pos, o + 3);
      this.col[o] = s.color.r * 0.15 * fade;
      this.col[o + 1] = s.color.g * 0.15 * fade;
      this.col[o + 2] = s.color.b * 0.15 * fade;
      this.col[o + 3] = s.color.r * fade;
      this.col[o + 4] = s.color.g * fade;
      this.col[o + 5] = s.color.b * fade;
    });
    this.lines.visible = any;
    if (any) {
      this.lines.geometry.attributes.position.needsUpdate = true;
      this.lines.geometry.attributes.color.needsUpdate = true;
    }
  }

  dispose() {
    this.lines.geometry.dispose();
    (this.lines.material as THREE.Material).dispose();
  }
}
