// Real-world CC0 assets (Poly Haven): HDRI skies/lighting per mission and
// photographic PBR texture sets (albedo + normal + roughness). Everything is
// async and upgrades materials in place, so the procedural fallbacks render
// instantly and the photoreal versions fade in when downloaded.

import * as THREE from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { MissionId } from "../types";

export type PbrName =
  | "aerial_sand"
  | "aerial_rocks_02"
  | "snow_02"
  | "asphalt_02"
  | "brushed_concrete"
  | "corrugated_iron_02"
  | "patterned_clay_plaster"
  // cinema pass (2K on Ultra)
  | "rocks_ground_02"
  | "dry_riverbed_rock"
  | "rocky_trail"
  | "cliff_side"
  | "gravel_road"
  | "container_side"
  | "worn_asphalt"
  | "white_stucco"
  | "worn_cracked_plaster"
  | "palm_tree_bark"
  | "sand_02"
  | "cobblestone_floor_08"
  | "rusty_metal_02";

/** sets that also ship diff_2k / nor_2k */
const HI_RES = new Set<PbrName>([
  "rocks_ground_02",
  "dry_riverbed_rock",
  "rocky_trail",
  "cliff_side",
  "gravel_road",
  "container_side",
  "worn_asphalt",
  "white_stucco",
  "worn_cracked_plaster",
  "palm_tree_bark",
  "sand_02",
  "cobblestone_floor_08",
  "rusty_metal_02",
]);
let texTier: "1k" | "2k" = "1k";
/** Ultra streams the 2K photographic maps; High / Medium use 1K */
export function setTextureTier(t: "1k" | "2k") {
  if (t !== texTier) cache.clear();
  texTier = t;
}

export interface HdriResult {
  texture: THREE.DataTexture;
  /** brightest direction above the horizon (sun / moon) */
  sunDir: THREE.Vector3;
  /** mean linear radiance of the horizon band */
  horizon: THREE.Color;
}

/** missions that share a sky with another chapter */
const HDRI_FILE: Partial<Record<MissionId, MissionId>> = { fes: "merzouga" };
const hdriUrl = (id: MissionId, res: "1k" | "2k") => `/assets/hdri/${HDRI_FILE[id] ?? id}_${res}.hdr`;

