// Modern first-person sniper rifles, modelled procedurally in detail and
// merged per material (≈7 draw calls each):
//   sahara  "Sahara-50"  — tan anti-materiel .50 (Barrett-style): slotted
//                          upper, fluted barrel, twin-chamber brake, bipod
//   m24     "Atlas-M24"  — olive thumb-hole chassis bolt gun (AWM-style)
//   ghost   "Ghost-V9"   — black suppressed rifle with clip-on NV + IR laser
// Cerakote with procedural edge-wear / scratches, coated (iridescent) optics,
// laser-engraved model names. Barrel along -Z, receiver at the origin.

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { withHeat } from "../graphics/vision";
import type { RifleId } from "../types";
import { MergeBuilder } from "../world/structures";

export interface SniperModel {
  meshes: THREE.Mesh[];
  materials: THREE.Material[];
  /** muzzle (flash) z */
  muzzleZ: number;
  /** objective-lens centre (glint) */
  lens: THREE.Vector3;
  /** bolt / charging handle pivot + geometry (animated) */
  bolt: THREE.Group;
  /** support-hand anchor (forend) */
  forendZ: number;
}

// ------------------------------------------------------------------ textures

function wearTexture(base: string, seed: number, size = 512): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = base;
  g.fillRect(0, 0, size, size);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  // mottled cerakote
  for (let i = 0; i < 5000; i++) {
    const r = 0.5 + rnd() * 1.8;
    g.fillStyle = `rgba(${rnd() < 0.5 ? "0,0,0" : "255,255,255"},${0.015 + rnd() * 0.03})`;
    g.beginPath();
    g.arc(rnd() * size, rnd() * size, r, 0, Math.PI * 2);
    g.fill();
  }
  // scratches & scuffs exposing lighter metal
  for (let i = 0; i < 70; i++) {
    const x = rnd() * size;
    const y = rnd() * size;
    const a = rnd() * Math.PI;
    const l = 6 + rnd() * 40;
    g.strokeStyle = `rgba(225,220,205,${0.12 + rnd() * 0.25})`;
    g.lineWidth = 0.5 + rnd();
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
  // dust in the corners
  const grd = g.createRadialGradient(size / 2, size / 2, size * 0.3, size / 2, size / 2, size * 0.75);
  grd.addColorStop(0, "rgba(0,0,0,0)");
  grd.addColorStop(1, "rgba(120,100,70,0.12)");
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

function engraving(text: string, color: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 96;
  const g = c.getContext("2d")!;
  g.clearRect(0, 0, 512, 96);
  g.font = "italic 900 64px 'Arial Black', Arial, sans-serif";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(0,0,0,0.55)";
  g.fillText(text, 14, 52);
  g.fillStyle = color;
  g.fillText(text, 12, 49);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ------------------------------------------------------------------ geometry helpers

type MB = MergeBuilder;

function rbox(mb: MB, key: string, w: number, h: number, d: number, x: number, y: number, z: number, r = 0.004, rx = 0) {
  const g = new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w / 2.2, h / 2.2, d / 2.2));
  if (rx) g.rotateX(rx);
  g.translate(x, y, z);
  mb.add(key, g);
}

/** profile [radius, distance-toward-muzzle] revolved around the bore (Z) */
function lathe(mb: MB, key: string, profile: [number, number][], x: number, y: number, z0: number, seg = 32) {
  const g = new THREE.LatheGeometry(
    profile.map(([r, d]) => new THREE.Vector2(r, d)),
    seg,
  );
  g.rotateX(-Math.PI / 2).translate(x, y, z0);
  mb.add(key, g);
}

function cylZ(mb: MB, key: string, r: number, len: number, x: number, y: number, z: number, seg = 20) {
  const g = new THREE.CylinderGeometry(r, r, len, seg);
  g.rotateX(Math.PI / 2).translate(x, y, z);
  mb.add(key, g);
}

function cylY(mb: MB, key: string, r: number, len: number, x: number, y: number, z: number, seg = 20, knurl = 0) {
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1);
  if (knurl) {
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getZ(i), p.getX(i));
      const k = 1 + (Math.sin(a * knurl) > 0 ? 0.04 : 0);
      if (Math.hypot(p.getX(i), p.getZ(i)) > r * 0.9) {
        p.setX(i, p.getX(i) * k);
        p.setZ(i, p.getZ(i) * k);
      }
    }
    g.computeVertexNormals();
  }
  g.translate(x, y, z);
  mb.add(key, g);
}

