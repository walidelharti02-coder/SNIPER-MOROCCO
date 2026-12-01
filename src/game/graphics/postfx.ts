// Final image pipeline (2026 "cinema" build):
//   world (HDR, MSAA, depth texture)
//   → half-res SAO ambient occlusion from depth                    (1 draw)
//   → atmosphere composite: AO, analytic height fog with sun
//     in-scattering (aerial perspective) and ray-marched animated
//     fog banks rolling through valleys / harbours                  (1 draw)
//   → first-person weapon layer (own depth, never fogged)
//   → half-res HDR bloom                                           (3 draws)
//   → grade: contrast-adaptive sharpening, ACES, split-tone, scope
//     optics, god-rays, lightning, thermal (indigo → ember) & NVG    (1 draw)

import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

const quadVert = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const common = /* glsl */ `
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
  vec3 viewPosAt(sampler2D depthTex, mat4 projInv, vec2 uv) {
    float d = texture2D(depthTex, uv).x;
    vec4 p = projInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }`;

// ------------------------------------------------------------------ SAO
const aoFrag = /* glsl */ `
  uniform sampler2D tDepth; uniform mat4 uProjInv; uniform vec2 uRes; uniform float uRadius; uniform float uProjY;
  varying vec2 vUv;
  ${common}
  void main() {
    float d = texture2D(tDepth, vUv).x;
    if (d >= 0.99999) { gl_FragColor = vec4(1.0); return; }
    vec3 P = viewPosAt(tDepth, uProjInv, vUv);
    vec3 N = normalize(cross(dFdx(P), dFdy(P)));
    float rs = clamp(uRadius * uProjY / max(0.3, -P.z) * 0.5, 1.5 / uRes.y, 0.08);
    float a0 = hash(gl_FragCoord.xy) * 6.2831;
    float occ = 0.0;
    for (int i = 0; i < 10; i++) {
      float k = (float(i) + 0.5) / 10.0;
      float a = a0 + float(i) * 2.39996;
      vec2 o = vec2(cos(a) * uRes.y / uRes.x, sin(a)) * rs * k;
      vec3 S = viewPosAt(tDepth, uProjInv, vUv + o);
      vec3 v = S - P;
      float vv = dot(v, v);
      float vn = dot(v, N);
      occ += max(0.0, vn - 0.015 * -P.z) / (vv + 0.02) * smoothstep(uRadius * uRadius * 4.0, 0.0, vv);
    }
    float ao = clamp(1.0 - occ * (1.6 / 10.0) * uRadius, 0.0, 1.0);
    gl_FragColor = vec4(vec3(ao * ao), 1.0);
  }`;

