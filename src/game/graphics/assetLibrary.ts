// Real-world CC0 assets (Poly Haven): HDRI skies/lighting per mission and
// photographic PBR texture sets (albedo + normal + roughness). Everything is
// async and upgrades materials in place, so the procedural fallbacks render
// instantly and the photoreal versions fade in when downloaded.

import * as THREE from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import type { MissionId } from "../types";

export type PbrName =
  | "aerial_sand"
  | "aerial_rocks_02"
  | "snow_02"
  | "asphalt_02"
  | "brushed_concrete"
  | "corrugated_iron_02"
  | "patterned_clay_plaster";

export interface HdriResult {
  texture: THREE.DataTexture;
  /** brightest direction above the horizon (sun / moon) */
  sunDir: THREE.Vector3;
  /** mean linear radiance of the horizon band */
  horizon: THREE.Color;
}

export async function loadHDRI(mission: MissionId, res: "1k" | "2k"): Promise<HdriResult | null> {
  try {
    const tex = await new HDRLoader().loadAsync(`/assets/hdri/${mission}_${res}.hdr`);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    const { width: w, height: h, data } = tex.image as { width: number; height: number; data: Uint16Array | Float32Array };
    const half = data instanceof Uint16Array;
    const px = (i: number) => (half ? THREE.DataUtils.fromHalfFloat(data[i] as number) : (data[i] as number));
    let best = -1;
    let bx = 0;
    let by = 0;
    const hor = new THREE.Color(0, 0, 0);
    let hn = 0;
    for (let y = 0; y < h / 2; y += 2) {
      const lat = (0.5 - (y + 0.5) / h) * Math.PI;
      for (let x = 0; x < w; x += 2) {
        const i = (y * w + x) * 4;
        const r = px(i);
        const g = px(i + 1);
        const b = px(i + 2);
        const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (l > best) {
          best = l;
          bx = x;
          by = y;
        }
        if (lat > 0.02 && lat < 0.2) {
          hor.r += r;
          hor.g += g;
          hor.b += b;
          hn++;
        }
      }
    }
    if (hn) hor.multiplyScalar(1 / hn);
    // equirect → direction (three.js convention: u = atan(z, x) / 2π + 0.5)
    const lat = (0.5 - (by + 0.5) / h) * Math.PI;
    const lon = ((bx + 0.5) / w - 0.5) * Math.PI * 2;
    const sunDir = new THREE.Vector3(Math.cos(lat) * Math.cos(lon), Math.sin(lat), Math.cos(lat) * Math.sin(lon)).normalize();
    return { texture: tex, sunDir, horizon: hor };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- PBR sets

interface PbrTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

const cache = new Map<PbrName, Promise<PbrTextures | null>>();
const loader = new THREE.TextureLoader();
let maxAniso = 8;

export function setMaxAnisotropy(a: number) {
  maxAniso = Math.max(1, Math.min(16, a));
}

function loadSet(name: PbrName): Promise<PbrTextures | null> {
  let p = cache.get(name);
  if (!p) {
    const base = `/assets/textures/${name}`;
    p = Promise.all([loader.loadAsync(`${base}/diff.jpg`), loader.loadAsync(`${base}/nor.jpg`), loader.loadAsync(`${base}/rough.jpg`)])
      .then(([map, normalMap, roughnessMap]) => {
        map.colorSpace = THREE.SRGBColorSpace;
        for (const t of [map, normalMap, roughnessMap]) {
          t.wrapS = t.wrapT = THREE.RepeatWrapping;
          t.anisotropy = maxAniso;
        }
        return { map, normalMap, roughnessMap };
      })
      .catch(() => null);
    cache.set(name, p);
  }
  return p;
}

export interface PbrOpts {
  /** texture repeats per existing UV unit */
  repeat?: number;
  normalScale?: number;
  /** keep the material's colour tint (instance colours, vertex colours) */
  tint?: string;
  roughness?: number;
}

/** upgrade a standard material in place when the photographic set arrives */
export function applyPBR(mat: THREE.MeshStandardMaterial, name: PbrName, o: PbrOpts = {}): Promise<boolean> {
  return loadSet(name).then((set) => {
    if (!set) return false;
    const rep = o.repeat ?? 1;
    const clone = (t: THREE.Texture) => {
      const c = t.clone();
      c.repeat.set(rep, rep);
      c.needsUpdate = true;
      return c;
    };
    mat.map = clone(set.map);
    mat.normalMap = clone(set.normalMap);
    mat.roughnessMap = clone(set.roughnessMap);
    mat.normalScale.setScalar(o.normalScale ?? 1);
    mat.roughness = o.roughness ?? 1;
    mat.bumpMap = null;
    if (o.tint) mat.color.set(o.tint);
    mat.needsUpdate = true;
    return true;
  });
}

/** secondary set used by slope blending (rock on steep snow slopes, etc.) */
export function loadPbrSet(name: PbrName) {
  return loadSet(name);
}

export function disposePbrCache() {
  cache.forEach((p) =>
    p.then((s) => {
      if (!s) return;
      s.map.dispose();
      s.normalMap.dispose();
      s.roughnessMap.dispose();
    }),
  );
  cache.clear();
}
