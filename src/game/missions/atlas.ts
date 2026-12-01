// Chapter 2 — Tizi n'Tichka, rebuilt as the concept shot: the sniper lies on
// a rock ledge 260 m above a cloud-filled Atlas valley; a gravel switchback
// road winds up the valley floor toward a tunnel in the right-hand wall and
// an armoured convoy (MRAP escorts + 3 cargo trucks) is racing for it.
// Polar splat terrain (1 draw), photoscanned cliff + boulders + scrub
// (instanced), road ribbon + kerb stones, rolling cloud banks in post.

import * as THREE from "three";
import { applyPBR } from "../graphics/assetLibrary";
import { withHeat } from "../graphics/vision";
import { fbm2, makeRng, ridged, smoothstep } from "../math";
import type { HitInfo, ObjectiveView } from "../types";
import { createVehicleMaterials, Vehicle } from "../world/actors";
import { MergeBuilder } from "../world/structures";
import { buildPolarTerrain } from "../world/terrain2";
import { BaseScenario, v3, type ScenarioCtx } from "./scenarios";

const LEDGE_H = 262;
const valleyX = (z: number) => 45 * Math.sin((z + 300) / 260) - 20;
const floorH = (z: number) => 18 + 0.035 * Math.max(0, -z - 420);

function rawHeight(x: number, z: number) {
  const d = Math.abs(x - valleyX(z));
  const wall = 470 * Math.pow(smoothstep(28, 680, d), 1.1);
  const rid = (ridged(x * 0.0021 + 5.3, z * 0.0021 + 1.7) - 0.45) * 190 * smoothstep(80, 420, d);
  const det = (fbm2(x * 0.011, z * 0.011, 4) - 0.5) * 34 + (fbm2(x * 0.045 + 9, z * 0.045, 3) - 0.5) * 7;
  // erosion ravines running down the valley walls (perpendicular to the valley)
  const warp = fbm2(x * 0.004 + 2, z * 0.004, 3) * 6;
  const gully = Math.pow(1 - Math.abs(Math.sin(z * 0.017 + warp + x * 0.002)), 3) * 48 * smoothstep(70, 420, d) * (1 - smoothstep(560, 760, d));
  const strata = Math.sin((floorH(z) + wall) * 0.09 + fbm2(x * 0.02, z * 0.02, 2) * 3) * 2.2 * smoothstep(60, 300, d);
  let h = floorH(z) + wall + rid + det * smoothstep(10, 60, d) - gully + strata;
  // far peaks
  h += smoothstep(-1600, -2600, z) * 260 * fbm2(x * 0.0015, z * 0.0015, 3);
  // the sniper's mountain shoulder: plateau + a near-vertical cliff into the valley
  const edge = -4 + (fbm2(x * 0.05, 3.1, 3) - 0.5) * 4 - Math.max(0, Math.abs(x) - 14) * 0.35;
  // near-vertical cliff just past the edge, then a talus apron into the valley
  const cliff = smoothstep(edge - 16, edge, z);
  const talus = smoothstep(edge - 150, edge - 30, z) * 0.18;
  const s = Math.min(1, cliff + talus) * (1 - smoothstep(170, 460, Math.abs(x)));
  // convex rim: the rock rolls off toward the drop so the valley floor is visible
  const plateau = LEDGE_H + (fbm2(x * 0.035, z * 0.035, 3) - 0.5) * 6 + Math.max(0, z) * 0.12 - Math.max(0, -z) * 0.55 - Math.max(0, -z - 2) ** 2 * 0.08;
  h = h * (1 - s) + Math.max(h, plateau) * s;
  return h;
}

/** switchback road: valley floor → curve right → tunnel portal in the east wall */
function roadPoints(): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let z = -1750; z <= -470; z += 8) {
    const x = valleyX(z) + 60 * Math.sin(z / 105) * smoothstep(-1750, -1200, z) + 35 * Math.sin(z / 47) * smoothstep(-1150, -700, z) * (1 - smoothstep(-640, -500, z));
    pts.push(v3(x, 0, z));
  }
  const last = pts[pts.length - 1];
  // swing east across the floor and climb gently to the tunnel
  for (let k = 1; k <= 26; k++) {
    const a = (k / 26) * Math.PI * 0.5;
    pts.push(v3(last.x + Math.sin(a) * 190, 0, last.z + (1 - Math.cos(a)) * 60 + Math.sin(a) * 25));
  }
  return pts;
}

