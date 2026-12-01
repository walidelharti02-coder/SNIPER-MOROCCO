// Detailed procedural vehicles (merged per material → ~8 draw calls each):
//   truck      bonneted 6x6 military cargo truck with canvas cover
//   mrap       angular armoured 4x4 with V-hull and roof MG ring
//   technical  Land-Cruiser style pickup with a pintle-mounted DShK
//   car        executive saloon (VIP convoy)
//   boat       smuggler RIB / speedboat with outboard
// +z is forward, y = 0 is the ground. Each builder also declares the
// ballistic hit zones (engine / body boxes, tyre centres).

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { VISION_UNIFORMS } from "../graphics/vision";
import type { MergeBuilder } from "./structures";

export interface VehicleShape {
  boxes: { part: "engine" | "body"; c: THREE.Vector3; h: THREE.Vector3 }[];
  tires: THREE.Vector3[];
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

function rbox(mb: MergeBuilder, key: string, w: number, h: number, d: number, x: number, y: number, z: number, r = 0.08, rx = 0, ry = 0, rz = 0) {
  const g = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  mb.add(key, g);
}

function box(mb: MergeBuilder, key: string, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  mb.add(key, g);
}

function cyl(mb: MergeBuilder, key: string, r: number, len: number, x: number, y: number, z: number, axis: "x" | "y" | "z", seg = 14, r2 = r) {
  const g = new THREE.CylinderGeometry(r, r2, len, seg);
  if (axis === "x") g.rotateZ(Math.PI / 2);
  if (axis === "z") g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  mb.add(key, g);
}

/** off-road tyre with chunky tread blocks + steel hub and lug nuts */
function wheel(mb: MergeBuilder, s: VehicleShape, x: number, z: number, r: number, w: number, hubKey = "dark") {
  const g = new THREE.CylinderGeometry(r, r, w, 36, 3);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const px = p.getX(i);
    const py = p.getY(i);
    const pz = p.getZ(i);
    const rr = Math.hypot(px, pz);
    if (rr < r * 0.98) continue;
    const a = Math.atan2(pz, px);
    // tread lugs + rounded shoulders
    const lug = Math.sin(a * 18 + (py > 0 ? 0.6 : 0)) > 0.1 ? 1 : 0.955;
    const shoulder = 1 - Math.pow(Math.abs(py) / (w / 2), 4) * 0.06;
    const k = lug * shoulder;
    p.setX(i, px * k);
    p.setZ(i, pz * k);
  }
  g.computeVertexNormals();
  g.rotateZ(Math.PI / 2).translate(x, r, z);
  mb.add("tire", g);
  const side = Math.sign(x) || 1;
  cyl(mb, hubKey, r * 0.58, 0.06, x + side * (w / 2 - 0.01), r, z, "x", 20);
  cyl(mb, "metal", r * 0.2, 0.08, x + side * (w / 2 + 0.02), r, z, "x", 12);
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    cyl(mb, "metal", r * 0.035, 0.05, x + side * (w / 2 + 0.03), r + Math.sin(a) * r * 0.34, z + Math.cos(a) * r * 0.34, "x", 6);
  }
  s.tires.push(v(x, r, z));
}

/** half-tube wheel arch */
function arch(mb: MergeBuilder, key: string, x: number, z: number, r: number, w: number, y: number) {
  const g = new THREE.CylinderGeometry(r, r, w, 20, 1, true, -Math.PI / 2, Math.PI);
  g.rotateZ(Math.PI / 2).translate(x, y, z);
  mb.add(key, g);
}

function headlight(mb: MergeBuilder, x: number, y: number, z: number, r = 0.12) {
  cyl(mb, "dark", r * 1.25, 0.08, x, y, z - 0.02, "z", 16);
  cyl(mb, "light", r, 0.05, x, y, z + 0.02, "z", 16);
}