function cylX(mb: MB, key: string, r: number, len: number, x: number, y: number, z: number, seg = 16, knurl = 0) {
  const g = new THREE.CylinderGeometry(r, r, len, seg, 1);
  if (knurl) {
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const a = Math.atan2(p.getZ(i), p.getX(i));
      const k = 1 + (Math.sin(a * knurl) > 0 ? 0.05 : 0);
      if (Math.hypot(p.getX(i), p.getZ(i)) > r * 0.9) {
        p.setX(i, p.getX(i) * k);
        p.setZ(i, p.getZ(i) * k);
      }
    }
    g.computeVertexNormals();
  }
  g.rotateZ(Math.PI / 2).translate(x, y, z);
  mb.add(key, g);
}

/** side-profile shape (x = toward muzzle, y = up) extruded across the gun */
function profileX(mb: MB, key: string, pts: [number, number][], width: number, zOff: number, yOff: number, holes: [number, number][][] = [], bevel = 0.003) {
  const s = new THREE.Shape(pts.map(([a, b]) => new THREE.Vector2(a, b)));
  for (const h of holes) s.holes.push(new THREE.Path(h.map(([a, b]) => new THREE.Vector2(a, b))));
  const g = new THREE.ExtrudeGeometry(s, { depth: width, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 10 });
  g.translate(0, 0, -width / 2).rotateY(Math.PI / 2).translate(0, yOff, zOff);
  // rotateY(+90°) maps shape +x → -z (toward muzzle)
  mb.add(key, g);
}

/** Picatinny rail: base + cross slots */
function rail(mb: MB, key: string, z0: number, z1: number, y: number, w = 0.022) {
  const len = z1 - z0;
  rbox(mb, key, w, 0.008, len, 0, y, (z0 + z1) / 2, 0.0015);
  const n = Math.floor(len / 0.01);
  for (let i = 0; i < n; i++) rbox(mb, key, w + 0.004, 0.005, 0.0052, 0, y + 0.0062, z0 + 0.005 + i * 0.01, 0.0008);
}

/** riflescope: eyepiece → tube with turrets → objective bell (+sunshade) */
function scope(mb: MB, o: { body: string; ring: string; z: number; y: number; len: number; obj: number; tube?: number; turretKey?: string }) {
  const t = o.tube ?? 0.017;
  const L = o.len;
  const ob = o.obj;
  lathe(mb, o.body, [
    [0.0, 0],
    [0.021, 0],
    [0.023, 0.004],
    [0.023, 0.05],
    [0.021, 0.058],
    [t, 0.085],
    [t, L * 0.62],
    [ob * 0.62, L * 0.7],
    [ob, L * 0.84],
    [ob + 0.001, L],
    [ob - 0.002, L + 0.002],
    [0, L + 0.002],
  ], 0, o.y, o.z, 40);
  // rubber eye-guard + magnification ring knurl
  lathe(mb, "rubber", [[0.024, -0.012], [0.025, -0.002], [0.023, 0.006], [0.018, 0.006]], 0, o.y, o.z, 32);
  for (let k = 0; k < 18; k++) {
    const a = (k / 18) * Math.PI * 2;
    rbox(mb, o.ring, 0.003, 0.004, 0.016, Math.cos(a) * 0.0235, o.y + Math.sin(a) * 0.0235, o.z - 0.03, 0.0008);
  }
  // turret housing + elevation / windage / parallax knobs
  const tz = o.z - L * 0.42;
  lathe(mb, o.body, [[0.0, 0], [t + 0.006, 0], [t + 0.0075, 0.006], [t + 0.0075, 0.05], [t + 0.006, 0.056], [0, 0.056]], 0, o.y, tz + 0.028, 32);
  const tk = o.turretKey ?? o.body;
  cylY(mb, tk, 0.0155, 0.026, 0, o.y + t + 0.02, tz, 36, 24);
  cylY(mb, o.ring, 0.016, 0.004, 0, o.y + t + 0.0075, tz, 30);
  cylY(mb, tk, 0.009, 0.006, 0, o.y + t + 0.036, tz, 20);
  cylX(mb, tk, 0.0145, 0.022, t + 0.019, o.y, tz, 32, 22);
  cylX(mb, tk, 0.0125, 0.018, -(t + 0.017), o.y, tz, 28, 20);
  // lenses (coated)
  const ol = new THREE.CircleGeometry(ob - 0.003, 40).rotateY(Math.PI).translate(0, o.y, o.z - L - 0.0005);
  mb.add("lens", ol);
  const el = new THREE.CircleGeometry(0.019, 32).translate(0, o.y, o.z + 0.001);
  mb.add("lens", el);
  return { lens: new THREE.Vector3(0, o.y, o.z - L - 0.002), turretZ: tz };
}