// ------------------------------------------------------------------ atmosphere
const atmosFrag = /* glsl */ `
  uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tAO;
  uniform mat4 uProjInv; uniform mat4 uCamWorld; uniform vec3 uCamPos; uniform vec2 uRes;
  uniform vec3 uFogColor; uniform vec3 uSunDir; uniform vec3 uSunCol; uniform float uScatter;
  uniform float uHDensity; uniform float uHFalloff; uniform float uHBase; uniform float uSkyHaze;
  uniform float uBank; uniform float uBankScale; uniform float uBankBase; uniform float uBankTop; uniform float uBankDist;
  uniform vec2 uBankWind; uniform vec3 uBankColor; uniform float uTime;
  uniform float uAO; uniform float uThermal; uniform float uSteps;
  varying vec2 vUv;
  ${common}
  float fbm(vec2 p) { return vnoise(p) * 0.6 + vnoise(p * 2.13 + 7.1) * 0.28 + vnoise(p * 4.7 + 3.3) * 0.12; }
  void main() {
    vec3 col = texture2D(tColor, vUv).rgb;
    float d = texture2D(tDepth, vUv).x;
    bool sky = d >= 0.99999;
    vec3 vp = viewPosAt(tDepth, uProjInv, vUv);
    if (sky) { vec4 p = uProjInv * vec4(vUv * 2.0 - 1.0, 1.0, 1.0); vp = normalize(p.xyz / p.w) * 5000.0; }
    vec3 wdir = normalize((uCamWorld * vec4(vp, 0.0)).xyz);
    float dist = length(vp);
    // ambient occlusion (bilateral 5-tap on the half-res buffer)
    if (!sky && uAO > 0.0) {
      vec2 px = 2.0 / uRes;
      float ao = texture2D(tAO, vUv).r * 2.0;
      ao += texture2D(tAO, vUv + vec2(px.x, px.y)).r + texture2D(tAO, vUv + vec2(-px.x, px.y)).r;
      ao += texture2D(tAO, vUv + vec2(px.x, -px.y)).r + texture2D(tAO, vUv + vec2(-px.x, -px.y)).r;
      col *= mix(1.0, ao / 6.0, uAO * smoothstep(400.0, 30.0, dist));
    }
    // sun in-scattering colours the haze (aerial perspective)
    float sd = max(dot(wdir, uSunDir), 0.0);
    vec3 fogc = uFogColor + uSunCol * uScatter * (pow(sd, 5.0) * 0.6 + pow(sd, 40.0) * 1.8) * length(uFogColor);
    if (uThermal > 0.5) fogc = vec3(0.1, 0.0, 0.0);
    // analytic exponential height fog
    float b = uHFalloff;
    float camH = uCamPos.y - uHBase;
    float ry = wdir.y;
    float L = min(dist, 4000.0);
    float amt = uHDensity * exp(-b * camH) * (abs(b * ry) > 1e-4 ? (1.0 - exp(-b * ry * L)) / (b * ry) : L);
    float f = 1.0 - exp(-max(amt, 0.0));
    if (sky) f *= uSkyHaze * smoothstep(0.32, -0.02, ry);
    if (uThermal > 0.5) f *= 0.3;
    col = mix(col, fogc, clamp(f, 0.0, 1.0));
    // ray-marched fog banks inside the slab [bankBase, bankTop]
    if (uBank > 0.0 && abs(ry) > 1e-4) {
      float t0 = (uBankBase - uCamPos.y) / ry;
      float t1 = (uBankTop - uCamPos.y) / ry;
      float ta = max(0.0, min(t0, t1));
      float tb = min(min(max(t0, t1), dist), uBankDist);
      if (uCamPos.y > uBankBase && uCamPos.y < uBankTop) { ta = 0.0; tb = min(min(ry > 0.0 ? t1 : t0, dist), uBankDist); }
      if (tb > ta) {
        float stepL = (tb - ta) / uSteps;
        float t = ta + stepL * hash(gl_FragCoord.xy + fract(uTime) * 17.0);
        float dens = 0.0;
        for (int i = 0; i < 8; i++) {
          if (float(i) >= uSteps) break;
          vec3 p = uCamPos + wdir * t;
          float hN = (p.y - uBankBase) / max(1.0, uBankTop - uBankBase);
          float prof = smoothstep(0.0, 0.25, hN) * smoothstep(1.0, 0.45, hN);
          float n = fbm(p.xz * uBankScale + uBankWind * uTime);
          dens += smoothstep(0.5, 0.82, n) * prof * stepL;
          t += stepL;
        }
        float T = exp(-dens * uBank * (uThermal > 0.5 ? 0.25 : 1.0));
        vec3 bc = uThermal > 0.5 ? vec3(0.12, 0.0, 0.0) : uBankColor + uSunCol * uScatter * pow(sd, 4.0) * 0.35 * length(uBankColor);
        col = mix(bc, col, T);
      }
    }
    gl_FragColor = vec4(col, 1.0);
  }`;

