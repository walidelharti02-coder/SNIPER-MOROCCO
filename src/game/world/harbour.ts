// Harbour kit: lattice steel (bars between two points, box trusses),
// ship-to-shore gantry cranes, floodlight towers, and wet-ground light
// streaks (the long reflections of lamps on rain-soaked asphalt — all
// streaks in one instanced draw, re-aimed at the camera in the shader).

import * as THREE from "three";
import type { MergeBuilder } from "./structures";

const up = new THREE.Vector3(0, 1, 0);

/** square-section bar from a to b */
export function bar(mb: MergeBuilder, key: string, a: THREE.Vector3, b: THREE.Vector3, t: number) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  if (len < 1e-3) return;
  const g = new THREE.BoxGeometry(t, len, t);
  const q = new THREE.Quaternion().setFromUnitVectors(up, d.normalize());
  g.applyQuaternion(q);
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  mb.add(key, g);
}

/** 4-chord lattice between two centre points (column or girder) */
export function truss(mb: MergeBuilder, key: string, a: THREE.Vector3, b: THREE.Vector3, w0: number, w1: number, bays: number, chord: number, lace: number, sideAxis = new THREE.Vector3(1, 0, 0)) {
  const dir = new THREE.Vector3().subVectors(b, a).normalize();
  const s1 = sideAxis.clone().sub(dir.clone().multiplyScalar(sideAxis.dot(dir))).normalize();
  const s2 = new THREE.Vector3().crossVectors(dir, s1).normalize();
  const corner = (t: number, i: number) => {
    const w = (w0 + (w1 - w0) * t) / 2;
    const sx = i === 0 || i === 3 ? -1 : 1;
    const sy = i < 2 ? -1 : 1;
    return a.clone().lerp(b, t).addScaledVector(s1, sx * w).addScaledVector(s2, sy * w);
  };
  for (let i = 0; i < 4; i++) bar(mb, key, corner(0, i), corner(1, i), chord);
  for (let k = 0; k <= bays; k++) {
    const t = k / bays;
    for (let i = 0; i < 4; i++) bar(mb, key, corner(t, i), corner(t, (i + 1) % 4), lace);
    if (k < bays) {
      const t2 = (k + 1) / bays;
      for (let i = 0; i < 4; i++) bar(mb, key, corner(t, i), corner(t2, (i + 1) % 4), lace);
    }
  }
}