export async function loadHDRI(mission: MissionId, res: "1k" | "2k"): Promise<HdriResult | null> {
  try {
    const tex = await new HDRLoader().loadAsync(hdriUrl(mission, res));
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
    const hi = texTier === "2k" && HI_RES.has(name) ? "_2k" : "";
    p = Promise.all([loader.loadAsync(`${base}/diff${hi}.jpg`), loader.loadAsync(`${base}/nor${hi}.jpg`), loader.loadAsync(`${base}/rough.jpg`)])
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

// ---------------------------------------------------------------- CC0 props


export type PropName = "barrel_03" | "wooden_military_crate" | "concrete_road_barrier" | "namaqualand_boulder_02" | "portable_searchlight" | "rock_face_01" | "boulder_01" | "shrub_04";

export interface Prop {
  geometry: THREE.BufferGeometry;
  material: THREE.MeshStandardMaterial;
}

const gltf = new GLTFLoader();
const props = new Map<PropName, Promise<Prop | null>>();

/** decimated LOD glTF → one merged geometry + one PBR material (instancing-ready) */
export function loadProp(name: PropName): Promise<Prop | null> {
  let p = props.get(name);
  if (!p) {
    p = gltf
      .loadAsync(`/assets/models/${name}/lod.gltf`)
      .then((g) => {
        const geos: THREE.BufferGeometry[] = [];
        let material: THREE.MeshStandardMaterial | null = null;
        g.scene.updateMatrixWorld(true);
        g.scene.traverse((n) => {
          if (!(n instanceof THREE.Mesh)) return;
          const m = (Array.isArray(n.material) ? n.material[0] : n.material) as THREE.MeshStandardMaterial;
          if (m.transparent || /glass/i.test(m.name)) return;
          material ??= m;
          const geo = (n.geometry.index ? n.geometry.toNonIndexed() : n.geometry.clone()).applyMatrix4(n.matrixWorld);
          for (const k of Object.keys(geo.attributes)) if (!["position", "normal", "uv"].includes(k)) geo.deleteAttribute(k);
          geos.push(geo);
        });
        const geometry = geos.length ? mergeGeometries(geos, false) : null;
        geos.forEach((x) => x.dispose());
        if (!geometry || !material) return null;
        const mat = material as THREE.MeshStandardMaterial;
        for (const t of [mat.map, mat.normalMap, mat.roughnessMap, mat.metalnessMap, mat.aoMap]) if (t) t.anisotropy = maxAniso;
        return { geometry, material: mat };
      })
      .catch((e) => {
        console.warn("prop load failed", name, e);
        return null;
      });
    props.set(name, p);
  }
  return p;
}

/**
 * Swap an InstancedMesh's primitive placeholder for a real CC0 prop: the prop
 * is scaled uniformly to the placeholder's height, centred on it, and keeps
 * every instance transform — still exactly one draw call.
 */
export function upgradeInstanced(
  mesh: THREE.InstancedMesh,
  name: PropName,
  o: { tint?: string; heat?: (m: THREE.MeshStandardMaterial) => THREE.Material; fit?: "height" | "max"; rotateY?: number } = {},
) {
  void loadProp(name).then((prop) => {
    if (!prop) return;
    const ph = mesh.geometry;
    ph.computeBoundingBox();
    const target = ph.boundingBox!.clone();
    const geo = prop.geometry.clone();
    if (o.rotateY) geo.rotateY(o.rotateY);
    geo.computeBoundingBox();
    const src = geo.boundingBox!;
    const ts = target.getSize(new THREE.Vector3());
    const ss = src.getSize(new THREE.Vector3());
    const s = o.fit === "max" ? Math.max(ts.x, ts.y, ts.z) / Math.max(ss.x, ss.y, ss.z) : ts.y / Math.max(1e-6, ss.y);
    const sc = src.getCenter(new THREE.Vector3());
    const tc = target.getCenter(new THREE.Vector3());
    geo.translate(-sc.x, -src.min.y, -sc.z).scale(s, s, s).translate(tc.x, target.min.y, tc.z);
    geo.computeBoundingSphere();
    const mat = prop.material.clone();
    if (o.tint) mat.color.set(o.tint);
    mesh.geometry = geo;
    mesh.material = o.heat ? o.heat(mat) : mat;
    ph.dispose();
  });
}

// ---------------------------------------------------------------- prefetch

const MISSION_TEXTURES: Record<MissionId, PbrName[]> = {
  tangier: ["worn_asphalt", "brushed_concrete", "container_side", "rusty_metal_02"],
  atlas: ["rocks_ground_02", "dry_riverbed_rock", "gravel_road", "cliff_side"],
  merzouga: ["sand_02", "patterned_clay_plaster", "palm_tree_bark"],
  casablanca: ["asphalt_02", "brushed_concrete"],
  toubkal: ["snow_02", "aerial_rocks_02", "brushed_concrete"],
  fes: ["patterned_clay_plaster", "aerial_rocks_02"],
  tangier_raid: ["worn_asphalt", "brushed_concrete", "container_side", "rusty_metal_02"],
};

const MISSION_PROPS: Record<MissionId, PropName[]> = {
  tangier: ["barrel_03", "wooden_military_crate", "concrete_road_barrier"],
  atlas: ["namaqualand_boulder_02", "rock_face_01", "boulder_01", "shrub_04"],
  merzouga: ["barrel_03", "namaqualand_boulder_02", "shrub_04"],
  casablanca: ["concrete_road_barrier"],
  toubkal: ["barrel_03", "wooden_military_crate", "concrete_road_barrier", "namaqualand_boulder_02", "portable_searchlight"],
  fes: ["barrel_03", "wooden_military_crate"],
  tangier_raid: ["barrel_03", "wooden_military_crate", "concrete_road_barrier"],
};

function propFiles(name: PropName): string[] {
  const tex = (k: string) => `/assets/models/${name}/textures/${name === "namaqualand_boulder_02" ? "namaqualand_boulder_02" : name}_${k}_1k.jpg`;
  return [`/assets/models/${name}/lod.gltf`, `/assets/models/${name}/lod.bin`, tex("diff"), tex("nor_gl"), tex("arm")];
}

/** every file one mission needs — downloaded on demand, never at menu load */
export function missionManifest(id: MissionId, res: "1k" | "2k", hiTex = false): string[] {
  const urls = [hdriUrl(id, res)];
  for (const t of MISSION_TEXTURES[id]) {
    const hi = hiTex && HI_RES.has(t) ? "_2k" : "";
    urls.push(`/assets/textures/${t}/diff${hi}.jpg`, `/assets/textures/${t}/nor${hi}.jpg`, `/assets/textures/${t}/rough.jpg`);
  }
  for (const p of MISSION_PROPS[id]) urls.push(...propFiles(p));
  if (id === "tangier" || id === "tangier_raid") urls.push("/assets/water/waternormals.jpg");
  return urls;
}


/**
 * Warm the HTTP cache for a mission while the player reads the briefing.
 * Streams each file to report byte-accurate progress (0…1). Never throws.
 */
export async function prefetchMission(id: MissionId, res: "1k" | "2k", onProgress: (p: number) => void, signal?: AbortSignal, hiTex = false): Promise<void> {
  const urls = missionManifest(id, res, hiTex);
  const sizes = new Map<string, number>();
  const loaded = new Map<string, number>();
  const report = () => {
    const total = urls.reduce((a, u) => a + (sizes.get(u) ?? 400_000), 0);
    const done = urls.reduce((a, u) => a + (loaded.get(u) ?? 0), 0);
    onProgress(Math.min(1, done / Math.max(1, total)));
  };
  await Promise.all(
    urls.map(async (u) => {
      try {
        const res2 = await fetch(u, { signal });
        const len = Number(res2.headers.get("content-length") ?? 0);
        if (len) sizes.set(u, len);
        const reader = res2.body?.getReader();
        if (!reader) {
          await res2.arrayBuffer();
          loaded.set(u, sizes.get(u) ?? 400_000);
        } else {
          let got = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.byteLength;
            loaded.set(u, got);
            report();
          }
          sizes.set(u, Math.max(got, sizes.get(u) ?? 0));
          loaded.set(u, got);
        }
      } catch {
        loaded.set(u, sizes.get(u) ?? 400_000);
      }
      report();
    }),
  );
  onProgress(1);
}