export class AtlasValley extends BaseScenario {
  private trucks: Vehicle[] = [];
  private escorts: Vehicle[] = [];
  private stoppedCount = 0;

  constructor(ctx: ScenarioCtx) {
    super(ctx);
    const { world, quality } = ctx;
    const road = roadPoints();
    // road heights follow the valley floor, smoothed
    road.forEach((p) => (p.y = rawHeight(p.x, p.z)));
    for (let pass = 0; pass < 6; pass++) for (let i = 1; i < road.length - 1; i++) road[i].y = (road[i - 1].y + road[i].y * 2 + road[i + 1].y) / 4;
    const tunnel = road[road.length - 1].clone();

    // nearest-road distance field (4 m grid) → terrain cut + splat mask
    const g = { x0: -420, z0: -1820, cell: 4, nx: 0, nz: 0 };
    g.nx = Math.ceil((520 - g.x0) / g.cell);
    g.nz = Math.ceil((-300 - g.z0) / g.cell);
    const dist = new Float32Array(g.nx * g.nz).fill(1e4);
    const rh = new Float32Array(g.nx * g.nz);
    for (const p of road) {
      const ci = Math.round((p.x - g.x0) / g.cell);
      const cj = Math.round((p.z - g.z0) / g.cell);
      for (let j = cj - 12; j <= cj + 12; j++)
        for (let i = ci - 12; i <= ci + 12; i++) {
          if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) continue;
          const d = Math.hypot(g.x0 + i * g.cell - p.x, g.z0 + j * g.cell - p.z);
          const k = j * g.nx + i;
          if (d < dist[k]) {
            dist[k] = d;
            rh[k] = p.y;
          }
        }
    }
    const sampleRoad = (x: number, z: number): [number, number] => {
      const fx = (x - g.x0) / g.cell;
      const fz = (z - g.z0) / g.cell;
      const i = Math.floor(fx);
      const j = Math.floor(fz);
      if (i < 0 || j < 0 || i >= g.nx - 1 || j >= g.nz - 1) return [1e4, 0];
      const tx = fx - i;
      const tz = fz - j;
      const at = (a: Float32Array, ii: number, jj: number) => a[jj * g.nx + ii];
      const bl = (a: Float32Array) => (at(a, i, j) * (1 - tx) + at(a, i + 1, j) * tx) * (1 - tz) + (at(a, i, j + 1) * (1 - tx) + at(a, i + 1, j + 1) * tx) * tz;
      return [bl(dist), bl(rh)];
    };
    const height = (x: number, z: number) => {
      const h = rawHeight(x, z);
      const [d, y] = sampleRoad(x, z);
      if (d > 30) return h;
      const w = 1 - smoothstep(4.5, 26, d);
      return h * (1 - w) + (y - 0.25) * w;
    };
    world.height = height;
    ctx.sniper.set(0, height(0, 0) + 1.4, 0);
    const mid = road[Math.floor(road.length * 0.55)];
    this.focus.set(mid.x, mid.y, mid.z);
    this.focusRadius = 520;

    // ---------------------------------------------------------- terrain
    const hi = quality.terrainSegments >= 200;
    const terrain = buildPolarTerrain({
      center: new THREE.Vector2(0, -2),
      rMin: 0.8,
      rMax: 5200,
      rings: hi ? 150 : quality.terrainSegments >= 160 ? 120 : 92,
      segs: hi ? 260 : quality.terrainSegments >= 160 ? 210 : 160,
      height,
      mask: (x, z) => {
        const [d] = sampleRoad(x, z);
        const roadW = 1 - smoothstep(3.6, 7.5, d);
        const ledge = 1 - smoothstep(10, 38, Math.hypot(x, z * 1.4));
        return [roadW, ledge * 0.85];
      },
      layers: {
        flat: { set: "rocks_ground_02", scale: 7, tint: "#a9a089", roughness: 0.95 },
        steep: { set: "dry_riverbed_rock", scale: 16, tint: "#a29c94", roughness: 0.9 },
        path: { set: "rocky_trail", scale: 4.5, tint: "#d2ccc2", roughness: 0.92 },
      },
      colors: { flat: "#6f6a55", steep: "#77726b", path: "#8a857c" },
      steep: [0.12, 0.3],
      heat: 0.13,
    });
    this.track({ dispose: () => terrain.geometry.dispose() });
    this.mat(terrain.material as THREE.Material);
    this.add(terrain);

