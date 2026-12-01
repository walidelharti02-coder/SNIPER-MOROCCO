// Terrain 2.0 — a polar heightfield centred on the sniper (centimetre-scale
// vertices under the rifle, kilometre-scale at the horizon: one draw call),
// baked cavity occlusion, and a three-way photographic splat shader:
//   A  gentle slopes (world-XZ mapped, anti-tiling, macro variation)
//   B  cliffs (bi-planar projection on steep faces — no stretching)
//   C  road / sniper ledge masks baked per vertex
// Normal maps are blended in tangent space; roughness per layer.

import * as THREE from "three";
import { loadPbrSet, type PbrName } from "../graphics/assetLibrary";
import { withHeat } from "../graphics/vision";

export interface SplatLayer {
  set: PbrName;
  /** metres per texture repeat */
  scale: number;
  tint: string;
  roughness: number;
}

export interface PolarTerrainOpts {
  center: THREE.Vector2;
  rMin: number;
  rMax: number;
  rings: number;
  segs: number;
  height: (x: number, z: number) => number;
  /** per-vertex [road, ledge] weights 0..1 */
  mask?: (x: number, z: number) => [number, number];
  layers: { flat: SplatLayer; steep: SplatLayer; path: SplatLayer };
  /** fallback colours until the photographs stream in */
  colors: { flat: string; steep: string; path: string };
  /** slope (1 - normal.y) where cliffs start / are fully rock */
  steep: [number, number];
  heat?: number;
}