function scopeRings(mb: MB, key: string, zs: number[], railY: number, scopeY: number) {
  for (const z of zs) {
    rbox(mb, key, 0.032, scopeY - railY - 0.01, 0.018, 0, (railY + scopeY) / 2 - 0.006, z, 0.003);
    const ring = new THREE.TorusGeometry(0.0195, 0.0042, 8, 28).translate(0, scopeY, z);
    mb.add(key, ring);
    cylX(mb, "steel", 0.0025, 0.046, 0, railY + 0.002, z, 8);
  }
}

function bipod(mb: MB, z: number, y: number, spread: number) {
  rbox(mb, "steel", 0.05, 0.02, 0.03, 0, y, z, 0.004);
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.0055, 0.0055, 0.2, 10);
    leg.translate(0, -0.1, 0).rotateZ(s * spread).rotateX(-0.35).translate(s * 0.018, y - 0.006, z);
    mb.add("steel", leg);
    const inner = new THREE.CylinderGeometry(0.0042, 0.0042, 0.12, 8);
    inner.translate(0, -0.25, 0).rotateZ(s * spread).rotateX(-0.35).translate(s * 0.018, y - 0.006, z);
    mb.add("steel", inner);
    const coil = new THREE.TorusGeometry(0.008, 0.0016, 6, 14);
    for (let k = 0; k < 7; k++) {
      const c = coil.clone().rotateX(Math.PI / 2).translate(0, -0.04 - k * 0.0045, 0).rotateZ(s * spread).rotateX(-0.35).translate(s * 0.018 + s * 0.011, y - 0.006, z);
      mb.add("steel", c);
    }
    coil.dispose();
    const foot = new THREE.SphereGeometry(0.009, 10, 8).scale(1, 0.7, 1.4).translate(0, -0.31, 0).rotateZ(s * spread).rotateX(-0.35).translate(s * 0.018, y - 0.006, z);
    mb.add("rubber", foot);
  }
}

// ------------------------------------------------------------------ rifles

