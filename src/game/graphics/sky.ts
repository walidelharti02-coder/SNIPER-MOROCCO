// Gradient sky dome with sun/moon glow & stars, sky-derived PMREM reflections,
// key light with shadows focused on the active target zone, hemisphere fill.

import * as THREE from "three";
import type { SkyPreset } from "../missions/missions";
import { VISION_UNIFORMS } from "./vision";
import type { HdriResult } from "./assetLibrary";

const skyVert = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = p.xyww;
  }`;

const skyFrag = /* glsl */ `
  uniform vec3 top; uniform vec3 horizon; uniform vec3 ground; uniform vec3 sunColor;
  uniform vec3 sunDir; uniform float sunSize; uniform float stars; uniform float uVision;
  varying vec3 vDir;
  float h3(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
  void main() {
    vec3 d = normalize(vDir);
    float y = d.y;
    vec3 col = y > 0.0 ? mix(horizon, top, pow(clamp(y, 0.0, 1.0), 0.55)) : mix(horizon, ground, pow(clamp(-y, 0.0, 1.0), 0.4));
    float s = max(dot(d, normalize(sunDir)), 0.0);
    col += sunColor * (pow(s, 8.0) * 0.35 + pow(s, 64.0) * 0.8 + smoothstep(1.0 - sunSize, 1.0, s) * 6.0);
    if (stars > 0.0 && y > 0.05) {
      vec3 g = floor(d * 420.0);
      float st = step(0.9965, h3(g));
      col += vec3(st * stars * (0.6 + 0.4 * h3(g + 3.1)));
    }
    if (uVision > 0.5 && uVision < 1.5) col = vec3(0.015);
    gl_FragColor = vec4(col, 1.0);
  }`;

export interface SkyRig {
  dome: THREE.Mesh;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  sunDir: THREE.Vector3;
  envTexture: THREE.Texture;
  setFocus: (p: THREE.Vector3, radius: number) => void;
  setShadowQuality: (size: number, enabled: boolean) => void;
  flash: (k: number) => void;
  /** swap the gradient dome for a real HDRI sky + image-based lighting */
  useHDRI: (h: HdriResult, o: { matchSun: boolean; background: number; environment: number }) => void;
  /** thermal optics see no sky radiance */
  setBackgroundVisible: (on: boolean) => void;
  dispose: () => void;
}

export function createSky(renderer: THREE.WebGLRenderer, scene: THREE.Scene, preset: SkyPreset): SkyRig {
  const sunDir = new THREE.Vector3().setFromSphericalCoords(
    1,
    THREE.MathUtils.degToRad(90 - preset.sunElevation),
    THREE.MathUtils.degToRad(preset.sunAzimuth),
  );
  const uniforms = {
    top: { value: new THREE.Color(preset.top) },
    horizon: { value: new THREE.Color(preset.horizon) },
    ground: { value: new THREE.Color(preset.ground) },
    sunColor: { value: new THREE.Color(preset.sun) },
    sunDir: { value: sunDir },
    sunSize: { value: preset.stars > 0 ? 0.0004 : 0.0007 },
    stars: { value: preset.stars },
    uVision: VISION_UNIFORMS.uVision,
  };
  const mat = new THREE.ShaderMaterial({ vertexShader: skyVert, fragmentShader: skyFrag, uniforms, side: THREE.BackSide, depthWrite: false, fog: false });
  const geo = new THREE.SphereGeometry(1, 32, 16);
  const dome = new THREE.Mesh(geo, mat);
  dome.scale.setScalar(5000);
  dome.frustumCulled = false;
  dome.renderOrder = -10;
  scene.add(dome);

  // reflections: PMREM of the same sky (without stars/sun disk hotspot)
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envMat = mat.clone();
  envMat.uniforms.stars = { value: 0 };
  envMat.uniforms.uVision = { value: 0 };
  envScene.add(new THREE.Mesh(geo, envMat));
  const envRT = pmrem.fromScene(envScene, 0.02);
  scene.environment = envRT.texture;
  scene.environmentIntensity = preset.ambient;

  const sun = new THREE.DirectionalLight(preset.sun, preset.sunIntensity);
  sun.castShadow = true;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.05;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(preset.horizon, preset.ground, preset.ambient * 0.9);
  scene.add(hemi);

  const base = preset.sunIntensity;
  let hdriRT: THREE.WebGLRenderTarget | null = null;
  let hdriTex: THREE.Texture | null = null;
  const lastFocus = { p: new THREE.Vector3(), r: 100 };
  const rig: SkyRig = {
    dome,
    sun,
    hemi,
    sunDir,
    envTexture: envRT.texture,
    setFocus: (p, radius) => {
      lastFocus.p.copy(p);
      lastFocus.r = radius;
      // tight shadow frustum over the target zone, snapped to whole shadow
      // texels in light space so edges never shimmer
      const axis = sunDir.clone().setY(Math.max(0.25, sunDir.y)).normalize();
      const right = new THREE.Vector3(axis.z, 0, -axis.x).normalize();
      const up = new THREE.Vector3().crossVectors(axis, right);
      const texel = (radius * 2) / Math.max(256, sun.shadow.mapSize.x);
      const h = p.dot(right);
      const v = p.dot(up);
      const snapped = p.clone().addScaledVector(right, Math.round(h / texel) * texel - h).addScaledVector(up, Math.round(v / texel) * texel - v);
      sun.target.position.copy(snapped);
      sun.position.copy(snapped).addScaledVector(axis, 600);
      const c = sun.shadow.camera;
      c.left = -radius;
      c.right = radius;
      c.top = radius;
      c.bottom = -radius;
      c.near = 50;
      c.far = 1400;
      c.updateProjectionMatrix();
    },
    setShadowQuality: (size, enabled) => {
      sun.castShadow = enabled;
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
    },
    flash: (k) => {
      sun.intensity = base + k * 6;
      hemi.intensity = preset.ambient * 0.9 + k * 2.5;
    },
    useHDRI: (h, o) => {
      hdriTex = h.texture;
      scene.background = h.texture;
      scene.backgroundIntensity = o.background;
      hdriRT = pmrem.fromEquirectangular(h.texture);
      scene.environment = hdriRT.texture;
      scene.environmentIntensity = o.environment;
      rig.envTexture = hdriRT.texture;
      dome.visible = false;
      if (o.matchSun && h.sunDir.y > 0.02) {
        sunDir.copy(h.sunDir);
        rig.setFocus(lastFocus.p, lastFocus.r);
      }
    },
    setBackgroundVisible: (on) => {
      if (!hdriTex) {
        dome.visible = true;
        return;
      }
      scene.background = on ? hdriTex : null;
    },
    dispose: () => {
      hdriRT?.dispose();
      hdriTex?.dispose();
      envRT.dispose();
      pmrem.dispose();
      geo.dispose();
      mat.dispose();
      envMat.dispose();
    },
  };
  return rig;
}