/** ship-to-shore container crane straddling the quay; boom out over the water (−z) */
export function stsCrane(mb: MergeBuilder, x: number, zLand: number, zWater: number, o: { paint: string; steel: string; lamp: string; house: string }) {
  const legs = [-9, 9];
  const H = 42;
  for (const dx of legs)
    for (const z of [zLand, zWater]) {
      truss(mb, o.paint, new THREE.Vector3(x + dx, 0.6, z), new THREE.Vector3(x + dx, H, z), 1.8, 1.4, 9, 0.28, 0.1, new THREE.Vector3(0, 0, 1));
      mb.box(o.steel, 2.6, 1.2, 3.4, x + dx, 0.6, z, 0, true, 2); // bogie
    }
  // portal beams + sill beams + X bracing in the portal
  for (const z of [zLand, zWater]) truss(mb, o.paint, new THREE.Vector3(x - 9, H, z), new THREE.Vector3(x + 9, H, z), 1.6, 1.6, 6, 0.3, 0.1, new THREE.Vector3(0, 1, 0));
  for (const dx of legs) {
    truss(mb, o.paint, new THREE.Vector3(x + dx, 14, zLand), new THREE.Vector3(x + dx, 14, zWater), 1.2, 1.2, 8, 0.24, 0.09, new THREE.Vector3(0, 1, 0));
    bar(mb, o.paint, new THREE.Vector3(x + dx, 14, zLand), new THREE.Vector3(x + dx, H, zWater), 0.35);
    bar(mb, o.paint, new THREE.Vector3(x + dx, 14, zWater), new THREE.Vector3(x + dx, H, zLand), 0.35);
  }
  // boom (back-reach over land → out-reach over water)
  const by = H + 4;
  const z0 = zLand + 26;
  const z1 = zWater - 62;
  for (const dx of [-4.5, 4.5]) truss(mb, o.paint, new THREE.Vector3(x + dx, by, z0), new THREE.Vector3(x + dx, by, z1), 2.4, 2.0, 22, 0.3, 0.1, new THREE.Vector3(0, 1, 0));
  for (let k = 0; k <= 11; k++) {
    const z = z0 + ((z1 - z0) * k) / 11;
    bar(mb, o.paint, new THREE.Vector3(x - 4.5, by + 1.1, z), new THREE.Vector3(x + 4.5, by + 1.1, z), 0.22);
  }
  // A-frame apex + forestays
  const apexY = H + 26;
  const az = (zLand + zWater) / 2;
  for (const dx of [-4.5, 4.5]) {
    bar(mb, o.paint, new THREE.Vector3(x + dx, H, zLand), new THREE.Vector3(x + dx * 0.6, apexY, az), 0.9);
    bar(mb, o.paint, new THREE.Vector3(x + dx, H, zWater), new THREE.Vector3(x + dx * 0.6, apexY, az), 0.9);
    bar(mb, o.steel, new THREE.Vector3(x + dx * 0.6, apexY, az), new THREE.Vector3(x + dx, by + 1, z1 + 4), 0.12);
    bar(mb, o.steel, new THREE.Vector3(x + dx * 0.6, apexY, az), new THREE.Vector3(x + dx, by + 1, (az + z1) / 2), 0.12);
    bar(mb, o.steel, new THREE.Vector3(x + dx * 0.6, apexY, az), new THREE.Vector3(x + dx, by + 1, z0 - 2), 0.12);
  }
  // machinery house, cab, trolley + spreader
  mb.box(o.house, 10, 5, 12, x, by + 3.6, zLand + 12, 0, false, 3);
  mb.box(o.house, 3.2, 2.6, 3.6, x + 3, by - 3, zWater - 18, 0, false, 2);
  mb.box(o.steel, 7, 1.8, 5, x, by - 1.6, zWater - 30, 0, false, 2);
  for (const dx of [-2.5, 2.5]) bar(mb, o.steel, new THREE.Vector3(x + dx, by - 2.4, zWater - 30), new THREE.Vector3(x + dx, 12, zWater - 30), 0.06);
  mb.box(o.steel, 6.4, 0.8, 2.6, x, 12, zWater - 30, 0, false, 2);
  // work lamps under the boom
  for (const z of [zWater - 10, zWater - 40]) mb.box(o.lamp, 1.2, 0.4, 0.8, x, by - 1.5, z, 0, false, 1);
}

/** tapered lattice mast with a lamp head facing `aimYaw` */
export function floodTower(mb: MergeBuilder, x: number, z: number, h: number, aimYaw: number, o: { steel: string; lamp: string; housing: string }) {
  truss(mb, o.steel, new THREE.Vector3(x, 0, z), new THREE.Vector3(x, h, z), 1.8, 0.7, Math.round(h / 3), 0.16, 0.06, new THREE.Vector3(1, 0, 0));
  mb.box(o.steel, 2.2, 0.15, 2.2, x, 0.08, z, 0, true, 1);
  // head frame: 2 rows × 3 lamps tilted down toward the quay
  const fx = Math.sin(aimYaw);
  const fz = Math.cos(aimYaw);
  const rx = fz;
  const rz = -fx;
  mb.box(o.steel, 4.2, 0.2, 0.3, x + fx * 0.6, h + 0.2, z + fz * 0.6, aimYaw, false, 1);
  for (let r = 0; r < 2; r++)
    for (let c = -1; c <= 1; c++) {
      const px = x + rx * c * 1.3 + fx * 0.9;
      const pz = z + rz * c * 1.3 + fz * 0.9;
      const py = h + 0.9 + r * 1.1;
      mb.box(o.housing, 1.0, 0.8, 0.5, px, py, pz, aimYaw, false, 1);
      mb.box(o.lamp, 0.86, 0.66, 0.06, px + fx * 0.27, py, pz + fz * 0.27, aimYaw, false, 1);
    }
  return new THREE.Vector3(x + fx * 1.2, h + 1.4, z + fz * 1.2);
}

