// Heightfield terrain mesh (vertex-coloured by slope/height, tiled grain
// texture) + matching analytic height function for ballistics.

import * as THREE from "three";
import { withHeat } from "../graphics/vision";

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
  const mat = withHeat(new THREE.MeshStandardMaterial({ map: o.map, vertexColors: true, roughness: o.roughness ?? 0.95 }), o.heat ?? 0.12);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = "terrain";
  return mesh;
}
