// Heightfield terrain mesh (vertex-coloured by slope/height, tiled grain
// texture) + matching analytic height function for ballistics.

import * as THREE from "three";
import { withHeat } from "../graphics/vision";
import { applyPBR, loadPbrSet, type PbrName } from "../graphics/assetLibrary";

export interface TerrainOpts {
  size: number;
  segments: number;
  center?: THREE.Vector2;
  height: (x: number, z: number) => number;
  color: (x: number, z: number, h: number, slope: number) => THREE.Color;
  map: THREE.Texture;
  repeat: number;
  heat?: number;
  roughness?: number;
}

export function buildTerrain(o: TerrainOpts): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(o.size, o.size, o.segments, o.segments);
  geo.rotateX(-Math.PI / 2);
  const cx = o.center?.x ?? 0;
  const cz = o.center?.y ?? 0;
  geo.translate(cx, 0, cz);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const h = o.height(x, z);
    pos.setY(i, h);
    const e = 2;
    const slope = Math.hypot(o.height(x + e, z) - o.height(x - e, z), o.height(x, z + e) - o.height(x, z - e)) / (2 * e);
    o.color(x, z, h, slope).toArray(colors, i * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * o.repeat, uv.getY(i) * o.repeat);
  const base = new THREE.MeshStandardMaterial({ map: o.map, vertexColors: true, roughness: o.roughness ?? 0.95 });
  // slope blending: a second photographic set on steep faces (rock under snow…)
  const steep = { steepMap: { value: null as THREE.Texture | null }, uSteepOn: { value: 0 } };
  base.userData.steep = steep;
  base.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, steep);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vSteep;\nvarying vec2 vTerrXZ;")
      .replace("#include <beginnormal_vertex>", "#include <beginnormal_vertex>\nvSteep = 1.0 - objectNormal.y;\nvTerrXZ = position.xz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying float vSteep; varying vec2 vTerrXZ; uniform sampler2D steepMap; uniform float uSteepOn;
        float th(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        float tn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(th(i), th(i + vec2(1, 0)), f.x), mix(th(i + vec2(0, 1)), th(i + vec2(1, 1)), f.x), f.y); }`,
      )
      .replace(
        "#include <map_fragment>",
        `#ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D( map, vMapUv );
          // anti-tiling: blend in a 7x larger, offset sample of the same photo
          vec3 macroT = texture2D( map, vMapUv * 0.143 + vec2(0.37, 0.71) ).rgb;
          sampledDiffuseColor.rgb = mix(sampledDiffuseColor.rgb, sampledDiffuseColor.rgb * macroT * 2.1, 0.45);
          // multi-scale world-space colour variation: no two hillsides look alike
          float tv = tn(vTerrXZ * 0.0035) * 0.55 + tn(vTerrXZ * 0.017) * 0.3 + tn(vTerrXZ * 0.09) * 0.15;
          sampledDiffuseColor.rgb *= mix(vec3(0.72, 0.68, 0.62), vec3(1.15, 1.1, 1.02), tv);
          if (uSteepOn > 0.5) sampledDiffuseColor = mix(sampledDiffuseColor, texture2D(steepMap, vMapUv * 0.8), smoothstep(0.16, 0.4, vSteep));
          diffuseColor *= sampledDiffuseColor;
        #endif`,
      );
  };
  base.customProgramCacheKey = () => "terrain-slope-v2";
  const mat = withHeat(base, o.heat ?? 0.12);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = "terrain";
  return mesh;
}

/** swap the procedural ground for photographic PBR (+ optional steep-slope set) */
export function upgradeTerrain(
  mesh: THREE.Mesh,
  flat: PbrName,
  o: { steep?: PbrName; tint?: string; normalScale?: number; keepVertexColors?: boolean; repeat?: number } = {},
) {
  const mat = mesh.material as THREE.MeshStandardMaterial;
  void applyPBR(mat, flat, { tint: o.tint ?? "#ffffff", normalScale: o.normalScale ?? 1.2, repeat: o.repeat ?? 1 }).then((ok) => {
    if (!ok) return;
    if (!o.keepVertexColors) {
      mat.vertexColors = false;
      mat.needsUpdate = true;
    }
  });
  if (o.steep) {
    void loadPbrSet(o.steep).then((set) => {
      if (!set) return;
      const steep = mat.userData.steep as { steepMap: { value: THREE.Texture | null }; uSteepOn: { value: number } };
      steep.steepMap.value = set.map;
      steep.uSteepOn.value = 1;
    });
  }
}