    // ---------------------------------------------------------- road ribbon + kerb stones
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    let along = 0;
    road.forEach((p, i) => {
      const a = road[Math.max(0, i - 1)];
      const b = road[Math.min(road.length - 1, i + 1)];
      const tx = b.x - a.x;
      const tz = b.z - a.z;
      const l = Math.hypot(tx, tz) || 1;
      const ox = (-tz / l) * 3.6;
      const oz = (tx / l) * 3.6;
      if (i > 0) along += p.distanceTo(road[i - 1]);
      pos.push(p.x + ox, p.y + 0.06, p.z + oz, p.x - ox, p.y + 0.06, p.z - oz);
      uvs.push(0, along / 7.2, 1, along / 7.2);
      if (i > 0) {
        const k = (i - 1) * 2;
        idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
      }
    });
    const rg = this.track(new THREE.BufferGeometry());
    rg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    rg.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    rg.setIndex(idx);
    rg.computeVertexNormals();
    const roadMat = this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#5d5850", roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2 }), 0.18));
    const roadMesh = new THREE.Mesh(rg, roadMat);
    roadMesh.receiveShadow = true;
    this.add(roadMesh);
    void applyPBR(roadMat, "gravel_road", { tint: "#8f877c", normalScale: 1.2, roughness: 0.95 });

    const mb = new MergeBuilder(world);
    const rng = makeRng(2026);
    for (let i = 4; i < road.length - 4; i += 3) {
      const p = road[i];
      const b = road[i + 1];
      const tx = b.x - p.x;
      const tz = b.z - p.z;
      const l = Math.hypot(tx, tz) || 1;
      // white-and-red kerb stones on the valley side, like the real N9
      const side = Math.sin(i * 0.05) > -0.3 ? 1 : -1;
      const x = p.x + (-tz / l) * 4.4 * side;
      const z = p.z + (tx / l) * 4.4 * side;
      mb.box(i % 6 === 0 ? "kerbRed" : "kerb", 0.45, 0.55, 0.3, x, height(x, z) + 0.2, z, Math.atan2(tx, tz), false, 1);
    }
    // tunnel portal (escape point) in the east wall
    const tdir = new THREE.Vector3().subVectors(tunnel, road[road.length - 4]).setY(0).normalize();
    const tyaw = Math.atan2(tdir.x, tdir.z);
    const portal = new THREE.Shape();
    portal.moveTo(-9, -2);
    portal.lineTo(9, -2);
    portal.lineTo(9, 11);
    portal.lineTo(-9, 11);
    portal.lineTo(-9, -2);
    const hole = new THREE.Path();
    hole.moveTo(-4.6, -2);
    hole.lineTo(4.6, -2);
    hole.lineTo(4.6, 3.6);
    hole.absarc(0, 3.6, 4.6, 0, Math.PI, false);
    hole.lineTo(-4.6, -2);
    portal.holes.push(hole);
    const pg = new THREE.ExtrudeGeometry(portal, { depth: 2.4, bevelEnabled: false, curveSegments: 14 });
    pg.translate(0, 0, -1.2).rotateY(tyaw).translate(tunnel.x + tdir.x * 2, tunnel.y, tunnel.z + tdir.z * 2);
    mb.add("concrete", pg);
    const back = new THREE.BoxGeometry(9.2, 12, 1).translate(0, 4, -1.5).rotateY(tyaw).translate(tunnel.x + tdir.x * 9, tunnel.y, tunnel.z + tdir.z * 9);
    mb.add("void", back);
    const mats = {
      kerb: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#d9d6cf", roughness: 0.8 }), 0.14)),
      kerbRed: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#a3322a", roughness: 0.8 }), 0.14)),
      concrete: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#8e8b84", roughness: 0.9 }), 0.13)),
      void: this.mat(new THREE.MeshBasicMaterial({ color: "#020203" })),
    };
    this.staticMeshes(mb, mats);
    void applyPBR(mats.concrete, "cliff_side", { repeat: 0.3, tint: "#9a9690" });