export function buildTruck(mb: MergeBuilder): VehicleShape {
  const s: VehicleShape = { boxes: [], tires: [] };
  // chassis + bumper
  box(mb, "dark", 1.0, 0.32, 7.6, 0, 0.98, -0.2);
  rbox(mb, "dark", 2.55, 0.32, 0.32, 0, 0.88, 4.02, 0.06);
  box(mb, "metal", 0.6, 0.18, 0.2, 0, 0.88, 4.2); // winch
  // bonnet + grille + lamps
  rbox(mb, "paint", 2.05, 1.0, 1.45, 0, 1.62, 3.33, 0.14);
  box(mb, "dark", 1.62, 0.72, 0.06, 0, 1.56, 4.06);
  for (let k = 0; k < 7; k++) box(mb, "metal", 1.5, 0.035, 0.05, 0, 1.28 + k * 0.09, 4.09);
  headlight(mb, 0.82, 1.32, 4.08);
  headlight(mb, -0.82, 1.32, 4.08);
  // front wings / arches
  for (const sx of [-1, 1]) {
    arch(mb, "paint", sx * 1.08, 3.1, 0.72, 0.5, 0.62);
    rbox(mb, "paint", 0.5, 0.1, 1.3, sx * 1.08, 1.32, 3.15, 0.04);
  }
  // cab
  rbox(mb, "paint", 2.42, 1.62, 1.95, 0, 2.25, 1.78, 0.16);
  rbox(mb, "paint", 2.32, 0.14, 1.85, 0, 3.1, 1.75, 0.06);
  box(mb, "glass", 2.08, 0.72, 0.05, 0, 2.6, 2.75, -0.14);
  box(mb, "dark", 0.06, 0.74, 0.07, 0, 2.6, 2.77, -0.14);
  for (const sx of [-1, 1]) {
    box(mb, "glass", 0.04, 0.6, 0.92, sx * 1.215, 2.62, 1.92);
    box(mb, "dark", 0.03, 1.05, 0.03, sx * 1.22, 2.05, 1.4); // door seam
    box(mb, "dark", 0.04, 0.05, 0.22, sx * 1.23, 2.12, 1.55); // handle
    box(mb, "dark", 0.5, 0.06, 0.32, sx * 1.12, 1.18, 2.1); // step
    cyl(mb, "dark", 0.02, 0.42, sx * 1.36, 2.62, 2.55, "x", 6);
    rbox(mb, "dark", 0.07, 0.38, 0.22, sx * 1.58, 2.55, 2.55, 0.02);
  }
  // roof hatch + antenna
  cyl(mb, "dark", 0.32, 0.1, 0.45, 3.22, 1.6, "y", 18);
  cyl(mb, "dark", 0.012, 2.2, -1.05, 4.2, 1.0, "y", 5);
  // exhaust stack, fuel tank, battery box
  cyl(mb, "metal", 0.075, 1.7, 1.18, 2.55, 0.72, "y", 10);
  cyl(mb, "dark", 0.09, 0.14, 1.18, 3.42, 0.72, "y", 10);
  cyl(mb, "metal", 0.32, 1.1, -1.08, 1.12, 0.6, "z", 18);
  box(mb, "dark", 0.5, 0.45, 0.6, 1.05, 1.12, -0.3);
  // spare wheel behind cab
  cyl(mb, "tire", 0.55, 0.36, 0, 2.15, 0.55, "z", 24);
  cyl(mb, "dark", 0.3, 0.38, 0, 2.15, 0.55, "z", 16);
  // cargo bed
  box(mb, "dark", 2.48, 0.16, 4.75, 0, 1.42, -1.75);
  for (const sx of [-1, 1]) {
    box(mb, "paint", 0.07, 0.55, 4.75, sx * 1.2, 1.78, -1.75);
    for (let k = 0; k < 5; k++) box(mb, "dark", 0.09, 0.55, 0.06, sx * 1.21, 1.78, -3.9 + k * 1.05);
  }
  box(mb, "paint", 2.48, 0.55, 0.07, 0, 1.78, -4.12);
  // canvas tilt with hoops
  for (const sx of [-1, 1]) box(mb, "canvas", 0.05, 1.2, 4.62, sx * 1.22, 2.62, -1.75);
  const top = new THREE.CylinderGeometry(1.23, 1.23, 4.62, 22, 1, true, -Math.PI / 2, Math.PI);
  top.rotateX(Math.PI / 2).rotateZ(Math.PI).scale(1, 0.42, 1).translate(0, 3.2, -1.75);
  mb.add("canvas", top);
  for (let k = 0; k < 5; k++) {
    const hoop = new THREE.TorusGeometry(1.235, 0.03, 4, 18, Math.PI);
    hoop.scale(1, 0.42, 1).translate(0, 3.2, -3.95 + k * 1.1);
    mb.add("canvas2", hoop);
  }
  box(mb, "canvas2", 2.42, 1.15, 0.04, 0, 2.62, -4.05);
  // rear lights + mudflaps
  for (const sx of [-1, 1]) {
    box(mb, "tail", 0.22, 0.12, 0.05, sx * 1.0, 1.22, -4.14);
    box(mb, "dark", 0.42, 0.45, 0.03, sx * 1.05, 0.62, -3.35);
  }
  // wheels: front + rear tandem
  for (const z of [3.1, -1.3, -2.65]) for (const sx of [-1, 1]) wheel(mb, s, sx * 1.07, z, 0.6, 0.44);
  s.boxes.push({ part: "engine", c: v(0, 1.6, 3.35), h: v(1.05, 0.55, 0.78) });
  s.boxes.push({ part: "body", c: v(0, 2.2, -0.45), h: v(1.26, 1.25, 3.7) });
  return s;
}

