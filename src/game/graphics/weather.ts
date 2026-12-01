// GPU-animated weather volumes that wrap around the viewer (one draw call
// each): rain streaks, wind-blown sand/dust, and visible crosswind streaks.

import * as THREE from "three";
import type { Weather as WeatherKind } from "../missions/missions";
import { makeRng } from "../math";

const lineVert = /* glsl */ `
  attribute vec3 aBase;
  attribute float aEnd;
  uniform float uTime; uniform vec3 uCenter; uniform vec3 uVel; uniform vec3 uBox; uniform float uLen;
  varying float vA;
  void main() {
    vec3 lo = uCenter - uBox * 0.5;
    vec3 p = lo + mod(aBase + uVel * uTime - lo, uBox);
    p -= normalize(uVel) * uLen * aEnd;
    vA = 1.0 - aEnd * 0.8;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }`;

const lineFrag = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity; varying float vA;
  void main() { gl_FragColor = vec4(uColor, uOpacity * vA); }`;

const pointVert = /* glsl */ `
  attribute vec3 aBase; attribute float aSeed;
  uniform float uTime; uniform vec3 uCenter; uniform vec3 uVel; uniform vec3 uBox; uniform float uSize;
  varying float vSeed;
  void main() {
    vec3 lo = uCenter - uBox * 0.5;
    vec3 v = uVel * (0.6 + aSeed * 0.8);
    vec3 p = lo + mod(aBase + v * uTime + vec3(0.0, sin(uTime * 2.0 + aSeed * 20.0) * 1.5, 0.0) - lo, uBox);
    vec4 mv = viewMatrix * vec4(p, 1.0);
    gl_PointSize = uSize * (0.5 + aSeed) * 300.0 / max(1.0, -mv.z);
    vSeed = aSeed;
    gl_Position = projectionMatrix * mv;
  }`;

const pointFrag = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity; varying float vSeed;
  void main() {
    float d = length(gl_PointCoord - 0.5);
    if (d > 0.5) discard;
    gl_FragColor = vec4(uColor, uOpacity * (1.0 - d * 2.0) * (0.4 + vSeed * 0.6));
  }`;

interface Volume {
  obj: THREE.LineSegments | THREE.Points;
  mat: THREE.ShaderMaterial;
  ahead: number;
}

export class WeatherSystem {
  readonly group = new THREE.Group();
  private vols: Volume[] = [];

  constructor(kind: WeatherKind, wind: THREE.Vector3, density: number) {
    if (kind === "rain" || kind === "storm") this.addLines(Math.floor(3200 * density), new THREE.Vector3(wind.x * 0.6, -22, wind.z * 0.6), new THREE.Vector3(40, 26, 40), 0.7, "#a9b9d6", 0.26, 6);
    if (kind === "wind") {
      this.addLines(Math.floor(160 * density), wind.clone().multiplyScalar(3.2), new THREE.Vector3(260, 60, 260), 7, "#f4f7fa", 0.07, 140);
      this.addPoints(Math.floor(1500 * density), wind.clone().multiplyScalar(1.6), new THREE.Vector3(200, 50, 200), 0.6, "#e8eef2", 0.25, 110);
    }
    if (kind === "sandstorm") {
      this.addPoints(Math.floor(5000 * density), wind.clone().multiplyScalar(2.2), new THREE.Vector3(160, 40, 220), 0.6, "#d9a66b", 0.32, 90);
      this.addLines(Math.floor(900 * density), wind.clone().multiplyScalar(3), new THREE.Vector3(200, 40, 260), 5, "#f0c38a", 0.18, 110);
    }
  }

  private addLines(n: number, vel: THREE.Vector3, box: THREE.Vector3, len: number, color: string, opacity: number, ahead: number) {
    if (n <= 0) return;
    const rng = makeRng(n + 7);
    const base = new Float32Array(n * 2 * 3);
    const end = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const x = rng() * box.x;
      const y = rng() * box.y;
      const z = rng() * box.z;
      base.set([x, y, z, x, y, z], i * 6);
      end[i * 2 + 1] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 6), 3));
    geo.setAttribute("aBase", new THREE.BufferAttribute(base, 3));
    geo.setAttribute("aEnd", new THREE.BufferAttribute(end, 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: lineVert,
      fragmentShader: lineFrag,
      uniforms: {
        uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uVel: { value: vel }, uBox: { value: box },
        uLen: { value: len }, uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity },
      },
      transparent: true,
      depthWrite: false,
    });
    const obj = new THREE.LineSegments(geo, mat);
    obj.frustumCulled = false;
    obj.renderOrder = 8;
    this.group.add(obj);
    this.vols.push({ obj, mat, ahead });
  }

  private addPoints(n: number, vel: THREE.Vector3, box: THREE.Vector3, size: number, color: string, opacity: number, ahead: number) {
    if (n <= 0) return;
    const rng = makeRng(n + 13);
    const base = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      base.set([rng() * box.x, rng() * box.y, rng() * box.z], i * 3);
      seed[i] = rng();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute("aBase", new THREE.BufferAttribute(base, 3));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    const mat = new THREE.ShaderMaterial({
      vertexShader: pointVert,
      fragmentShader: pointFrag,
      uniforms: {
        uTime: { value: 0 }, uCenter: { value: new THREE.Vector3() }, uVel: { value: vel }, uBox: { value: box },
        uSize: { value: size }, uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity },
      },
      transparent: true,
      depthWrite: false,
    });
    const obj = new THREE.Points(geo, mat);
    obj.frustumCulled = false;
    obj.renderOrder = 8;
    this.group.add(obj);
    this.vols.push({ obj, mat, ahead });
  }

  update(time: number, camPos: THREE.Vector3, aim: THREE.Vector3) {
    for (const v of this.vols) {
      v.mat.uniforms.uTime.value = time;
      (v.mat.uniforms.uCenter.value as THREE.Vector3).copy(camPos).addScaledVector(aim, v.ahead);
    }
  }

  setVisible(on: boolean) {
    this.group.visible = on;
  }

  dispose() {
    for (const v of this.vols) {
      v.obj.geometry.dispose();
      v.mat.dispose();
    }
  }
}