// ------------------------------------------------------------------ wet streaks

const streakVert = /* glsl */ `
  attribute vec4 aLamp;   // xyz ground point under the lamp, w = length
  attribute vec4 aTint;   // rgb, a = width
  varying vec2 vUv; varying vec3 vCol; varying vec3 vW;
  uniform vec3 uCam;
  void main() {
    vec2 d = uCam.xz - aLamp.xz;
    float L = length(d);
    vec2 dir = d / max(L, 1e-3);
    vec2 rt = vec2(-dir.y, dir.x);
    float len = min(aLamp.w, L * 0.9);
    vec3 p = vec3(aLamp.x, aLamp.y, aLamp.z);
    p.xz += rt * position.x * aTint.a + dir * position.y * len;
    vUv = vec2(position.x, position.y);
    vCol = aTint.rgb;
    vW = p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }`;

const streakFrag = /* glsl */ `
  varying vec2 vUv; varying vec3 vCol; varying vec3 vW;
  uniform float uOn; uniform float uTime;
  float h(vec2 p) { return fract(sin(dot(p, vec2(27.1, 61.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    float along = vUv.y;
    float across = 1.0 - pow(abs(vUv.x) * 2.0, 1.6);
    float puddle = smoothstep(0.38, 0.62, n(vW.xz * 0.21) * 0.65 + n(vW.xz * 0.9) * 0.35);
    float ripple = 0.75 + 0.25 * sin(vW.x * 3.1 + vW.z * 2.7 + uTime * 5.0);
    float a = pow(1.0 - along, 1.6) * max(across, 0.0) * (0.08 + 0.92 * puddle) * ripple;
    gl_FragColor = vec4(vCol * a * uOn, 1.0);
  }`;

export class WetStreaks {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private geo: THREE.InstancedBufferGeometry;
  private lamp: Float32Array;
  private tint: Float32Array;
  private n = 0;

  constructor(max: number) {
    const base = new THREE.PlaneGeometry(1, 1, 1, 6).translate(0, 0.5, 0);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = base.index;
    this.geo.setAttribute("position", base.attributes.position);
    this.lamp = new Float32Array(max * 4);
    this.tint = new Float32Array(max * 4);
    this.geo.setAttribute("aLamp", new THREE.InstancedBufferAttribute(this.lamp, 4));
    this.geo.setAttribute("aTint", new THREE.InstancedBufferAttribute(this.tint, 4));
    this.geo.instanceCount = 0;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: streakVert,
      fragmentShader: streakFrag,
      uniforms: { uCam: { value: new THREE.Vector3() }, uOn: { value: 1 }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  /** ground point under a light, streak length, colour × strength, width */
  add(ground: THREE.Vector3, length: number, color: string, strength: number, width: number) {
    const i = this.n++;
    this.lamp.set([ground.x, ground.y + 0.03, ground.z, length], i * 4);
    const c = new THREE.Color(color).multiplyScalar(strength);
    this.tint.set([c.r, c.g, c.b, width], i * 4);
    this.geo.instanceCount = this.n;
    (this.geo.attributes.aLamp as THREE.InstancedBufferAttribute).needsUpdate = true;
    (this.geo.attributes.aTint as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  update(cam: THREE.Vector3, t: number, on: boolean) {
    (this.mat.uniforms.uCam.value as THREE.Vector3).copy(cam);
    this.mat.uniforms.uTime.value = t;
    this.mat.uniforms.uOn.value = on ? 1 : 0;
    this.mesh.visible = on;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
