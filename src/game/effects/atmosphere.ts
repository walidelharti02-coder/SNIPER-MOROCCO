// Cinematic atmosphere, each element a single draw call:
//  • LightShafts — volumetric light cones (harbor floodlights, Casablanca
//    streetlamps, Toubkal searchlights, Merzouga sunset beams) batched in one
//    InstancedMesh: soft Fresnel edges, length falloff, drifting dust motes,
//    near-camera fade (cheap stand-in for depth-faded volumetrics).
//  • FogWisps — big soft billboards drifting low over the target zone
//    (harbor mist, valley fog, desert dust, alpine haze).
//  • ShoreFoam — animated foam band along a straight quay edge.

import * as THREE from "three";

const shaftVert = /* glsl */ `
  varying float vAlong;
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vW;
  varying vec3 vCol;
  void main() {
    vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vW = w.xyz;
    vAlong = -position.y;             // 0 at the lamp → 1 at the far end
    vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    vV = normalize(cameraPosition - w.xyz);
    #ifdef USE_INSTANCING_COLOR
      vCol = instanceColor;
    #else
      vCol = vec3(1.0);
    #endif
    gl_Position = projectionMatrix * viewMatrix * w;
  }`;

const shaftFrag = /* glsl */ `
  uniform float uIntensity; uniform float uTime;
  varying float vAlong; varying vec3 vN; varying vec3 vV; varying vec3 vW; varying vec3 vCol;
  float h(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
  void main() {
    float edge = pow(abs(dot(normalize(vN), normalize(vV))), 1.6);          // soft volumetric edges
    float fall = smoothstep(0.0, 0.08, vAlong) * pow(max(0.0, 1.0 - vAlong), 1.6);
    float near = smoothstep(4.0, 30.0, distance(cameraPosition, vW));         // never fill the screen
    vec3 q = floor(vW * 1.3 + vec3(0.0, -uTime * 0.6, uTime * 0.25));
    float motes = 0.75 + 0.5 * step(0.965, h(q));                             // drifting dust sparkle
    float a = edge * fall * near * motes * uIntensity;
    gl_FragColor = vec4(vCol * a, a);
  }`;

export class LightShafts {
  readonly mesh: THREE.InstancedMesh;
  private mat: THREE.ShaderMaterial;
  private geo: THREE.ConeGeometry;
  private n = 0;
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private down = new THREE.Vector3(0, -1, 0);

  constructor(max: number) {
    // apex at the origin, opening downward along -Y over unit length
    this.geo = new THREE.ConeGeometry(1, 1, 20, 1, true);
    this.geo.translate(0, -0.5, 0);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: shaftVert,
      fragmentShader: shaftFrag,
      uniforms: { uIntensity: { value: 1 }, uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, Math.max(1, max));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
  }

  /** a shaft from `from` toward `to` (length = distance), `spread` = end radius / length */
  add(from: THREE.Vector3, to: THREE.Vector3, spread: number, color: string, strength = 1) {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    const dir = to.clone().sub(from);
    const len = dir.length();
    this.q.setFromUnitVectors(this.down, dir.normalize());
    this.m4.compose(from, this.q, new THREE.Vector3(len * spread, len, len * spread));
    this.mesh.setMatrixAt(this.n, this.m4);
    this.mesh.setColorAt(this.n, new THREE.Color(color).multiplyScalar(strength));
    this.n++;
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  setIntensity(k: number) {
    this.mat.uniforms.uIntensity.value = k;
    this.mesh.visible = k > 0.001 && this.n > 0;
  }

  update(t: number) {
    this.mat.uniforms.uTime.value = t;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}

// ---------------------------------------------------------------- wisps

const wispVert = /* glsl */ `
  attribute float aSeed;
  uniform float uTime; uniform vec3 uDrift; uniform float uSize;
  varying float vSeed; varying float vFade;
  void main() {
    vec3 p = position + uDrift * uTime * (0.6 + aSeed) + vec3(sin(uTime * 0.2 + aSeed * 9.0), 0.0, cos(uTime * 0.17 + aSeed * 7.0)) * 6.0;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_PointSize = uSize * (0.7 + aSeed * 0.6) * 300.0 / max(1.0, -mv.z);
    vSeed = aSeed;
    vFade = smoothstep(15.0, 60.0, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;

const wispFrag = /* glsl */ `
  uniform vec3 uColor; uniform float uOpacity; uniform float uTime;
  varying float vSeed; varying float vFade;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c);
    if (d > 0.5) discard;
    float swirl = 0.65 + 0.35 * sin(atan(c.y, c.x) * 3.0 + uTime * 0.3 + vSeed * 6.0);
    float a = pow(1.0 - d * 2.0, 2.2) * swirl * uOpacity * vFade;
    gl_FragColor = vec4(uColor, a);
  }`;

export class FogWisps {
  readonly points: THREE.Points;
  private mat: THREE.ShaderMaterial;
  private geo = new THREE.BufferGeometry();

  constructor(center: THREE.Vector3, size: THREE.Vector3, count: number, color: string, opacity: number, sprite: number, drift: THREE.Vector3, ground: (x: number, z: number) => number) {
    const pos = new Float32Array(count * 3);
    const seed = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const x = center.x + (Math.random() - 0.5) * size.x;
      const z = center.z + (Math.random() - 0.5) * size.z;
      pos.set([x, ground(x, z) + Math.random() * size.y, z], i * 3);
      seed[i] = Math.random();
    }
    this.geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    this.geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: wispVert,
      fragmentShader: wispFrag,
      uniforms: { uTime: { value: 0 }, uDrift: { value: drift }, uSize: { value: sprite }, uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity } },
      transparent: true,
      depthWrite: false,
      fog: false,
    });
    this.points = new THREE.Points(this.geo, this.mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 7;
  }

  update(t: number) {
    // wrap the drift so the bank never empties: time loops every 5 minutes
    this.mat.uniforms.uTime.value = t % 300;
  }

  setVisible(on: boolean) {
    this.points.visible = on;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}

// ---------------------------------------------------------------- foam

const foamFrag = /* glsl */ `
  uniform float uTime; varying vec2 vUv;
  float h(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    float d = vUv.y;                                       // 0 at the quay wall → 1 offshore
    float broken = n(vec2(vUv.x * 160.0, d * 6.0 - uTime * 0.5)) * 0.6 + n(vec2(vUv.x * 520.0, d * 14.0 + uTime * 0.3)) * 0.4;
    float wash = smoothstep(0.55, 0.95, sin(d * 16.0 - uTime * 1.6 + broken * 3.0)) * (1.0 - d);
    float a = clamp((1.0 - smoothstep(0.0, 0.35, d)) * (0.45 + 0.55 * broken) + wash * broken, 0.0, 1.0) * 0.75;
    if (a < 0.02) discard;
    gl_FragColor = vec4(vec3(0.86, 0.9, 0.92), a);
  }`;

export class ShoreFoam {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;

  constructor(x0: number, x1: number, z: number, width: number, y: number) {
    const geo = new THREE.PlaneGeometry(x1 - x0, width, 1, 1).rotateX(-Math.PI / 2);
    // v = 0 at the quay wall (z), growing offshore (−z)
    geo.translate((x0 + x1) / 2, y, z - width / 2);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    this.mat = new THREE.ShaderMaterial({
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: foamFrag,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.renderOrder = 3;
  }

  update(t: number) {
    this.mat.uniforms.uTime.value = t;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}