// ------------------------------------------------------------------ grade
const gradeFrag = /* glsl */ `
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
  uniform vec3 uShadowTint;
  uniform vec3 uHighTint;
  uniform float uSplit;
  uniform float uSat;
  uniform float uContrast;
  uniform float uGrain;
  uniform float uSharpen;
  uniform float uScopeR;
  uniform float uRain;
  uniform float uShimmer;
  uniform float uSpeed;
  uniform float uDamage;
  varying vec2 vUv;
  ${common}
  vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
  vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
  const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);

  // modern thermal sight: cold indigo → lavender → magenta → ember → white-hot
  vec3 thermalLUT(float h) {
    h = clamp(h, 0.0, 1.25);
    vec3 c0 = vec3(0.05, 0.04, 0.16); vec3 c1 = vec3(0.24, 0.22, 0.55); vec3 c2 = vec3(0.47, 0.42, 0.78);
    vec3 c3 = vec3(0.86, 0.36, 0.52); vec3 c4 = vec3(1.0, 0.55, 0.12); vec3 c5 = vec3(1.0, 0.93, 0.62);
    if (h < 0.18) return mix(c0, c1, h / 0.18);
    if (h < 0.4) return mix(c1, c2, (h - 0.18) / 0.22);
    if (h < 0.62) return mix(c2, c3, (h - 0.4) / 0.22);
    if (h < 0.8) return mix(c3, c4, (h - 0.62) / 0.18);
    return mix(c4, c5, clamp((h - 0.8) / 0.25, 0.0, 1.0)) * (1.0 + max(0.0, h - 1.0) * 1.5);
  }

  void main() {
    vec2 uv = vUv;
    float aspect = uRes.x / uRes.y;
    vec2 c = (uv - 0.5) * vec2(aspect, 1.0);
    float r = length(c);
    float rr = uScoped > 0.5 ? r / max(uScopeR, 1e-3) : 0.0;
    vec2 duv = uv;
    if (uScoped > 0.5) {
      duv = 0.5 + (uv - 0.5) * (1.0 - 0.07 * rr * rr);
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
        float dd = length(c - dc);
        if (seed > 0.35 && dd < size) duv += normalize(c - dc + 1e-5) * (1.0 - dd / size) * 0.012 * uRain;
      }
      if (uShimmer > 0.0) {
        float w = vnoise(vec2(uv.x * 60.0, uv.y * 30.0 - uTime * 3.0));
        duv += vec2(sin(uv.y * 140.0 + uTime * 7.0) * 0.0009, (w - 0.5) * 0.0016) * uShimmer * (1.0 - rr * 0.4);
      }
    }
    // bullet-cam radial motion blur (zoom blur toward the centre)
    vec3 speedBlur = vec3(0.0);
    if (uSpeed > 0.0) {
      vec2 dir = (uv - 0.5) * 0.05 * uSpeed * smoothstep(0.08, 0.6, r);
      for (int i = 0; i < 8; i++) speedBlur += texture2D(tDiffuse, duv - dir * float(i) / 7.0).rgb;
      speedBlur /= 8.0;
    }
    vec3 col;
    if (uVision < 0.5) {
      vec2 px = 1.0 / uRes;
      if (uScoped > 0.5) {
        vec2 off = (uv - 0.5) * (0.0025 + 0.012 * rr * rr);
        col = vec3(texture2D(tDiffuse, duv + off).r, texture2D(tDiffuse, duv).g, texture2D(tDiffuse, duv - off).b);
        float blurAmt = smoothstep(0.62, 0.98, rr);
        if (blurAmt > 0.01) {
          vec3 acc = vec3(0.0);
          for (int i = 0; i < 8; i++) {
            float a = float(i) * 0.785398;
            acc += texture2D(tDiffuse, duv + vec2(cos(a), sin(a)) * px * 3.5 * (1.0 + blurAmt * 2.0)).rgb;
          }
          col = mix(col, acc / 8.0, blurAmt * 0.85);
        }
      } else if (uSpeed > 0.0) {
        col = speedBlur;
      } else {
        // contrast-adaptive sharpening (AMD CAS-style, luma-limited)
        vec3 cc = texture2D(tDiffuse, duv).rgb;
        vec3 n = texture2D(tDiffuse, duv + vec2(0.0, px.y)).rgb;
        vec3 s = texture2D(tDiffuse, duv - vec2(0.0, px.y)).rgb;
        vec3 e = texture2D(tDiffuse, duv + vec2(px.x, 0.0)).rgb;
        vec3 w = texture2D(tDiffuse, duv - vec2(px.x, 0.0)).rgb;
        vec3 mn = min(cc, min(min(n, s), min(e, w)));
        vec3 mx = max(cc, max(max(n, s), max(e, w)));
        vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
        vec3 wgt = -amp * uSharpen * 0.2;
        col = max((cc + (n + s + e + w) * wgt) / (1.0 + 4.0 * wgt), vec3(0.0));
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
      // heat bloom: hot bodies glow through the optics
      float halo = 0.0;
      for (int i = 0; i < 8; i++) {
        float a = float(i) * 0.785398;
        halo += max(texture2D(tDiffuse, duv + vec2(cos(a), sin(a)) * px * 5.0).r - 0.62, 0.0);
      }
      h += (hash(floor(uv * uRes * 0.5) + uTime) - 0.5) * 0.03;
      col = thermalLUT(h) + vec3(1.0, 0.45, 0.12) * halo * 0.22;
      col *= 0.94 + 0.06 * sin(uTime * 2.0);
      col *= 0.92 + 0.08 * sin(uv.y * uRes.y * 0.9);
    } else {
      vec3 s = texture2D(tDiffuse, duv).rgb + texture2D(tBloom, uv).rgb * uBloom * 0.7;
      float l = dot(s, LUM) * uExposure * 7.0 + uFlash * 2.0;
      l = 1.0 - exp(-l * 1.6);
      l = pow(l, 0.85) * 1.08;
      l += (hash(uv * uRes + fract(uTime * 37.0) * 91.0) - 0.5) * 0.14;
      l *= 0.88 + 0.12 * sin(uv.y * uRes.y * 1.4 + uTime * 8.0);
      col = vec3(0.2, 1.0, 0.45) * l + vec3(0.012, 0.05, 0.025);
      col *= smoothstep(1.15, 0.45, r);
    }
    // outside the eyepiece: the world seen past the scope, out of focus
    if (uScoped > 0.5 && rr > 0.98) {
      vec3 acc = vec3(0.0);
      vec2 px = 1.0 / uRes;
      for (int i = 0; i < 12; i++) {
        float a = float(i) * 0.5236;
        acc += texture2D(tDiffuse, uv + vec2(cos(a), sin(a)) * px * 14.0).rgb;
        acc += texture2D(tDiffuse, uv + vec2(cos(a + 0.26), sin(a + 0.26)) * px * 28.0).rgb;
      }
      acc /= 24.0;
      vec3 outside;
      if (uVision < 0.5) outside = toSRGB(aces(acc * uExposure * 0.85));
      else if (uVision < 1.5) outside = mix(vec3(0.2, 0.12, 0.06), vec3(0.95, 0.62, 0.3), clamp(acc.r * 1.6, 0.0, 1.0));
      else outside = vec3(0.04, 0.25, 0.08) * clamp(dot(acc, LUM) * uExposure * 6.0, 0.0, 1.0);
      col = mix(col, outside, smoothstep(0.98, 1.03, rr));
    }
    if (uSpeed > 0.0) {
      float ang = atan(c.y, c.x);
      float streak = smoothstep(0.84, 1.0, vnoise(vec2(ang * 40.0, r * 3.0 - uTime * 12.0)));
      col += vec3(1.0, 0.95, 0.85) * streak * smoothstep(0.2, 0.75, r) * 0.25 * uSpeed;
    }
    if (uDamage > 0.0) {
      col = mix(col, vec3(dot(col, LUM)), uDamage * 0.6);
    }
    col += (hash(uv * uRes + fract(uTime) * 113.0) - 0.5) * uGrain;
    col *= mix(1.0, smoothstep(1.05, 0.35, r), uScoped > 0.5 ? 0.25 : 0.4);
    gl_FragColor = vec4(col, 1.0);
  }`;

