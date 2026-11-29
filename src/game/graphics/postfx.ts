// Final image pipeline: HDR scene (+ first-person rifle layer) → one
// fullscreen pass that does ACES tone mapping, scope lens chromatic edge &
// contrast, sunset god-rays, lightning flash and the three vision modes
// (optical / thermal iron-bow / emerald night vision with scanlines & grain).

import * as THREE from "three";

const vert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const frag = /* glsl */ `
  uniform sampler2D tScene;
  uniform float uVision;
  uniform float uTime;
  uniform float uExposure;
  uniform float uScoped;
  uniform float uFlash;
  uniform float uGodray;
  uniform vec2 uSun;
  uniform vec2 uRes;
  uniform vec3 uSunColor;
  varying vec2 vUv;

  vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);

  vec3 ironbow(float h) {
    h = clamp(h, 0.0, 1.2);
    vec3 c0 = vec3(0.02, 0.02, 0.09);
    vec3 c1 = vec3(0.16, 0.05, 0.38);
    vec3 c2 = vec3(0.62, 0.08, 0.45);
    vec3 c3 = vec3(0.98, 0.42, 0.06);
    vec3 c4 = vec3(1.0, 0.86, 0.35);
    vec3 c5 = vec3(1.0, 1.0, 0.95);
    if (h < 0.2) return mix(c0, c1, h / 0.2);
    if (h < 0.45) return mix(c1, c2, (h - 0.2) / 0.25);
    if (h < 0.65) return mix(c2, c3, (h - 0.45) / 0.2);
    if (h < 0.85) return mix(c3, c4, (h - 0.65) / 0.2);
    return mix(c4, c5, clamp((h - 0.85) / 0.2, 0.0, 1.0));
  }

  void main() {
    vec2 uv = vUv;
    vec2 c = uv - 0.5;
    float aspect = uRes.x / uRes.y;
    float r = length(c * vec2(aspect, 1.0));
    vec3 col;
    if (uVision < 0.5) {
      if (uScoped > 0.5) {
        vec2 off = c * 0.006 * r;
        col = vec3(texture2D(tScene, uv + off).r, texture2D(tScene, uv).g, texture2D(tScene, uv - off).b);
      } else {
        col = texture2D(tScene, uv).rgb;
      }
      if (uGodray > 0.0) {
        vec2 dir = (uSun - uv) / 18.0;
        vec2 p = uv;
        float decay = 1.0;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 18; i++) {
          p += dir;
          vec3 s = texture2D(tScene, clamp(p, 0.0, 1.0)).rgb;
          acc += max(s - 1.2, vec3(0.0)) * decay;
          decay *= 0.93;
        }
        col += acc * uGodray * 0.09 * uSunColor;
      }
      col *= uExposure * (1.0 + uFlash * 3.0);
      col = aces(col);
      if (uScoped > 0.5) col = mix(vec3(dot(col, LUM)), col, 1.12) * 1.03;
      col = toSRGB(col);
    } else if (uVision < 1.5) {
      // thermal: soften with a 5-tap blur (sensor resolution) then iron-bow
      vec2 px = 1.5 / uRes;
      float h = texture2D(tScene, uv).r * 0.4 + (texture2D(tScene, uv + vec2(px.x, 0.0)).r + texture2D(tScene, uv - vec2(px.x, 0.0)).r
        + texture2D(tScene, uv + vec2(0.0, px.y)).r + texture2D(tScene, uv - vec2(0.0, px.y)).r) * 0.15;
      h += (hash(floor(uv * uRes * 0.5) + uTime) - 0.5) * 0.035;
      col = ironbow(h);
      col *= 0.92 + 0.08 * sin(uTime * 2.0);
    } else {
      vec3 s = texture2D(tScene, uv).rgb;
      float l = dot(s, LUM) * uExposure * 7.0 + uFlash * 2.0;
      l = 1.0 - exp(-l * 1.6);
      l += (hash(uv * uRes + fract(uTime * 37.0) * 91.0) - 0.5) * 0.14;
      l *= 0.86 + 0.14 * sin(uv.y * uRes.y * 1.4 + uTime * 8.0);
      col = vec3(0.16, 1.0, 0.42) * l + vec3(0.01, 0.045, 0.02);
    }
    // lens vignette
    col *= mix(1.0, smoothstep(1.05, 0.35, r), uScoped > 0.5 ? 0.25 : 0.45);
    gl_FragColor = vec4(col, 1.0);
  }`;

export class PostFX {
  readonly target: THREE.WebGLRenderTarget;
  readonly material: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor(samples: number) {
    this.target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples, depthBuffer: true });
    this.material = new THREE.ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: {
        tScene: { value: this.target.texture },
        uVision: { value: 0 },
        uTime: { value: 0 },
        uExposure: { value: 1 },
        uScoped: { value: 0 },
        uFlash: { value: 0 },
        uGodray: { value: 0 },
        uSun: { value: new THREE.Vector2(0.5, 0.5) },
        uRes: { value: new THREE.Vector2(2, 2) },
        uSunColor: { value: new THREE.Color("#ffb05c") },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  setSize(w: number, h: number) {
    this.target.setSize(w, h);
    (this.material.uniforms.uRes.value as THREE.Vector2).set(w, h);
  }

  setSamples(n: number) {
    if (this.target.samples === n) return;
    this.target.samples = n;
    this.target.dispose();
  }

  /** world + overlay (rifle) into the HDR target, then grade to screen */
  render(renderer: THREE.WebGLRenderer, world: THREE.Scene, camera: THREE.Camera, overlay?: THREE.Scene, overlayCam?: THREE.Camera) {
    renderer.setRenderTarget(this.target);
    renderer.autoClear = true;
    renderer.render(world, camera);
    if (overlay && overlayCam) {
      renderer.autoClear = false;
      renderer.clearDepth();
      renderer.render(overlay, overlayCam);
      renderer.autoClear = true;
    }
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.cam);
  }

  dispose() {
    this.target.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