export function buildMRAP(mb: MergeBuilder): VehicleShape {
  const s: VehicleShape = { boxes: [], tires: [] };
  // V-hull + armoured body
  box(mb, "dark", 1.4, 0.5, 5.6, 0, 0.92, 0);
  for (const sx of [-1, 1]) box(mb, "paint", 0.08, 0.7, 5.4, sx * 0.95, 0.95, 0, 0, 0, sx * 0.55);
  rbox(mb, "paint", 2.5, 1.55, 4.9, 0, 2.0, -0.35, 0.1);
  // sloped engine deck + grille armour
  rbox(mb, "paint", 2.4, 0.95, 1.6, 0, 1.72, 2.75, 0.1, 0.14);
  box(mb, "dark", 1.9, 0.55, 0.06, 0, 1.55, 3.56);
  for (let k = 0; k < 6; k++) box(mb, "metal", 0.05, 0.5, 0.08, -0.75 + k * 0.3, 1.55, 3.6);
  rbox(mb, "dark", 2.6, 0.35, 0.35, 0, 0.95, 3.62, 0.05);
  for (const sx of [-1, 1]) {
    headlight(mb, sx * 0.95, 1.95, 3.5, 0.1);
    box(mb, "dark", 0.3, 0.3, 0.04, sx * 0.95, 1.95, 3.58); // lamp cage
  }
  // armoured glass: split windscreen + slit side windows
  for (const sx of [-1, 1]) {
    box(mb, "glass", 1.0, 0.62, 0.06, sx * 0.55, 2.42, 2.12, -0.32);
    for (let k = 0; k < 3; k++) box(mb, "glass", 0.05, 0.42, 0.62, sx * 1.26, 2.4, 1.3 - k * 1.25);
    for (let k = 0; k < 3; k++) box(mb, "dark", 0.04, 1.2, 0.04, sx * 1.27, 1.95, 0.7 - k * 1.25);
    box(mb, "dark", 0.45, 0.08, 0.5, sx * 1.3, 1.1, 1.2); // step
  }
  // roof ring, gunner shield, MG
  cyl(mb, "paint", 0.58, 0.24, 0, 2.9, -0.3, "y", 20);
  box(mb, "paint", 1.1, 0.55, 0.06, 0, 3.28, 0.15, -0.1);
  for (const sx of [-1, 1]) box(mb, "paint", 0.06, 0.5, 0.5, sx * 0.55, 3.26, -0.05, 0, sx * 0.4, 0);
  box(mb, "dark", 0.14, 0.18, 0.8, 0, 3.22, -0.2);
  cyl(mb, "dark", 0.03, 1.1, 0, 3.24, 0.65, "z", 8);
  cyl(mb, "dark", 0.012, 2.6, -1.05, 4.0, -2.3, "y", 5);
  cyl(mb, "dark", 0.012, 2.6, 1.05, 4.0, -2.3, "y", 5);
  // rear door + spare
  box(mb, "dark", 1.2, 1.3, 0.04, 0, 2.0, -2.82);
  cyl(mb, "tire", 0.55, 0.36, 0, 2.05, -3.05, "z", 24);
  for (const sx of [-1, 1]) box(mb, "tail", 0.18, 0.12, 0.05, sx * 1.05, 1.35, -2.83);
  for (const z of [1.95, -1.95])
    for (const sx of [-1, 1]) {
      wheel(mb, s, sx * 1.12, z, 0.62, 0.46);
      arch(mb, "paint", sx * 1.12, z, 0.74, 0.52, 0.66);
    }
  s.boxes.push({ part: "engine", c: v(0, 1.7, 2.75), h: v(1.15, 0.5, 0.8) });
  s.boxes.push({ part: "body", c: v(0, 2.0, -0.5), h: v(1.26, 1.1, 2.6) });
  return s;
}

