// Final image pipeline: HDR scene → first-person rifle layer → cheap
// half-resolution bloom (3 draw calls) → one grading pass that does ACES tone mapping, scope lens chromatic edge &
// contrast, sunset god-rays, lightning flash and the three vision modes
// (optical / thermal iron-bow / emerald night vision with scanlines & grain).

import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";

const vert = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const frag = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tBloom;
  uniform float uBloom;
  uniform float uVision;
  uniform float uTime;
  uniform float uExposure;
  uniform float uScoped;
  uniform float uFlash;
  uniform float uGodray;
  uniform vec2 uSun;
  uniform vec2 uRes;
  uniform vec3 uSunColor;
  // cinema grade
  uniform vec3 uShadowTint;
  uniform vec3 uHighTint;
  uniform float uSplit;
  uniform float uSat;
  uniform float uContrast;
  uniform float uGrain;
  // optics & fx
  uniform float uScopeR;
  uniform float uRain;
  uniform float uShimmer;
  uniform float uSpeed;
  varying vec2 vUv;

  vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
  const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);

  vec3 ironbow(float h) {
    h = clamp(h, 0.0, 1.2);
    vec3 c0 = vec3(0.02, 0.02, 0.09); vec3 c1 = vec3(0.16, 0.05, 0.38); vec3 c2 = vec3(0.62, 0.08, 0.45);
    vec3 c3 = vec3(0.98, 0.42, 0.06); vec3 c4 = vec3(1.0, 0.86, 0.35); vec3 c5 = vec3(1.0, 1.0, 0.95);
    if (h < 0.2) return mix(c0, c1, h / 0.2);
    if (h < 0.45) return mix(c1, c2, (h - 0.2) / 0.25);
    if (h < 0.65) return mix(c2, c3, (h - 0.45) / 0.2);
    if (h < 0.85) return mix(c3, c4, (h - 0.65) / 0.2);
    return mix(c4, c5, clamp((h - 0.85) / 0.2, 0.0, 1.0));
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uRes.x / uRes.y;
    vec2 c = (uv - 0.5) * vec2(aspect, 1.0);
    float r = length(c);
    float rr = uScoped > 0.5 ? r / max(uScopeR, 1e-3) : 0.0; // 0 centre → 1 scope rim
    vec2 duv = uv;
    vec2 refr = vec2(0.0);
    if (uScoped > 0.5) {
      // curved objective: gentle barrel refraction toward the rim
      duv = 0.5 + (uv - 0.5) * (1.0 - 0.07 * rr * rr);
      // rain beads clinging to the outer glass, slowly sliding down
      if (uRain > 0.0 && rr > 0.72 && rr < 1.0) {
        float ang = atan(c.y, c.x);
        float cells = 46.0;
        float cell = floor((ang + 3.14159) / 6.28318 * cells);
        float slot = floor(uTime * 0.35 + hash(vec2(cell, 3.1)) * 7.0);
        float seed = hash(vec2(cell, slot));
        float dropR = 0.8 + seed * 0.18 - fract(uTime * 0.35 + hash(vec2(cell, 3.1)) * 7.0) * 0.06;
        float dropA = (cell + 0.5) / cells * 6.28318 - 3.14159;
        vec2 dc = vec2(cos(dropA), sin(dropA)) * dropR * uScopeR;
        float size = (0.012 + seed * 0.02) * uScopeR;
        float d = length(c - dc);
        if (seed > 0.35 && d < size) {
          float k = 1.0 - d / size;
          refr = normalize(c - dc + 1e-5) * k * 0.012 * uRain;
          duv += refr;
        }
      }
      // desert heat shimmer rising through the scope
      if (uShimmer > 0.0) {
        float w = vnoise(vec2(uv.x * 60.0, uv.y * 30.0 - uTime * 3.0));
        duv += vec2(sin(uv.y * 140.0 + uTime * 7.0) * 0.0009, (w - 0.5) * 0.0016) * uShimmer * (1.0 - rr * 0.4);
      }
    }
    vec3 col;
    if (uVision < 0.5) {
      if (uScoped > 0.5) {
        // chromatic aberration grows toward the rim
        vec2 off = (uv - 0.5) * (0.0025 + 0.012 * rr * rr);
        col = vec3(texture2D(tDiffuse, duv + off).r, texture2D(tDiffuse, duv).g, texture2D(tDiffuse, duv - off).b);
        // depth-of-field style outer blur ring
        float blurAmt = smoothstep(0.62, 0.98, rr);
        if (blurAmt > 0.01) {
          vec3 acc = vec3(0.0);
          vec2 px = 3.5 / uRes;
          for (int i = 0; i < 8; i++) {
            float a = float(i) * 0.785398;
            acc += texture2D(tDiffuse, duv + vec2(cos(a), sin(a)) * px * (1.0 + blurAmt * 2.0)).rgb;
          }
          col = mix(col, acc / 8.0, blurAmt * 0.85);
        }
      } else {
        col = texture2D(tDiffuse, duv).rgb;
      }
      if (uGodray > 0.0) {
        vec2 dir = (uSun - uv) / 18.0;
        vec2 p = uv;
        float decay = 1.0;
        vec3 acc = vec3(0.0);
        for (int i = 0; i < 18; i++) {
          p += dir;
          acc += max(texture2D(tDiffuse, clamp(p, 0.0, 1.0)).rgb - 1.2, vec3(0.0)) * decay;
          decay *= 0.93;
        }
        col += acc * uGodray * 0.09 * uSunColor;
      }
      col += texture2D(tBloom, uv).rgb * uBloom;
      col *= uExposure * (1.0 + uFlash * 3.0);
      col = aces(col);
      // Hollywood grade: split-tone, contrast, saturation
      float l = dot(col, LUM);
      vec3 tone = mix(uShadowTint, uHighTint, smoothstep(0.05, 0.75, l));
      col = mix(col, col * tone * 1.6, uSplit);
      col = (col - 0.5) * uContrast + 0.5;
      col = mix(vec3(dot(col, LUM)), col, uSat);
      col = clamp(col, 0.0, 1.0);
      col = toSRGB(col);
    } else if (uVision < 1.5) {
      vec2 px = 1.5 / uRes;
      float h = texture2D(tDiffuse, duv).r * 0.4 + (texture2D(tDiffuse, duv + vec2(px.x, 0.0)).r + texture2D(tDiffuse, duv - vec2(px.x, 0.0)).r
        + texture2D(tDiffuse, duv + vec2(0.0, px.y)).r + texture2D(tDiffuse, duv - vec2(0.0, px.y)).r) * 0.15;
      h += (hash(floor(uv * uRes * 0.5) + uTime) - 0.5) * 0.035;
      col = ironbow(h) * (0.92 + 0.08 * sin(uTime * 2.0));
    } else {
      vec3 s = texture2D(tDiffuse, duv).rgb + texture2D(tBloom, uv).rgb * uBloom * 0.5;
      float l = dot(s, LUM) * uExposure * 7.0 + uFlash * 2.0;
      l = 1.0 - exp(-l * 1.6);
      l = pow(l, 0.85) * 1.08;                       // high-contrast phosphor
      l += (hash(uv * uRes + fract(uTime * 37.0) * 91.0) - 0.5) * 0.16;
      l *= 0.86 + 0.14 * sin(uv.y * uRes.y * 1.4 + uTime * 8.0);
      col = vec3(0.16, 1.0, 0.42) * l + vec3(0.01, 0.045, 0.02);
    }
    // bullet-cam radial speed lines
    if (uSpeed > 0.0) {
      float ang = atan(c.y, c.x);
      float streak = smoothstep(0.82, 1.0, vnoise(vec2(ang * 40.0, r * 3.0 - uTime * 12.0)));
      col += vec3(1.0, 0.95, 0.85) * streak * smoothstep(0.15, 0.7, r) * 0.35 * uSpeed;
    }
    // film grain (luma-weighted) + lens vignette
    col += (hash(uv * uRes + fract(uTime) * 113.0) - 0.5) * uGrain;
    col *= mix(1.0, smoothstep(1.05, 0.35, r), uScoped > 0.5 ? 0.25 : 0.45);
    gl_FragColor = vec4(col, 1.0);
  }`;

export interface PostOpts {
  samples: number;
  /** half-resolution HDR bloom (muzzle flash, neon, sun, explosions) */
  bloom: boolean;
}

const brightFrag = /* glsl */ `
  uniform sampler2D tDiffuse; uniform float uThreshold; varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    gl_FragColor = vec4(c * smoothstep(uThreshold, uThreshold * 2.0, l), 1.0);
  }`;

const blurFrag = /* glsl */ `
  uniform sampler2D tDiffuse; uniform vec2 uDir; varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb * 0.227;
    c += (texture2D(tDiffuse, vUv + uDir * 1.385).rgb + texture2D(tDiffuse, vUv - uDir * 1.385).rgb) * 0.316;
    c += (texture2D(tDiffuse, vUv + uDir * 3.231).rgb + texture2D(tDiffuse, vUv - uDir * 3.231).rgb) * 0.07;
    gl_FragColor = vec4(c, 1.0);
  }`;

const quadVert = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** bright-pass + separable blur at half resolution: exactly 3 draw calls */
class CheapBloomPass extends Pass {
  readonly rtA: THREE.WebGLRenderTarget;
  private rtB: THREE.WebGLRenderTarget;
  private bright = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: brightFrag, uniforms: { tDiffuse: { value: null }, uThreshold: { value: 1.6 } } });
  private blur = new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader: blurFrag, uniforms: { tDiffuse: { value: null }, uDir: { value: new THREE.Vector2() } } });
  private quad = new FullScreenQuad();

  constructor() {
    super();
    this.needsSwap = false;
    const o = { type: THREE.HalfFloatType, depthBuffer: false };
    this.rtA = new THREE.WebGLRenderTarget(2, 2, o);
    this.rtB = new THREE.WebGLRenderTarget(2, 2, o);
  }

  setSize(w: number, h: number) {
    this.rtA.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    this.rtB.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
  }

  render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const w = this.rtA.width;
    const h = this.rtA.height;
    this.bright.uniforms.tDiffuse.value = read.texture;
    this.quad.material = this.bright;
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
    this.blur.uniforms.tDiffuse.value = this.rtA.texture;
    (this.blur.uniforms.uDir.value as THREE.Vector2).set(1.6 / w, 0);
    this.quad.material = this.blur;
    renderer.setRenderTarget(this.rtB);
    this.quad.render(renderer);
    this.blur.uniforms.tDiffuse.value = this.rtB.texture;
    (this.blur.uniforms.uDir.value as THREE.Vector2).set(0, 1.6 / h);
    renderer.setRenderTarget(this.rtA);
    this.quad.render(renderer);
  }

  dispose() {
    this.rtA.dispose();
    this.rtB.dispose();
    this.bright.dispose();
    this.blur.dispose();
    this.quad.dispose();
  }
}

export class PostFX {
  readonly material: THREE.ShaderMaterial;
  private composer: EffectComposer;
  private overlayPass: RenderPass;
  private bloom = new CheapBloomPass();
  private bloomOn = false;
  private grade: ShaderPass;
  private target: THREE.WebGLRenderTarget;

  constructor(renderer: THREE.WebGLRenderer, world: THREE.Scene, camera: THREE.Camera, overlay: THREE.Scene, overlayCam: THREE.Camera, o: PostOpts) {
    this.target = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: o.samples, depthBuffer: true });
    this.composer = new EffectComposer(renderer, this.target);
    this.overlayPass = new RenderPass(overlay, overlayCam);
    this.overlayPass.clear = false;
    this.overlayPass.clearDepth = true;
    this.grade = new ShaderPass({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: {
        tDiffuse: { value: null },
        tBloom: { value: this.bloom.rtA.texture },
        uBloom: { value: 0 },
        uVision: { value: 0 },
        uTime: { value: 0 },
        uExposure: { value: 1 },
        uScoped: { value: 0 },
        uFlash: { value: 0 },
        uGodray: { value: 0 },
        uSun: { value: new THREE.Vector2(0.5, 0.5) },
        uRes: { value: new THREE.Vector2(2, 2) },
        uSunColor: { value: new THREE.Color("#ffb05c") },
        uShadowTint: { value: new THREE.Color(1, 1, 1) },
        uHighTint: { value: new THREE.Color(1, 1, 1) },
        uSplit: { value: 0 },
        uSat: { value: 1 },
        uContrast: { value: 1 },
        uGrain: { value: 0.02 },
        uScopeR: { value: 0.47 },
        uRain: { value: 0 },
        uShimmer: { value: 0 },
        uSpeed: { value: 0 },
      },
    });
    this.material = this.grade.material;
    this.material.uniforms.tBloom.value = this.bloom.rtA.texture;
    this.composer.addPass(new RenderPass(world, camera));
    this.composer.addPass(this.overlayPass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.grade);
    this.setEffects(o);
  }

  setEffects(o: PostOpts) {
    this.bloomOn = o.bloom;
    if (this.target.samples !== o.samples) {
      this.target.samples = o.samples;
      this.composer.reset(this.target);
    }
    this.setVision(false);
  }

  setSize(w: number, h: number) {
    this.composer.setPixelRatio(1);
    this.composer.setSize(w, h);
    (this.material.uniforms.uRes.value as THREE.Vector2).set(w, h);
  }

  /** bloom strength per mission (moody port vs. bright desert) */
  bloomStrength = 0.55;

  setVision(thermal: boolean) {
    const on = this.bloomOn && !thermal;
    this.bloom.enabled = on;
    this.material.uniforms.uBloom.value = on ? this.bloomStrength : 0;
  }

  render(dt: number, withOverlay: boolean) {
    this.overlayPass.enabled = withOverlay;
    this.composer.render(dt);
  }

  dispose() {
    this.bloom.dispose();
    this.grade.dispose();
    this.composer.dispose();
    this.target.dispose();
  }
}

/** per-mission Hollywood grades (applied after ACES, before sRGB) */
export interface GradePreset {
  shadow: string;
  high: string;
  split: number;
  sat: number;
  contrast: number;
  grain: number;
}

export const GRADES: Record<string, GradePreset> = {
  // rainy noir: teal shadows, amber highlights
  tangier: { shadow: "#4f8a96", high: "#f2c08c", split: 0.34, sat: 0.88, contrast: 1.1, grain: 0.03 },
  // crisp, desaturated mountain thriller
  atlas: { shadow: "#7f93a3", high: "#e9e4da", split: 0.3, sat: 0.72, contrast: 1.16, grain: 0.022 },
  // warm golden ochre
  merzouga: { shadow: "#9a6a3c", high: "#ffd28a", split: 0.45, sat: 1.12, contrast: 1.08, grain: 0.025 },
  // midnight blue + neon magenta/amber
  casablanca: { shadow: "#3b4a9a", high: "#ff8ac8", split: 0.4, sat: 1.15, contrast: 1.14, grain: 0.03 },
  // cold moonlit slate blue
  toubkal: { shadow: "#6f84b0", high: "#c9d6ee", split: 0.28, sat: 0.72, contrast: 1.04, grain: 0.035 },
  // Fes golden hour: zellige teal shadows, honey-gold highlights (CoD war-film grade)
  fes: { shadow: "#2f6f86", high: "#ffc77a", split: 0.42, sat: 1.06, contrast: 1.14, grain: 0.03 },
  // night raid: cold teal, sodium highlights
  tangier_raid: { shadow: "#3f7f8c", high: "#ffbd7a", split: 0.36, sat: 0.9, contrast: 1.14, grain: 0.035 },
};

export function applyGrade(mat: THREE.ShaderMaterial, g: GradePreset) {
  (mat.uniforms.uShadowTint.value as THREE.Color).set(g.shadow);
  (mat.uniforms.uHighTint.value as THREE.Color).set(g.high);
  mat.uniforms.uSplit.value = g.split;
  mat.uniforms.uSat.value = g.sat;
  mat.uniforms.uContrast.value = g.contrast;
  mat.uniforms.uGrain.value = g.grain;
}