function buildSahara(mb: MB) {
  // upper receiver with Barrett-style lightening slots
  rbox(mb, "body", 0.062, 0.085, 0.6, 0, 0.0, -0.08, 0.008);
  for (let i = 0; i < 9; i++) for (const s of [-1, 1]) rbox(mb, "dark", 0.004, 0.022, 0.028, s * 0.031, 0.012, -0.32 + i * 0.034, 0.002);
  rbox(mb, "dark", 0.004, 0.03, 0.09, 0.031, 0.008, 0.07, 0.002); // ejection port
  rbox(mb, "steel", 0.014, 0.014, 0.05, 0.036, 0.024, 0.13, 0.003); // charging handle base
  // lower / magwell / mag
  rbox(mb, "body", 0.058, 0.05, 0.28, 0, -0.06, 0.06, 0.006);
  rbox(mb, "steel", 0.05, 0.12, 0.085, 0, -0.13, 0.01, 0.004);
  rbox(mb, "steel", 0.052, 0.012, 0.09, 0, -0.192, 0.01, 0.003);
  // pistol grip + guard + trigger
  profileX(mb, "polymer", [[0, 0], [0.04, 0], [0.032, -0.105], [0.008, -0.112], [-0.012, -0.1]], 0.03, 0.17, -0.06, [], 0.004);
  profileX(mb, "steel", [[0.06, 0], [0.065, -0.006], [0.07, -0.045], [0.0, -0.05], [0.0, -0.044], [0.062, -0.04], [0.058, -0.006]], 0.008, 0.11, -0.075, [], 0.001);
  // stock: buffer tube, cheek riser, butt pad + monopod
  rbox(mb, "body", 0.05, 0.06, 0.32, 0, -0.008, 0.36, 0.01);
  rbox(mb, "body", 0.04, 0.028, 0.2, 0, 0.042, 0.37, 0.008);
  rbox(mb, "rubber", 0.056, 0.15, 0.03, 0, -0.035, 0.535, 0.01);
  cylY(mb, "steel", 0.008, 0.06, 0, -0.09, 0.47, 14);
  // fluted barrel + twin-chamber brake
  const bz = -0.38;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    rbox(mb, "steel", 0.006, 0.006, 0.6, Math.cos(a) * 0.016, 0.006 + Math.sin(a) * 0.016, bz - 0.3, 0.002);
  }
  cylZ(mb, "steel", 0.0165, 0.62, 0, 0.006, bz - 0.31, 16);
  const mz = bz - 0.62;
  rbox(mb, "steel", 0.062, 0.042, 0.11, 0, 0.006, mz - 0.055, 0.006);
  for (const s of [-1, 1]) {
    rbox(mb, "dark", 0.004, 0.03, 0.03, s * 0.031, 0.006, mz - 0.028, 0.002);
    rbox(mb, "dark", 0.004, 0.03, 0.03, s * 0.031, 0.006, mz - 0.08, 0.002);
  }
  // top rail + handguard cuts
  rail(mb, "body", -0.36, 0.2, 0.046, 0.024);
  bipod(mb, -0.34, -0.03, 0.42);
  // carry handle stub + sling swivels
  rbox(mb, "steel", 0.012, 0.03, 0.03, -0.034, -0.04, 0.3, 0.004);
  const sc = scope(mb, { body: "body", ring: "steel", z: 0.17, y: 0.1, len: 0.42, obj: 0.033, turretKey: "steel" });
  scopeRings(mb, "steel", [0.07, -0.13], 0.05, 0.1);
  return { muzzleZ: mz - 0.11, lens: sc.lens, forendZ: -0.25, decal: { text: "SAHARA-50", y: -0.002, z: -0.16, w: 0.2 } };
}

function buildM24(mb: MB) {
  // thumb-hole chassis stock (olive), aluminium action, bolt
  profileX(
    mb,
    "body",
    [[-0.58, 0.02], [0.2, 0.02], [0.26, -0.02], [0.3, -0.035], [0.3, -0.06], [-0.1, -0.06], [-0.13, -0.075], [-0.2, -0.17], [-0.26, -0.17], [-0.3, -0.085], [-0.46, -0.085], [-0.58, -0.16], [-0.6, -0.16], [-0.6, 0.0]],
    0.056,
    0.06,
    -0.03,
    [[[-0.17, -0.07], [-0.24, -0.075], [-0.26, -0.14], [-0.21, -0.145]]],
    0.006,
  );
  rbox(mb, "body", 0.04, 0.03, 0.22, 0, 0.012, 0.46, 0.01); // cheek piece
  rbox(mb, "rubber", 0.058, 0.18, 0.022, 0, -0.06, 0.665, 0.008);
  cylZ(mb, "steel", 0.024, 0.24, 0, 0.012, 0.02, 24);
  rbox(mb, "dark", 0.004, 0.024, 0.07, 0.024, 0.016, 0.03, 0.002);
  rbox(mb, "steel", 0.046, 0.1, 0.075, 0, -0.1, -0.02, 0.004); // mag
  profileX(mb, "steel", [[0.06, 0], [0.065, -0.006], [0.07, -0.045], [0.0, -0.05], [0.0, -0.044], [0.062, -0.04], [0.058, -0.006]], 0.008, 0.16, -0.085, [], 0.001);
  // barrel + brake
  cylZ(mb, "steel", 0.0135, 0.64, 0, 0.012, -0.42, 18);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + 0.3;
    rbox(mb, "dark", 0.003, 0.003, 0.36, Math.cos(a) * 0.0136, 0.012 + Math.sin(a) * 0.0136, -0.4, 0.001);
  }
  lathe(mb, "steel", [[0, 0], [0.018, 0], [0.019, 0.01], [0.019, 0.07], [0.016, 0.075], [0, 0.075]], 0, 0.012, -0.74, 24);
  for (const s of [-1, 1]) for (let k = 0; k < 3; k++) rbox(mb, "dark", 0.004, 0.012, 0.012, s * 0.0185, 0.012, -0.755 - k * 0.02, 0.002);
  rail(mb, "steel", -0.12, 0.13, 0.044, 0.022);
  bipod(mb, -0.3, -0.04, 0.12);
  const sc = scope(mb, { body: "dark", ring: "steel", z: 0.17, y: 0.095, len: 0.38, obj: 0.029 });
  scopeRings(mb, "steel", [0.07, -0.1], 0.048, 0.095);
  return { muzzleZ: -0.82, lens: sc.lens, forendZ: -0.2, decal: { text: "ATLAS-M24", y: -0.04, z: -0.02, w: 0.18 } };
}