    // ---------------------------------------------------------- photoscanned cliff framing the left of the shot
    const cliffSpots = [
      { p: v3(-62, height(-62, -18) - 26, -18), yaw: 1.2, s: 0.95 },
      { p: v3(95, height(95, -60) - 30, -60), yaw: -0.6, s: 0.8 },
      { p: v3(-190, height(-190, -140) - 40, -140), yaw: 2.4, s: 1.2 },
    ];
    this.props("rock_face_01", v3(60, 50, 44), cliffSpots.map((c) => ({ p: c.p, yaw: c.yaw })), { tint: "#c6c0b6", heat: 0.12, collide: false, color: "#77726b" });

    // ---------------------------------------------------------- boulders: ledge foreground + scree on the slopes
    const boulders: { p: THREE.Vector3; yaw: number }[] = [];
    for (const [x, z] of [[-4.2, -0.5], [5.2, -1.2], [-9, 2.5], [10, 1], [-15, 4], [3, 7]] as const) boulders.push({ p: v3(x, height(x, z) - 0.3, z), yaw: rng() * 6 });
    const bInst = this.props("boulder_01", v3(1.6, 1.4, 1.4), boulders, { tint: "#b8b2a8", heat: 0.12 });
    const scales = [1.2, 0.8, 1.6, 0.7, 1.9, 0.9];
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    boulders.forEach((b, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), b.yaw);
      bInst.setMatrixAt(i, m4.compose(b.p, q, new THREE.Vector3(scales[i], scales[i] * 0.8, scales[i])));
    });
    const scree = this.instancedRocks(180, (_i, r) => {
      const x = (r() - 0.5) * 1700;
      const z = -120 - r() * 1600;
      const [d] = sampleRoad(x, z);
      if (d < 12) return null;
      return v3(x, height(x, z) - 0.6, z);
    }, "#8a847a", [1.5, 7]);
    scree.castShadow = false; // distant scree: no shadow pass (vertex budget)

    // ---------------------------------------------------------- scrub (decimated photoscan, instanced)
    const n = Math.floor(520 * quality.particles) + 140;
    const shrubs: { p: THREE.Vector3; yaw: number }[] = [];
    const sr = makeRng(91);
    for (let tries = 0; tries < n * 4 && shrubs.length < n; tries++) {
      const x = (sr() - 0.5) * 1900;
      const z = -60 - sr() * 1700;
      const h0 = height(x, z);
      const slope = Math.hypot(height(x + 3, z) - height(x - 3, z), height(x, z + 3) - height(x, z - 3)) / 6;
      if (slope > 0.75 || h0 > 420) continue;
      // scrub grows in clumps along gullies and benches, not as a uniform carpet
      if (fbm2(x * 0.012 + 4, z * 0.012, 3) < 0.52 && sr() > 0.15) continue;
      const [d] = sampleRoad(x, z);
      if (d < 9) continue;
      shrubs.push({ p: v3(x, h0 - 0.2, z), yaw: sr() * 6.28 });
    }
    const sh = this.props("shrub_04", v3(1.8, 0.9, 1.4), shrubs, { tint: "#7d8460", heat: 0.25, collide: false, color: "#4a5236" });
    sh.castShadow = false;
    shrubs.forEach((s, i) => {
      const k = 0.6 + sr() * 1.1;
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw);
      sh.setMatrixAt(i, m4.compose(s.p, q, new THREE.Vector3(k, k * (0.8 + sr() * 0.5), k)));
    });
    sh.instanceMatrix.needsUpdate = true;

    // ---------------------------------------------------------- cloud wisps hugging the slopes + valley
    this.addWisps(v3(mid.x, 0, -900), v3(1400, 120, 1300), 70, "#dfe3e6", 0.16, 140, v3(3.5, 0, 0.6));

    // wind flags: one on the ledge, two at the road
    const wind = new THREE.Vector3(9, 0, 0);
    const fp = road[Math.floor(road.length * 0.35)];
    const fp2 = road[Math.floor(road.length * 0.75)];
    this.flags([v3(10, height(10, -3), -3), v3(fp.x + 6, fp.y, fp.z), v3(fp2.x - 6, fp2.y, fp2.z)], wind, ["#c1272d", "#006233"]);

    // ---------------------------------------------------------- the convoy
    const tMats = createVehicleMaterials("#5a5d44", 0.45);
    const aMats = createVehicleMaterials("#4b4e3c", 0.45);
    Object.values(tMats).forEach((m) => this.mat(m));
    Object.values(aMats).forEach((m) => this.mat(m));
    const path = road.map((p) => p.clone());
    const lead = new Vehicle({ kind: "mrap", path, speed: 10.5, delay: 4, tag: "apc", engineShots: ctx.loadout.engineShots + 1 }, aMats);
    this.escorts.push(lead);
    for (let i = 0; i < 3; i++) {
      const tr = new Vehicle({ kind: "truck", path, speed: 10.5, delay: 6.2 + i * 2.6, tag: `truck${i}`, engineShots: ctx.loadout.engineShots }, tMats);
      this.trucks.push(tr);
    }
    const rear = new Vehicle({ kind: "mrap", path, speed: 10.5, delay: 14.4, tag: "apc", engineShots: ctx.loadout.engineShots + 1 }, aMats);
    this.escorts.push(rear);
    for (const vh of [lead, ...this.trucks, rear]) {
      this.vehicles.push(vh);
      this.add(vh.group);
    }
    // turret gunners (bonus targets)
    ctx.guards.add({ pos: v3(0, 0, 0), outfit: 4, tag: "soldier", attach: { vehicle: lead, local: v3(0, 2.55, -0.3), yaw: 0 } });
    ctx.guards.add({ pos: v3(0, 0, 0), outfit: 4, tag: "soldier", attach: { vehicle: rear, local: v3(0, 2.55, -0.3), yaw: 0 } });
  }

  objectives(): ObjectiveView[] {
    const stopped = this.trucks.filter((t) => t.state === "disabled" || t.state === "destroyed").length;
    return [{ id: "convoy", label: "وقّف الكاميونات قبل النفق", state: stopped >= 3 ? "done" : this.status === "failed" ? "failed" : "active", progress: `${stopped}/3` }];
  }

  update(dt: number, t: number) {
    // vehicles queue behind anything stopped on the narrow road
    const column = [this.escorts[0], ...this.trucks, this.escorts[1]];
    for (let i = 1; i < column.length; i++) {
      const me = column[i];
      for (let j = 0; j < i; j++) {
        const ahead = column[j];
        const gap = ahead.s - me.s;
        if (gap > 0 && gap < 18 && (ahead.state === "disabled" || ahead.state === "destroyed" || ahead.speed < me.speed - 0.5)) me.speed = Math.min(me.speed, Math.max(0, (gap - 12) * 0.8));
      }
    }
    this.tick(dt, t);
    this.stoppedCount = this.trucks.filter((x) => x.state === "disabled" || x.state === "destroyed").length;
    if (this.trucks.some((x) => x.state === "arrived")) this.fail("كاميون دخل للنفق وفلت");
    if (this.stoppedCount === 3 && this.status === "running") this.status = "success";
  }

  wouldFinish(hit: HitInfo) {
    if (this.stoppedCount !== 2) return false;
    const v = hit.ref as Vehicle | undefined;
    if (!v || !this.trucks.includes(v) || v.state === "disabled" || v.state === "destroyed") return false;
    if (hit.kind === "vehicle-tire") return true;
    if (hit.kind === "vehicle-engine") return v.engineHits + 1 >= v.engineShots;
    return false;
  }
}