export interface PostOpts {
  samples: number;
  /** half-resolution HDR bloom (muzzle flash, neon, sun, explosions) */
  bloom: boolean;
  /** screen-space ambient occlusion (half resolution) */
  ao: boolean;
  /** ray-marched fog banks (steps; 0 = analytic fog only) */
  fogSteps: number;
}

/** per-mission atmosphere: height fog + rolling fog banks */
export interface AtmosPreset {
  /** height-fog density at `base` (1/m) */
  density: number;
  falloff: number;
  base: number;
  /** horizon haze over the sky dome 0..1 */
  skyHaze: number;
  /** sun in-scatter strength */
  scatter: number;
  /** fog banks: optical depth multiplier (0 = off) */
  bank: number;
  bankScale: number;
  bankBase: number;
  bankTop: number;
  bankDist: number;
  bankWind: [number, number];
  bankColor: string;
  ao: number;
}

const brightFrag = /* glsl */ `
  uniform sampler2D tDiffuse; uniform float uThreshold; varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    gl_FragColor = vec4(min(c * smoothstep(uThreshold, uThreshold * 2.0, l), vec3(24.0)), 1.0);
  }`;

const blurFrag = /* glsl */ `
  uniform sampler2D tDiffuse; uniform vec2 uDir; varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tDiffuse, vUv).rgb * 0.227;
    c += (texture2D(tDiffuse, vUv + uDir * 1.385).rgb + texture2D(tDiffuse, vUv - uDir * 1.385).rgb) * 0.316;
    c += (texture2D(tDiffuse, vUv + uDir * 3.231).rgb + texture2D(tDiffuse, vUv - uDir * 3.231).rgb) * 0.07;
    gl_FragColor = vec4(c, 1.0);
  }`;