function buildGhost(mb: MB) {
  // MRAD-style chassis
  rbox(mb, "body", 0.056, 0.07, 0.46, 0, 0.0, -0.12, 0.008);
  rbox(mb, "body", 0.05, 0.05, 0.22, 0, -0.045, 0.06, 0.006);
  for (let i = 0; i < 6; i++) for (const s of [-1, 1]) rbox(mb, "dark", 0.004, 0.018, 0.026, s * 0.028, -0.005, -0.32 + i * 0.04, 0.002);
  rbox(mb, "steel", 0.046, 0.12, 0.08, 0, -0.11, 0.0, 0.004);
  profileX(mb, "polymer", [[0, 0], [0.04, 0], [0.032, -0.105], [0.008, -0.112], [-0.012, -0.1]], 0.03, 0.17, -0.06, [], 0.004);
  profileX(mb, "steel", [[0.06, 0], [0.065, -0.006], [0.07, -0.045], [0.0, -0.05], [0.0, -0.044], [0.062, -0.04], [0.058, -0.006]], 0.008, 0.11, -0.075, [], 0.001);
  // folding skeleton stock
  rbox(mb, "body", 0.04, 0.04, 0.14, 0, -0.005, 0.27, 0.008);
  rbox(mb, "body", 0.02, 0.022, 0.26, 0, 0.03, 0.42, 0.006);
  rbox(mb, "body", 0.02, 0.022, 0.26, 0, -0.08, 0.42, 0.006);
  rbox(mb, "rubber", 0.05, 0.15, 0.026, 0, -0.03, 0.56, 0.008);
  rbox(mb, "body", 0.034, 0.026, 0.12, 0, 0.055, 0.43, 0.008);
  // barrel + long suppressor
  cylZ(mb, "steel", 0.013, 0.3, 0, 0.004, -0.5, 16);
  lathe(mb, "polymer", [[0, 0], [0.022, 0], [0.0235, 0.006], [0.0235, 0.27], [0.021, 0.28], [0.008, 0.28], [0, 0.28]], 0, 0.004, -0.62, 28);
  for (let k = 0; k < 4; k++) {
    const r = new THREE.TorusGeometry(0.0237, 0.0011, 6, 28).translate(0, 0.004, -0.66 - k * 0.06);
    mb.add("steel", r);
  }
  rail(mb, "body", -0.33, 0.14, 0.04, 0.022);
  // IR laser box on the side rail + foregrip
  rbox(mb, "polymer", 0.026, 0.03, 0.085, -0.036, 0.0, -0.27, 0.004);
  cylZ(mb, "lensNV", 0.006, 0.004, -0.04, 0.0, -0.315, 14);
  rbox(mb, "polymer", 0.026, 0.07, 0.03, 0, -0.07, -0.26, 0.008);
  // day scope + clip-on night-vision unit in front
  const sc = scope(mb, { body: "dark", ring: "steel", z: 0.16, y: 0.09, len: 0.34, obj: 0.027 });
  scopeRings(mb, "steel", [0.07, -0.09], 0.044, 0.09);
  rbox(mb, "polymer", 0.06, 0.06, 0.11, 0, 0.098, -0.25, 0.01);
  lathe(mb, "polymer", [[0, 0], [0.028, 0], [0.03, 0.006], [0.03, 0.05], [0, 0.05]], 0, 0.098, -0.305, 28);
  cylY(mb, "polymer", 0.008, 0.012, 0.018, 0.133, -0.24, 14, 12);
  const nv = new THREE.CircleGeometry(0.026, 32).rotateY(Math.PI).translate(0, 0.098, -0.356);
  mb.add("lensNV", nv);
  void sc;
  return { muzzleZ: -0.9, lens: new THREE.Vector3(0, 0.098, -0.358), forendZ: -0.22, decal: { text: "GHOST V9", y: -0.004, z: -0.13, w: 0.16 } };
}