export function buildTechnical(mb: MergeBuilder): VehicleShape {
  const s: VehicleShape = { boxes: [], tires: [] };
  box(mb, "dark", 0.9, 0.22, 4.8, 0, 0.62, 0);
  rbox(mb, "paint", 1.88, 0.62, 4.9, 0, 0.95, 0.05, 0.14);
  rbox(mb, "paint", 1.84, 0.34, 1.45, 0, 1.38, 1.78, 0.12);
  rbox(mb, "paint", 1.84, 0.82, 1.55, 0, 1.62, 0.32, 0.14);
  box(mb, "glass", 1.62, 0.55, 0.05, 0, 1.72, 1.13, -0.42);
  for (const sx of [-1, 1]) {
    box(mb, "glass", 0.04, 0.44, 1.12, sx * 0.925, 1.74, 0.28);
    box(mb, "dark", 0.04, 0.6, 0.03, sx * 0.93, 1.25, 0.6);
    cyl(mb, "dark", 0.015, 0.25, sx * 1.0, 1.72, 1.08, "x", 5);
    box(mb, "dark", 0.05, 0.16, 0.12, sx * 1.12, 1.72, 1.08);
  }
  // grille, bull bar, lamps
  box(mb, "dark", 1.4, 0.32, 0.05, 0, 1.12, 2.5);
  for (let k = 0; k < 4; k++) box(mb, "metal", 1.32, 0.03, 0.05, 0, 1.0 + k * 0.08, 2.53);
  for (const sx of [-1, 1]) headlight(mb, sx * 0.66, 1.16, 2.5, 0.1);
  cyl(mb, "metal", 0.03, 1.6, 0, 1.25, 2.68, "x", 8);
  cyl(mb, "metal", 0.03, 1.6, 0, 0.85, 2.68, "x", 8);
  for (const sx of [-0.55, 0.55]) cyl(mb, "metal", 0.03, 0.42, sx, 1.05, 2.68, "y", 8);
  rbox(mb, "dark", 1.9, 0.2, 0.2, 0, 0.72, 2.55, 0.04);
  // bed with MG on a pintle
  box(mb, "dark", 1.7, 0.08, 1.9, 0, 1.28, -1.45);
  for (const sx of [-1, 1]) box(mb, "paint", 0.06, 0.42, 1.9, sx * 0.9, 1.5, -1.45);
  box(mb, "paint", 1.8, 0.42, 0.06, 0, 1.5, -2.42);
  cyl(mb, "dark", 0.05, 1.0, 0, 1.8, -1.2, "y", 8);
  box(mb, "dark", 0.16, 0.2, 0.95, 0, 2.35, -1.15);
  cyl(mb, "dark", 0.035, 1.15, 0, 2.38, -0.1, "z", 8);
  cyl(mb, "dark", 0.05, 0.25, 0, 2.38, 0.55, "z", 8); // muzzle brake
  box(mb, "paint", 0.7, 0.42, 0.04, 0, 2.48, -0.55);
  box(mb, "dark", 0.22, 0.18, 0.3, 0.2, 2.2, -1.35); // ammo can
  for (const sx of [-1, 1]) box(mb, "tail", 0.12, 0.2, 0.04, sx * 0.85, 1.35, -2.46);
  for (const z of [1.6, -1.55])
    for (const sx of [-1, 1]) {
      wheel(mb, s, sx * 0.84, z, 0.4, 0.3, "metal");
      arch(mb, "dark", sx * 0.86, z, 0.48, 0.34, 0.42);
    }
  s.boxes.push({ part: "engine", c: v(0, 1.15, 1.85), h: v(0.9, 0.42, 0.7) });
  s.boxes.push({ part: "body", c: v(0, 1.3, -0.4), h: v(0.95, 0.75, 2.0) });
  return s;
}

export function buildCar(mb: MergeBuilder): VehicleShape {
  const s: VehicleShape = { boxes: [], tires: [] };
  rbox(mb, "paint", 1.95, 0.72, 5.1, 0, 0.72, 0, 0.18);
  rbox(mb, "paint", 1.78, 0.2, 1.5, 0, 1.12, 1.55, 0.1);
  rbox(mb, "paint", 1.75, 0.2, 1.05, 0, 1.1, -1.85, 0.1);
  rbox(mb, "glass", 1.62, 0.56, 2.35, 0, 1.36, -0.2, 0.14);
  rbox(mb, "paint", 1.5, 0.08, 1.6, 0, 1.66, -0.3, 0.04);
  box(mb, "metal", 1.0, 0.18, 0.05, 0, 0.82, 2.56);
  for (const sx of [-1, 1]) {
    box(mb, "light", 0.42, 0.1, 0.05, sx * 0.62, 0.92, 2.54);
    box(mb, "tail", 0.4, 0.1, 0.05, sx * 0.65, 0.96, -2.56);
    box(mb, "dark", 0.04, 0.4, 0.03, sx * 0.98, 0.85, 0.2);
  }
  for (const z of [1.6, -1.55]) for (const sx of [-1, 1]) wheel(mb, s, sx * 0.88, z, 0.36, 0.24, "metal");
  s.boxes.push({ part: "engine", c: v(0, 0.85, 1.75), h: v(0.85, 0.35, 0.7) });
  s.boxes.push({ part: "body", c: v(0, 1.0, -0.3), h: v(0.98, 0.7, 2.2) });
  return s;
}

