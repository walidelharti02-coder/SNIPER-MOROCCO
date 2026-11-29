// GLB asset pipeline: GLTFLoader + DRACOLoader, Box3 auto-scale, y = 0
// alignment, MeshPhysicalMaterial upgrade (gunmetal / polymer clearcoat) with
// thermal heat signatures. Missing files resolve to null so the procedural
// PBR fallbacks stay on screen — no errors, no blocking.

import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { RifleId } from "../types";
import { withHeat } from "../graphics/vision";

export const WEAPON_GLB: Record<RifleId, string> = {
  m24: "/models/weapons/atlas-m24.glb",
  ghost: "/models/weapons/ghost-v9.glb",
  sahara: "/models/weapons/sahara-50.glb",
};
export const GUARD_GLB = "/models/characters/guard.glb";

let loader: GLTFLoader | null = null;
let draco: DRACOLoader | null = null;

function getLoader() {
  if (!loader) {
    draco = new DRACOLoader().setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.7/");
    loader = new GLTFLoader().setDRACOLoader(draco);
  }
  return loader;
}

export interface LoadedModel {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  skinned: boolean;
}

export interface LoadOpts {
  /** scale so the largest dimension (or height) equals this, in metres */
  size: number;
  fit: "length" | "height";
  kind: "weapon" | "character";
  heat: number;
}

/** upgrade imported materials to clearcoated physical PBR + heat patch */
function upgrade(scene: THREE.Object3D, kind: LoadOpts["kind"], heat: number) {
  const cache = new Map<THREE.Material, THREE.Material>();
  scene.traverse((n) => {
    if (!(n instanceof THREE.Mesh)) return;
    n.castShadow = true;
    n.receiveShadow = kind === "character";
    const conv = (m: THREE.Material) => {
      const hit = cache.get(m);
      if (hit) return hit;
      const src = m as THREE.MeshStandardMaterial;
      const metal = kind === "weapon" && (src.metalness ?? 0) > 0.4;
      const p = new THREE.MeshPhysicalMaterial({
        map: src.map ?? null,
        normalMap: src.normalMap ?? null,
        roughnessMap: src.roughnessMap ?? null,
        metalnessMap: src.metalnessMap ?? null,
        color: src.color ?? new THREE.Color("#888"),
        metalness: kind === "weapon" ? (metal ? 0.92 : 0.08) : (src.metalness ?? 0),
        roughness: kind === "weapon" ? (metal ? 0.3 : 0.78) : (src.roughness ?? 0.8),
        clearcoat: kind === "weapon" ? (metal ? 0.35 : 0.15) : 0,
        clearcoatRoughness: 0.25,
        transparent: src.transparent,
        opacity: src.opacity,
      });
      withHeat(p, heat);
      cache.set(m, p);
      m.dispose();
      return p;
    };
    n.material = Array.isArray(n.material) ? n.material.map(conv) : conv(n.material);
  });
}

export async function loadGLB(path: string, o: LoadOpts): Promise<LoadedModel | null> {
  try {
    const head = await fetch(path, { method: "HEAD" });
    if (!head.ok || (head.headers.get("content-type") ?? "").includes("text/html")) return null;
    const gltf = await getLoader().loadAsync(path);
    const scene = gltf.scene;
    upgrade(scene, o.kind, o.heat);
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    const ref = o.fit === "height" ? size.y : Math.max(size.x, size.y, size.z);
    const s = ref > 0 ? o.size / ref : 1;
    scene.scale.multiplyScalar(s);
    box.setFromObject(scene);
    const c = box.getCenter(new THREE.Vector3());
    // y = 0 alignment (characters stand on the ground), centred on x/z
    scene.position.sub(new THREE.Vector3(c.x, o.kind === "character" ? box.min.y : c.y, c.z));
    const group = new THREE.Group();
    group.add(scene);
    let skinned = false;
    scene.traverse((n) => {
      if ((n as THREE.SkinnedMesh).isSkinnedMesh) skinned = true;
    });
    return { scene: group, animations: gltf.animations, skinned };
  } catch {
    return null;
  }
}

export function disposeModel(root: THREE.Object3D) {
  root.traverse((n) => {
    if (!(n instanceof THREE.Mesh)) return;
    n.geometry.dispose();
    (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.dispose());
  });
}