const LOOK: Record<RifleId, { body: string; text: string }> = {
  sahara: { body: "#8c7655", text: "#24201a" },
  m24: { body: "#4d5a3a", text: "#e9e4d4" },
  ghost: { body: "#24262a", text: "#cfd3d8" },
};

export function buildSniper(id: RifleId): SniperModel {
  const mb = new MergeBuilder();
  const spec = id === "sahara" ? buildSahara(mb) : id === "ghost" ? buildGhost(mb) : buildM24(mb);
  const look = LOOK[id];
  const wear = wearTexture(look.body, id === "sahara" ? 11 : id === "ghost" ? 23 : 37);
  const materials: Record<string, THREE.Material> = {
    body: withHeat(new THREE.MeshPhysicalMaterial({ map: wear, color: "#ffffff", roughness: 0.66, metalness: 0.12, clearcoat: 0.1, clearcoatRoughness: 0.55 }), 0.26),
    steel: withHeat(new THREE.MeshPhysicalMaterial({ color: "#2c2e31", roughness: 0.36, metalness: 0.92, clearcoat: 0.25, clearcoatRoughness: 0.3 }), 0.3),
    dark: withHeat(new THREE.MeshPhysicalMaterial({ color: "#16171a", roughness: 0.5, metalness: 0.6 }), 0.25),
    polymer: withHeat(new THREE.MeshStandardMaterial({ color: "#1b1c1f", roughness: 0.72, metalness: 0.05 }), 0.24),
    rubber: withHeat(new THREE.MeshStandardMaterial({ color: "#111213", roughness: 0.92 }), 0.22),
    lens: withHeat(
      new THREE.MeshPhysicalMaterial({ color: "#081a2a", roughness: 0.02, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0, iridescence: 1, iridescenceIOR: 1.8, iridescenceThicknessRange: [180, 520], envMapIntensity: 2.2 }),
      0.1,
    ),
    lensNV: withHeat(new THREE.MeshStandardMaterial({ color: "#0a2a12", emissive: "#3bff6a", emissiveIntensity: 0.8, roughness: 0.1 }), 0.4),
  };
  const meshes = mb.build(materials, { cast: false, receive: false });
  // laser-engraved model name on the receiver flank
  const tex = engraving(spec.decal.text, look.text);
  const decalMat = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.6, metalness: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const plane = new THREE.PlaneGeometry(spec.decal.w, spec.decal.w * 0.1875).rotateY(Math.PI / 2).translate(0.0326, spec.decal.y, spec.decal.z);
  if (id === "m24") plane.translate(-0.0045, 0, 0);
  const decal = new THREE.Mesh(plane, decalMat);
  decal.renderOrder = 2;
  meshes.push(decal);
  // bolt (bolt-action rifles) or charging handle (Sahara)
  const bolt = new THREE.Group();
  const bmb = new MergeBuilder();
  if (id === "sahara") {
    rbox(bmb, "steel", 0.03, 0.014, 0.016, 0.05, 0.024, 0.0, 0.004);
  } else {
    const handle = new THREE.CylinderGeometry(0.0055, 0.0055, 0.06, 10).rotateZ(Math.PI / 2).translate(0.03, 0, 0);
    bmb.add("steel", handle);
    bmb.add("polymer", new THREE.SphereGeometry(0.012, 14, 10).translate(0.062, -0.004, 0));
  }
  bmb.build(materials, { cast: false, receive: false }).forEach((m) => bolt.add(m));
  bolt.position.set(id === "sahara" ? -0.012 : 0.012, id === "sahara" ? 0 : 0.012, id === "sahara" ? 0.13 : 0.1);
  return { meshes, materials: [...Object.values(materials), decalMat, tex as unknown as THREE.Material, wear as unknown as THREE.Material], muzzleZ: spec.muzzleZ, lens: spec.lens, bolt, forendZ: spec.forendZ };
}