export function buildBoat(mb: MergeBuilder): VehicleShape {
  const s: VehicleShape = { boxes: [], tires: [] };
  // deep-V hull
  const hull = new THREE.Shape();
  hull.moveTo(-1.15, 0.9);
  hull.lineTo(1.15, 0.9);
  hull.lineTo(1.05, 0.35);
  hull.lineTo(0, -0.12);
  hull.lineTo(-1.05, 0.35);
  hull.lineTo(-1.15, 0.9);
  const hg = new THREE.ExtrudeGeometry(hull, { depth: 5.6, bevelEnabled: false });
  hg.translate(0, 0, -3.0);
  mb.add("paint", hg);
  const bow = new THREE.ConeGeometry(1.15, 1.9, 4, 1).rotateX(Math.PI / 2).rotateZ(Math.PI / 4).scale(1, 0.55, 1).translate(0, 0.55, 3.5);
  mb.add("paint", bow);
  // inflatable collars (RIB)
  for (const sx of [-1, 1]) cyl(mb, "dark", 0.26, 5.4, sx * 1.12, 0.95, -0.2, "z", 14);
  // console, windscreen, seats
  rbox(mb, "dark", 0.9, 0.9, 0.8, 0, 1.3, 0.6, 0.06);
  box(mb, "glass", 0.95, 0.42, 0.04, 0, 1.92, 0.98, -0.5);
  rbox(mb, "dark", 0.7, 0.45, 0.6, 0, 1.1, -0.6, 0.08);
  // outboards
  for (const sx of [-0.35, 0.35]) {
    rbox(mb, "engine", 0.42, 0.75, 0.55, sx, 1.25, -3.25, 0.12);
    box(mb, "dark", 0.14, 0.9, 0.18, sx, 0.4, -3.32);
  }
  box(mb, "light", 0.16, 0.16, 0.06, 0, 2.12, 1.0);
  s.boxes.push({ part: "engine", c: v(0, 1.0, -3.25), h: v(0.55, 0.6, 0.35) });
  s.boxes.push({ part: "body", c: v(0, 0.7, 0.2), h: v(1.15, 0.7, 3.3) });
  return s;
}

// ------------------------------------------------------------------ uber material
// Every vehicle is ONE mesh (+1 shadow draw): per-vertex colour and a packed
// PBR attribute (roughness, metalness, emissive, heat) replace ~10 materials.

export interface PartLook {
  color: THREE.Color;
  rough: number;
  metal: number;
  emissive: number;
  heat: number;
}


export function vehicleUberMaterial(): THREE.MeshStandardMaterial & { userData: { uBurnt: { value: number } } } {
  const uBurnt = { value: 0 };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  mat.userData.uBurnt = uBurnt;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uBurnt = uBurnt;
    shader.uniforms.uVision = VISION_UNIFORMS.uVision;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec4 aPBR;\nvarying vec4 vPBR;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPBR = aPBR;");
    shader.fragmentShader =
      "uniform float uBurnt;\nuniform float uVision;\nvarying vec4 vPBR;\n" +
      shader.fragmentShader
        .replace("#include <color_fragment>", "#include <color_fragment>\nvec3 baseCol = diffuseColor.rgb;\ndiffuseColor.rgb *= mix(1.0, 0.1, uBurnt * step(vPBR.z, 0.01));")
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = mix(vPBR.x, 1.0, uBurnt);")
        .replace("#include <metalnessmap_fragment>", "float metalnessFactor = vPBR.y * (1.0 - uBurnt);")
        .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += baseCol * vPBR.z * (1.0 - uBurnt);")
        .replace(
          "#include <dithering_fragment>",
          `#include <dithering_fragment>
          if (uVision > 0.5 && uVision < 1.5) {
            float hv = max(vPBR.w, uBurnt * 0.85) + clamp(dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114)), 0.0, 1.0) * 0.32;
            gl_FragColor = vec4(hv, hv, hv, 1.0);
          } else if (uVision > 1.5) {
            gl_FragColor.rgb += vec3(vPBR.w * vPBR.w * 0.4);
          }`,
        );
  };
  mat.customProgramCacheKey = () => "vehicle-uber-v1";
  return mat as THREE.MeshStandardMaterial & { userData: { uBurnt: { value: number } } };
}