const shader = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
  new THREE.ShaderMaterial({ vertexShader: quadVert, fragmentShader, uniforms, depthTest: false, depthWrite: false });

export class PostFX {
  /** grade uniforms (kept as `material` for the engine) */
  readonly material: THREE.ShaderMaterial;
  readonly atmos: THREE.ShaderMaterial;
  private aoMat: THREE.ShaderMaterial;
  private bright: THREE.ShaderMaterial;
  private blur: THREE.ShaderMaterial;
  private quad = new FullScreenQuad();
  private rtScene: THREE.WebGLRenderTarget;
  private rtHDR: THREE.WebGLRenderTarget;
  private rtAO: THREE.WebGLRenderTarget;
  private rtA: THREE.WebGLRenderTarget;
  private rtB: THREE.WebGLRenderTarget;
  private bloomOn = false;
  private aoOn = false;
  private thermal = false;
  /** bloom strength per mission (moody port vs. bright desert) */
  bloomStrength = 0.55;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private world: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private overlay: THREE.Scene,
    private overlayCam: THREE.Camera,
    o: PostOpts,
  ) {
    const depthTexture = new THREE.DepthTexture(2, 2);
    depthTexture.type = THREE.UnsignedIntType;
    this.rtScene = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: o.samples, depthBuffer: true, depthTexture });
    this.rtHDR = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, samples: o.samples, depthBuffer: true });
    this.rtAO = new THREE.WebGLRenderTarget(2, 2, { type: THREE.UnsignedByteType, depthBuffer: false });
    const half = { type: THREE.HalfFloatType, depthBuffer: false };
    this.rtA = new THREE.WebGLRenderTarget(2, 2, half);
    this.rtB = new THREE.WebGLRenderTarget(2, 2, half);

    this.aoMat = shader(aoFrag, {
      tDepth: { value: depthTexture },
      uProjInv: { value: new THREE.Matrix4() },
      uRes: { value: new THREE.Vector2(2, 2) },
      uRadius: { value: 0.9 },
      uProjY: { value: 1 },
    });
    this.atmos = shader(atmosFrag, {
      tColor: { value: this.rtScene.texture },
      tDepth: { value: depthTexture },
      tAO: { value: this.rtAO.texture },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uRes: { value: new THREE.Vector2(2, 2) },
      uFogColor: { value: new THREE.Color("#8090a0") },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunCol: { value: new THREE.Color("#ffffff") },
      uScatter: { value: 0.6 },
      uHDensity: { value: 0 },
      uHFalloff: { value: 0.02 },
      uHBase: { value: 0 },
      uSkyHaze: { value: 0.5 },
      uBank: { value: 0 },
      uBankScale: { value: 0.01 },
      uBankBase: { value: 0 },
      uBankTop: { value: 30 },
      uBankDist: { value: 1500 },
      uBankWind: { value: new THREE.Vector2(0.01, 0) },
      uBankColor: { value: new THREE.Color("#9aa4ad") },
      uTime: { value: 0 },
      uAO: { value: 0 },
      uThermal: { value: 0 },
      uSteps: { value: 6 },
    });
    this.bright = shader(brightFrag, { tDiffuse: { value: null }, uThreshold: { value: 1.6 } });
    this.blur = shader(blurFrag, { tDiffuse: { value: null }, uDir: { value: new THREE.Vector2() } });
    this.material = shader(gradeFrag, {
      tDiffuse: { value: this.rtHDR.texture },
      tBloom: { value: this.rtA.texture },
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
      uSharpen: { value: 0.55 },
      uScopeR: { value: 0.47 },
      uRain: { value: 0 },
      uShimmer: { value: 0 },
      uSpeed: { value: 0 },
      uDamage: { value: 0 },
    });
    this.setEffects(o);
  }

  setEffects(o: PostOpts) {
    this.bloomOn = o.bloom;
    this.aoOn = o.ao;
    this.atmos.uniforms.uSteps.value = o.fogSteps;
    if (this.rtScene.samples !== o.samples) {
      this.rtScene.samples = o.samples;
      this.rtHDR.samples = o.samples;
      this.rtScene.dispose();
      this.rtHDR.dispose();
    }
    this.setVision(this.thermal);
  }

  setAtmos(a: AtmosPreset, fogColor: THREE.Color, sunDir: THREE.Vector3, sunColor: THREE.Color) {
    const u = this.atmos.uniforms;
    u.uHDensity.value = a.density;
    u.uHFalloff.value = a.falloff;
    u.uHBase.value = a.base;
    u.uSkyHaze.value = a.skyHaze;
    u.uScatter.value = a.scatter;
    u.uBank.value = a.bank;
    u.uBankScale.value = a.bankScale;
    u.uBankBase.value = a.bankBase;
    u.uBankTop.value = a.bankTop;
    u.uBankDist.value = a.bankDist;
    (u.uBankWind.value as THREE.Vector2).set(a.bankWind[0], a.bankWind[1]);
    (u.uBankColor.value as THREE.Color).set(a.bankColor);
    (u.uFogColor.value as THREE.Color).copy(fogColor);
    (u.uSunDir.value as THREE.Vector3).copy(sunDir).normalize();
    (u.uSunCol.value as THREE.Color).copy(sunColor);
    this.aoStrength = a.ao;
  }

  private aoStrength = 0.6;

  setSize(w: number, h: number) {
    this.rtScene.setSize(w, h);
    this.rtHDR.setSize(w, h);
    this.rtAO.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    this.rtA.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    this.rtB.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    (this.material.uniforms.uRes.value as THREE.Vector2).set(w, h);
    (this.atmos.uniforms.uRes.value as THREE.Vector2).set(w, h);
    (this.aoMat.uniforms.uRes.value as THREE.Vector2).set(w >> 1, h >> 1);
  }

  setVision(thermal: boolean) {
    this.thermal = thermal;
    const on = this.bloomOn && !thermal;
    this.material.uniforms.uBloom.value = on ? this.bloomStrength : 0;
    this.atmos.uniforms.uThermal.value = thermal ? 1 : 0;
  }

  private pass(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  render(_dt: number, withOverlay: boolean) {
    const r = this.renderer;
    const cam = this.camera;
    // 1 · world (HDR + depth)
    r.setRenderTarget(this.rtScene);
    r.render(this.world, cam);
    // 2 · ambient occlusion from depth
    const au = this.atmos.uniforms;
    (au.uProjInv.value as THREE.Matrix4).copy(cam.projectionMatrixInverse);
    (au.uCamWorld.value as THREE.Matrix4).copy(cam.matrixWorld);
    (au.uCamPos.value as THREE.Vector3).setFromMatrixPosition(cam.matrixWorld);
    au.uTime.value = this.material.uniforms.uTime.value;
    const aoActive = this.aoOn && !this.thermal && this.aoStrength > 0;
    au.uAO.value = aoActive ? this.aoStrength : 0;
    if (aoActive) {
      (this.aoMat.uniforms.uProjInv.value as THREE.Matrix4).copy(cam.projectionMatrixInverse);
      this.aoMat.uniforms.uProjY.value = cam.projectionMatrix.elements[5];
      this.pass(this.aoMat, this.rtAO);
    }
    // 3 · atmosphere composite → HDR target
    this.pass(this.atmos, this.rtHDR);
    // 4 · first-person weapon (own depth, after the fog)
    if (withOverlay) {
      const auto = r.autoClear;
      r.autoClear = false;
      r.setRenderTarget(this.rtHDR);
      r.clearDepth();
      r.render(this.overlay, this.overlayCam);
      r.autoClear = auto;
    }
    // 5 · bloom (bright pass + separable blur, half res)
    if (this.bloomOn && !this.thermal) {
      this.bright.uniforms.tDiffuse.value = this.rtHDR.texture;
      this.pass(this.bright, this.rtA);
      this.blur.uniforms.tDiffuse.value = this.rtA.texture;
      (this.blur.uniforms.uDir.value as THREE.Vector2).set(1.6 / this.rtA.width, 0);
      this.pass(this.blur, this.rtB);
      this.blur.uniforms.tDiffuse.value = this.rtB.texture;
      (this.blur.uniforms.uDir.value as THREE.Vector2).set(0, 1.6 / this.rtA.height);
      this.pass(this.blur, this.rtA);
    }
    // 6 · grade to screen
    this.pass(this.material, null);
  }

  dispose() {
    [this.rtScene, this.rtHDR, this.rtAO, this.rtA, this.rtB].forEach((t) => t.dispose());
    this.rtScene.depthTexture?.dispose();
    [this.material, this.atmos, this.aoMat, this.bright, this.blur].forEach((m) => m.dispose());
    this.quad.dispose();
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
  tangier: { shadow: "#3f8a96", high: "#f0b878", split: 0.4, sat: 0.9, contrast: 1.12, grain: 0.025 },
  // crisp, desaturated mountain thriller
  atlas: { shadow: "#7f93a3", high: "#efe7da", split: 0.26, sat: 0.8, contrast: 1.12, grain: 0.018 },
  // warm golden ochre
  merzouga: { shadow: "#9a6a3c", high: "#ffd28a", split: 0.42, sat: 1.1, contrast: 1.08, grain: 0.022 },
  // midnight blue + neon magenta/amber
  casablanca: { shadow: "#3b4a9a", high: "#ffb0d0", split: 0.36, sat: 1.05, contrast: 1.12, grain: 0.028 },
  // cold moonlit slate blue
  toubkal: { shadow: "#6f84b0", high: "#c9d6ee", split: 0.28, sat: 0.72, contrast: 1.04, grain: 0.03 },
  // Fes golden hour: zellige teal shadows, honey-gold highlights (CoD war-film grade)
  fes: { shadow: "#2f6f86", high: "#ffc77a", split: 0.42, sat: 1.06, contrast: 1.14, grain: 0.025 },
  // night raid: cold teal, sodium highlights
  tangier_raid: { shadow: "#3f7f8c", high: "#ffbd7a", split: 0.36, sat: 0.92, contrast: 1.12, grain: 0.03 },
};

/** per-mission atmosphere (height fog + fog banks + AO) */
export const ATMOS: Record<string, AtmosPreset> = {
  // harbour mist sliding over the black water
  tangier: { density: 0.0022, falloff: 0.05, base: 0, skyHaze: 0.45, scatter: 0.35, bank: 0.006, bankScale: 0.01, bankBase: -2, bankTop: 12, bankDist: 1200, bankWind: [0.012, 0.004], bankColor: "#24303c", ao: 0.75 },
  // clouds rolling through the valley below the sniper ledge
  atlas: { density: 0.00045, falloff: 0.006, base: 0, skyHaze: 0.35, scatter: 0.5, bank: 0.0022, bankScale: 0.0036, bankBase: 95, bankTop: 185, bankDist: 2600, bankWind: [0.006, 0.0015], bankColor: "#d6dade", ao: 0.65 },
  // sand-laden air, warm in-scatter toward the setting sun
  merzouga: { density: 0.004, falloff: 0.03, base: 0, skyHaze: 0.75, scatter: 1.1, bank: 0.01, bankScale: 0.006, bankBase: -2, bankTop: 22, bankDist: 1500, bankWind: [0.03, 0.01], bankColor: "#c48a52", ao: 0.6 },
  // storm haze over the rooftops
  casablanca: { density: 0.0014, falloff: 0.012, base: 0, skyHaze: 0.5, scatter: 0.3, bank: 0.003, bankScale: 0.006, bankBase: 0, bankTop: 26, bankDist: 1200, bankWind: [0.01, 0.006], bankColor: "#20263a", ao: 0.75 },
  // cold valley mist under the base
  toubkal: { density: 0.002, falloff: 0.03, base: -10, skyHaze: 0.4, scatter: 0.3, bank: 0.006, bankScale: 0.008, bankBase: -20, bankTop: 8, bankDist: 1200, bankWind: [0.008, 0.003], bankColor: "#0c1426", ao: 0.7 },
  // golden dust in the medina
  fes: { density: 0.003, falloff: 0.05, base: 0, skyHaze: 0.5, scatter: 0.9, bank: 0, bankScale: 0.01, bankBase: 0, bankTop: 6, bankDist: 400, bankWind: [0.01, 0.004], bankColor: "#d9b48a", ao: 0.8 },
  tangier_raid: { density: 0.004, falloff: 0.06, base: 0, skyHaze: 0.5, scatter: 0.4, bank: 0.012, bankScale: 0.014, bankBase: -2, bankTop: 10, bankDist: 600, bankWind: [0.012, 0.004], bankColor: "#232c3e", ao: 0.8 },
};

export function applyGrade(mat: THREE.ShaderMaterial, g: GradePreset) {
  (mat.uniforms.uShadowTint.value as THREE.Color).set(g.shadow);
  (mat.uniforms.uHighTint.value as THREE.Color).set(g.high);
  mat.uniforms.uSplit.value = g.split;
  mat.uniforms.uSat.value = g.sat;
  mat.uniforms.uContrast.value = g.contrast;
  mat.uniforms.uGrain.value = g.grain;
}