export function buildPolarTerrain(o: PolarTerrainOpts): THREE.Mesh {
  const { rings, segs } = o;
  const n = 1 + rings * segs;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  const shade = new Float32Array(n);
  const mask = new Float32Array(n * 2);
  const h = o.height;
  const put = (i: number, x: number, z: number, spacing: number) => {
    const y = h(x, z);
    pos[i * 3] = x;
    pos[i * 3 + 1] = y;
    pos[i * 3 + 2] = z;
    uv[i * 2] = x;
    uv[i * 2 + 1] = z;
    const e = Math.max(0.25, spacing * 0.5);
    const nx = h(x - e, z) - h(x + e, z);
    const nz = h(x, z - e) - h(x, z + e);
    const l = Math.hypot(nx, 2 * e, nz);
    nor[i * 3] = nx / l;
    nor[i * 3 + 1] = (2 * e) / l;
    nor[i * 3 + 2] = nz / l;
    // cavity occlusion: creases and gullies darker, ridges brighter
    let cav = 0;
    for (const [d, w] of [
      [Math.max(2, spacing * 1.5), 0.05],
      [Math.max(14, spacing * 4), 0.012],
    ] as const) {
      const avg = (h(x + d, z) + h(x - d, z) + h(x, z + d) + h(x, z - d)) * 0.25;
      cav += (y - avg) * w;
    }
    shade[i] = THREE.MathUtils.clamp(0.92 + cav, 0.5, 1.12);
    const m = o.mask?.(x, z) ?? [0, 0];
    mask[i * 2] = m[0];
    mask[i * 2 + 1] = m[1];
  };
  put(0, o.center.x, o.center.y, o.rMin);
  const k = Math.pow(o.rMax / o.rMin, 1 / (rings - 1));
  for (let r = 0; r < rings; r++) {
    const rad = o.rMin * Math.pow(k, r);
    const spacing = Math.max(rad * (k - 1), (rad * Math.PI * 2) / segs);
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      put(1 + r * segs + s, o.center.x + Math.cos(a) * rad, o.center.y + Math.sin(a) * rad, spacing);
    }
  }
  const idx: number[] = [];
  for (let s = 0; s < segs; s++) idx.push(0, 1 + ((s + 1) % segs), 1 + s);
  for (let r = 0; r < rings - 1; r++)
    for (let s = 0; s < segs; s++) {
      const a = 1 + r * segs + s;
      const b = 1 + r * segs + ((s + 1) % segs);
      const c = a + segs;
      const d = b + segs;
      idx.push(a, b, c, b, d, c);
    }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("aShade", new THREE.BufferAttribute(shade, 1));
  geo.setAttribute("aMask", new THREE.BufferAttribute(mask, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();

  const L = o.layers;
  const u = {
    tB: { value: null as THREE.Texture | null },
    tBn: { value: null as THREE.Texture | null },
    tC: { value: null as THREE.Texture | null },
    tCn: { value: null as THREE.Texture | null },
    uReady: { value: new THREE.Vector3(0, 0, 0) },
    uScale: { value: new THREE.Vector3(L.flat.scale, L.steep.scale, L.path.scale) },
    uRough: { value: new THREE.Vector3(L.flat.roughness, L.steep.roughness, L.path.roughness) },
    uTintA: { value: new THREE.Color(L.flat.tint) },
    uTintB: { value: new THREE.Color(L.steep.tint) },
    uTintC: { value: new THREE.Color(L.path.tint) },
    uColA: { value: new THREE.Color(o.colors.flat) },
    uColB: { value: new THREE.Color(o.colors.steep) },
    uColC: { value: new THREE.Color(o.colors.path) },
    uSteep: { value: new THREE.Vector2(o.steep[0], o.steep[1]) },
  };
  const base = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 1, metalness: 0 });
  base.userData.splat = u;
  base.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
        attribute float aShade; attribute vec2 aMask;
        varying float vShade; varying vec2 vMask; varying vec3 vTW; varying vec3 vTN;`,
      )
      .replace(
        "#include <worldpos_vertex>",
        `#include <worldpos_vertex>
        vShade = aShade; vMask = aMask;
        vTW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTN = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform sampler2D tB; uniform sampler2D tBn; uniform sampler2D tC; uniform sampler2D tCn;
        uniform vec3 uReady; uniform vec3 uScale; uniform vec3 uRough;
        uniform vec3 uTintA; uniform vec3 uTintB; uniform vec3 uTintC;
        uniform vec3 uColA; uniform vec3 uColB; uniform vec3 uColC; uniform vec2 uSteep;
        varying float vShade; varying vec2 vMask; varying vec3 vTW; varying vec3 vTN;
        float tHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        float tNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(tHash(i), tHash(i + vec2(1, 0)), f.x), mix(tHash(i + vec2(0, 1)), tHash(i + vec2(1, 1)), f.x), f.y); }
        float wSteep; float wPath; vec2 uvA; vec2 uvB; vec2 uvC; float tDist;`,
      )
      .replace(
        "#include <map_fragment>",
        `{
          tDist = length(vTW - cameraPosition);
          float macro = tNoise(vTW.xz * 0.0045) * 0.55 + tNoise(vTW.xz * 0.021) * 0.3 + tNoise(vTW.xz * 0.11) * 0.15;
          float slope = 1.0 - clamp(vTN.y, 0.0, 1.0);
          wSteep = smoothstep(uSteep.x, uSteep.y, slope + (macro - 0.5) * 0.18);
          wPath = clamp(max(vMask.x, vMask.y * (1.0 - wSteep)), 0.0, 1.0);
          uvA = vTW.xz / uScale.x;
          vec3 an = abs(vTN);
          uvB = (an.x > an.z ? vTW.zy : vTW.xy) / uScale.y;
          if (an.y > 0.7) uvB = vTW.xz / uScale.y;
          uvC = vTW.xz / uScale.z;
          // distance-blended second octave kills visible tiling on far hills
          float farK = smoothstep(40.0, 420.0, tDist);
          vec3 cA = uColA;
          #ifdef USE_MAP
            if (uReady.x > 0.5) {
              vec3 a1 = texture2D(map, uvA).rgb;
              vec3 a2 = texture2D(map, uvA * 0.173 + vec2(0.31, 0.67)).rgb;
              cA = mix(a1, a2, 0.3 + farK * 0.45) * uTintA * 1.25;
            }
          #endif
          vec3 cB = uColB;
          if (uReady.y > 0.5) {
            vec3 b1 = texture2D(tB, uvB).rgb;
            vec3 b2 = texture2D(tB, uvB * 0.21 + vec2(0.53, 0.19)).rgb;
            cB = mix(b1, b2, 0.25 + farK * 0.5) * uTintB * 1.25;
          }
          vec3 cC = uColC;
          if (uReady.z > 0.5) cC = texture2D(tC, uvC).rgb * uTintC * 1.25;
          vec3 col = mix(cA, cB, wSteep);
          col = mix(col, cC, wPath);
          col *= mix(0.74, 1.16, macro) * vShade;
          diffuseColor.rgb *= col;
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `float roughnessFactor = roughness * mix(mix(uRough.x, uRough.y, wSteep), uRough.z, wPath);`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 nA = uReady.x > 0.5 ? texture2D(normalMap, uvA).xyz * 2.0 - 1.0 : vec3(0.0, 0.0, 1.0);
          vec3 nB = uReady.y > 0.5 ? texture2D(tBn, uvB).xyz * 2.0 - 1.0 : vec3(0.0, 0.0, 1.0);
          vec3 nC = uReady.z > 0.5 ? texture2D(tCn, uvC).xyz * 2.0 - 1.0 : vec3(0.0, 0.0, 1.0);
          vec3 mapN = mix(mix(nA, nB, wSteep), nC, wPath);
          mapN.xy *= normalScale * (1.0 - 0.6 * smoothstep(80.0, 900.0, tDist));
          normal = normalize(tbn * mapN);
        #endif`,
      );
  };
  base.customProgramCacheKey = () => "terrain2-splat-v1";
  const mat = withHeat(base, o.heat ?? 0.12);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  mesh.name = "terrain2";

  // stream the photographs in (procedural colours until then)
  const wrap = (t: THREE.Texture) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(1, 1);
    return t;
  };
  void loadPbrSet(L.flat.set).then((set) => {
    if (!set) return;
    base.map = wrap(set.map);
    base.normalMap = wrap(set.normalMap);
    base.normalScale.set(1.2, 1.2);
    base.needsUpdate = true;
    u.uReady.value.x = 1;
  });
  void loadPbrSet(L.steep.set).then((set) => {
    if (!set) return;
    u.tB.value = wrap(set.map);
    u.tBn.value = wrap(set.normalMap);
    u.uReady.value.y = 1;
  });
  void loadPbrSet(L.path.set).then((set) => {
    if (!set) return;
    u.tC.value = wrap(set.map);
    u.tCn.value = wrap(set.normalMap);
    u.uReady.value.z = 1;
  });
  return mesh;
}
