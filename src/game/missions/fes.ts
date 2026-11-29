// Chapter 6 — Fes medina raid at golden hour. Bab Boujloud (blue zellige
// outside / green inside, three horseshoe arches), Place Boujloud market,
// Talaa Kebira alley, the Bou Inania minaret and the Nejjarine fountain
// square. Assault layout: 5 cover points, each engaging one enemy zone.
// Merged per material (~10 draw calls for the whole medina).

import * as THREE from "three";
import { applyPBR } from "../graphics/assetLibrary";
import { textileTexture, zelligeTexture } from "../graphics/textures";
import { withHeat } from "../graphics/vision";
import { makeRng } from "../math";
import type { HitInfo, ObjectiveView } from "../types";
import { Barrels } from "../world/actors";
import { MergeBuilder } from "../world/structures";
import { BaseScenario, v3, type ScenarioCtx } from "./scenarios";

const GATE_Z = -110;
const ZONE_LABELS = ["المراقبين فوق الباب", "ساحة بوجلود", "الطالعة الكبيرة", "ساحة النجارين"];

/** horseshoe arch opening (Marinid style: the arc closes below its centre) */
function horseshoe(path: THREE.Path, cx: number, w: number, spring: number) {
  const R = (w / 2) * 1.18;
  const d = Math.sqrt(R * R - (w * w) / 4);
  const a = Math.atan2(d, w / 2);
  path.moveTo(cx - w / 2, 0);
  path.lineTo(cx - w / 2, spring - d);
  path.absarc(cx, spring, R, Math.PI + a, -a, true);
  path.lineTo(cx + w / 2, 0);
  path.lineTo(cx - w / 2, 0);
}

const ARCHES: [number, number, number][] = [
  [0, 6, 6.6],
  [-10, 3.6, 4.4],
  [10, 3.6, 4.4],
];

function gateShape(inset: number) {
  const s = new THREE.Shape();
  const W = 17 - inset;
  s.moveTo(-W, inset * 0.6);
  s.lineTo(W, inset * 0.6);
  s.lineTo(W, 15 - inset);
  s.lineTo(-W, 15 - inset);
  s.lineTo(-W, inset * 0.6);
  for (const [cx, w, sp] of ARCHES) {
    const h = new THREE.Path();
    horseshoe(h, cx, w + inset * 1.2, sp);
    s.holes.push(h);
  }
  return s;
}

export class FesMedina extends BaseScenario {
  private reached = 0;
  private hostageKilled = false;

  constructor(ctx: ScenarioCtx) {
    super(ctx);
    const { world } = ctx;
    world.height = () => 0;
    this.detectionMul = 0;
    this.focus.set(0, 8, -100);
    this.focusRadius = 130;

    const zb = this.track(zelligeTexture("blue"));
    const zg = this.track(zelligeTexture("green"));
    zb.repeat.set(0.5, 0.5);
    zg.repeat.set(0.5, 0.5);
    const cloth = this.track(textileTexture());
    const mats: Record<string, THREE.Material> = {
      ground: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#9b8467", roughness: 0.9 }), 0.16)),
      plaster: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#d8b98f", roughness: 0.92 }), 0.14)),
      stone: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#c9ad86", roughness: 0.85 }), 0.13)),
      zBlue: this.mat(withHeat(new THREE.MeshPhysicalMaterial({ map: zb, roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.2 }), 0.12)),
      zGreen: this.mat(withHeat(new THREE.MeshPhysicalMaterial({ map: zg, roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.2 }), 0.12)),
      wood: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#5a3820", roughness: 0.75 }), 0.18)),
      cloth: this.mat(withHeat(new THREE.MeshStandardMaterial({ map: cloth, roughness: 0.95, side: THREE.DoubleSide }), 0.2)),
      lamp: this.mat(withHeat(new THREE.MeshStandardMaterial({ color: "#ffd59a", emissive: "#ffae48", emissiveIntensity: 3 }), 0.8)),
    };
    const mb = new MergeBuilder(world);
    const rng = makeRng(611);

    // ---------------------------------------------------------- ground
    mb.box("ground", 260, 1, 420, 0, -0.5, -120, 0, false, 6);

    // ---------------------------------------------------------- Bab Boujloud
    const gate = new THREE.ExtrudeGeometry(gateShape(0), { depth: 6, bevelEnabled: false, curveSegments: 18 });
    gate.translate(0, 0, GATE_Z - 3);
    mb.add("stone", gate);
    // blue zellige façade (outside) and green (medina side), inset in a stone frame
    const front = new THREE.ExtrudeGeometry(gateShape(1.1), { depth: 0.12, bevelEnabled: false, curveSegments: 18 });
    front.translate(0, 0, GATE_Z + 3);
    mb.add("zBlue", front);
    const back = new THREE.ExtrudeGeometry(gateShape(1.1), { depth: 0.12, bevelEnabled: false, curveSegments: 18 });
    back.translate(0, 0, GATE_Z - 3.12);
    mb.add("zGreen", back);
    // collision: piers + spandrels (bullets pass through the arches)
    for (const [x0, x1] of [[-17, -11.8], [-8.2, -3], [3, 8.2], [11.8, 17]] as const) world.addBox(v3((x0 + x1) / 2, 7.5, GATE_Z), v3((x1 - x0) / 2, 7.5, 3));
    world.addBox(v3(0, 12.6, GATE_Z), v3(3, 2.4, 3));
    for (const s of [-1, 1]) world.addBox(v3(s * 10, 11, GATE_Z), v3(1.8, 4, 3));
    // crenellations + green tile cornice
    mb.box("zGreen", 35, 0.5, 6.6, 0, 15.1, GATE_Z, 0, false, 2);
    for (let x = -16.5; x <= 16.5; x += 1.5) mb.box("stone", 0.8, 1.1, 0.8, x, 15.9, GATE_Z + 2.8, 0, false, 2);
    // city walls (rammed earth) either side
    for (const s of [-1, 1]) {
      mb.box("plaster", 60, 12, 4, s * 47, 6, GATE_Z, 0, true, 6);
      for (let x = 18; x < 77; x += 2.2) mb.box("plaster", 1, 1.2, 1, s * x, 12.6, GATE_Z + 1.5, 0, false, 2);
    }

    // ---------------------------------------------------------- houses
    const house = (x: number, z: number, w: number, d: number, h: number) => {
      mb.box("plaster", w, h, d, x, h / 2, z, 0, true, 5);
      mb.box("plaster", w + 0.2, 0.7, d + 0.2, x, h + 0.35, z, 0, false, 5); // parapet
      // wooden mashrabiya windows + door
      const face = Math.sign(-x) || 1;
      for (let k = 0; k < Math.floor(d / 5); k++) {
        const wz = z - d / 2 + 2.5 + k * 5;
        if (h > 7 && rng() < 0.7) mb.box("wood", 0.25, 1.4, 1.1, x + face * (w / 2 + 0.1), h * 0.62, wz, 0, false, 1);
      }
      if (rng() < 0.6) mb.box("wood", 0.15, 2.4, 1.4, x + face * (w / 2 + 0.05), 1.2, z + (rng() - 0.5) * d * 0.5, 0, false, 1);
    };
    // around Place Boujloud
    for (let z = -16; z > -100; z -= 12) {
      house(-38, z, 14, 11.6, 8 + rng() * 6);
      house(38, z, 14, 11.6, 8 + rng() * 6);
    }
    // overwatch house (player roof at 12 m) + its neighbours
    house(0, 6, 16, 12, 12);
    house(-17, 6, 14, 12, 10);
    house(17, 6, 14, 12, 11);
    // Talaa Kebira: a 7 m alley of 3-storey houses
    for (let z = -118; z > -178; z -= 9) {
      house(-11, z - 4.5, 13, 8.8, 9 + rng() * 4);
      house(11, z - 4.5, 13, 8.8, 9 + rng() * 4);
    }
    // Nejjarine square
    for (let z = -180; z > -216; z -= 9) {
      house(-22, z - 4.5, 14, 8.8, 10 + rng() * 3);
      house(22, z - 4.5, 14, 8.8, 10 + rng() * 3);
    }
    mb.box("plaster", 46, 13, 6, 0, 6.5, -222, 0, true, 5);
    // Nejjarine fountain: zellige panel, carved cedar canopy, stone basin
    mb.box("zBlue", 6, 4.2, 0.2, 0, 3.1, -218.9, 0, false, 2);
    mb.box("wood", 8, 0.5, 1.8, 0, 5.6, -218.2, 0, false, 1);
    mb.box("zGreen", 8.4, 0.25, 2, 0, 6, -218.1, 0, false, 2);
    mb.box("stone", 4.4, 0.9, 1.4, 0, 0.45, -218, 0, true, 2);
    // overhead cedar beams + balconies over the alley
    for (let z = -126; z > -176; z -= 13) mb.box("wood", 9, 0.35, 0.35, 0, 7.6 + rng() * 1.5, z, 0, false, 1);
    mb.box("wood", 3.2, 0.25, 1.6, 4.6, 6.6, -152, 0, false, 1);
    mb.box("wood", 3.2, 0.25, 1.6, -15, 6.1, -190, 0, false, 1);

    // ---------------------------------------------------------- Bou Inania minaret
    const mx = -18;
    const mz = -150;
    mb.box("plaster", 5.4, 30, 5.4, mx, 15, mz, 0, true, 4);
    for (const y of [12, 19, 26]) for (const s of [-1, 1]) {
      mb.box("zGreen", 4.2, 4.5, 0.12, mx, y, mz + s * 2.76, 0, false, 2);
      mb.box("zGreen", 0.12, 4.5, 4.2, mx + s * 2.76, y, mz, 0, false, 2);
    }
    mb.box("zGreen", 6, 0.5, 6, mx, 30.25, mz, 0, false, 2);
    for (let x = -2.5; x <= 2.5; x += 1.25) for (const s of [-1, 1]) {
      mb.box("stone", 0.6, 1, 0.6, mx + x, 31, mz + s * 2.7, 0, false, 1);
      mb.box("stone", 0.6, 1, 0.6, mx + s * 2.7, 31, mz + x, 0, false, 1);
    }
    mb.box("plaster", 2.4, 4.4, 2.4, mx, 32.7, mz, 0, false, 2);
    mb.box("zGreen", 2.8, 0.4, 2.8, mx, 35, mz, 0, false, 2);
    mb.cylinder("lamp", 0.12, 0.12, 2.2, mx, 36.3, mz, 6, false);
    for (const y of [36.6, 37.1, 37.5]) mb.cylinder("lamp", 0.22, 0.22, 0.32, mx, y, mz, 8, false);

    // ---------------------------------------------------------- market (cover)
    const stall = (x: number, z: number, yaw: number) => {
      mb.box("wood", 3.2, 1.1, 1.3, x, 0.55, z, yaw, true, 1);
      for (const sx of [-1.5, 1.5]) mb.box("wood", 0.12, 2.6, 0.12, x + Math.cos(yaw) * sx, 1.3, z - Math.sin(yaw) * sx, yaw, false, 1);
      const aw = new THREE.PlaneGeometry(3.6, 2.2).rotateX(-Math.PI / 2 + 0.25).rotateY(yaw).translate(x, 2.65, z);
      mb.add("cloth", aw);
    };
    stall(-2, -66, 0); // cover at position 1
    stall(-10, -46, 0.2);
    stall(12, -52, -0.15);
    stall(-9, -92, 0.1);
    stall(10, -97, -0.1);
    stall(17, -84, 0.4);
    stall(-1, -167, 0); // cover at position 3
    // hanging rugs on the alley walls
    for (let z = -124; z > -176; z -= 7) {
      const s = rng() < 0.5 ? -1 : 1;
      mb.add("cloth", new THREE.PlaneGeometry(1.6, 2.4).rotateY((s * Math.PI) / 2).translate(s * -4.45, 3.2, z));
    }
    // fountain basin in the square (cover at position 4)
    mb.box("stone", 3, 0.95, 3, 0, 0.47, -200.5, 0, true, 2);
    // lanterns
    const lamps: THREE.Vector3[] = [];
    for (let z = -122; z > -214; z -= 10) for (const s of [-1, 1]) lamps.push(v3(s * (z < -178 ? 14.9 : 4.4), 4.2, z + (s > 0 ? 5 : 0)));
    for (const p of [v3(-5, 7.5, GATE_Z + 3.4), v3(5, 7.5, GATE_Z + 3.4), v3(-30, 5, -40), v3(30, 5, -60)]) lamps.push(p);
    for (const p of lamps) {
      mb.box("lamp", 0.28, 0.42, 0.28, p.x, p.y, p.z, 0, false, 1);
      mb.box("wood", 0.06, 0.6, 0.06, p.x, p.y + 0.5, p.z, 0, false, 1);
    }

    // the ground only receives (a 260 m slab self-shadowing = acne)
    for (const m of this.staticMeshes(mb, mats)) if (m.name === "static:ground") m.castShadow = false;
    void applyPBR(mats.plaster as THREE.MeshStandardMaterial, "patterned_clay_plaster", { repeat: 0.35, tint: "#e3c79c", normalScale: 1.1 });
    void applyPBR(mats.stone as THREE.MeshStandardMaterial, "patterned_clay_plaster", { repeat: 0.5, tint: "#d6bb92" });
    void applyPBR(mats.ground as THREE.MeshStandardMaterial, "aerial_rocks_02", { repeat: 1.2, tint: "#e0cfb0", roughness: 0.9, normalScale: 0.7 });

    // warm lantern pools: a few real lights, the rest are emissive + bloom
    for (const p of [v3(0, 4.2, -150), v3(0, 4.5, -200)]) {
      const l = new THREE.PointLight("#ffae58", 6, 26, 1.8);
      l.position.copy(p);
      this.add(l);
    }

    // props: crates + gas cylinders (explosive)
    const crates: { p: THREE.Vector3; yaw: number }[] = [];
    for (const [cx, cz] of [[6, -72], [-14, -80], [3, -142], [-3, -186], [9, -206]] as const)
      for (let k = 0; k < 3; k++) crates.push({ p: v3(cx + (k % 2) * 1.3, Math.floor(k / 2) * 0.75, cz), yaw: k * 0.3 });
    this.props("wooden_military_crate", v3(1.2, 0.75, 0.75), crates, { heat: 0.2 });
    this.barrels = new Barrels([v3(-6.5, 0, -97), v3(-7.5, 0, -97.6), v3(2.8, 0, -145), v3(-12, 0, -203), v3(11, 0, -96)]);
    this.add(this.barrels.mesh);

    // golden-hour shafts through the gate + dusty medina air
    const sh = this.addShafts(8);
    for (const [cx] of ARCHES) sh.add(v3(cx, 9, GATE_Z - 6), v3(cx + 3, 0, GATE_Z + 8), 0.28, "#ffcf8a", 0.4);
    sh.add(v3(-8, 14, -150), v3(-2, 0, -146), 0.22, "#ffc07a", 0.35);
    this.shaftIntensity = 0.8;
    sh.setIntensity(this.shaftIntensity);
    this.addWisps(v3(0, 0, -110), v3(80, 4, 200), 40, "#d9b48a", 0.14, 30, v3(0.4, 0, -0.2));

    // ---------------------------------------------------------- forces
    const g = ctx.guards;
    const add = (zone: number, p: THREE.Vector3, cover?: THREE.Vector3, waypoints?: THREE.Vector3[], tag = "guard") =>
      g.add({ pos: p, zone, outfit: 2, tag, cover: cover ?? null, waypoints, speed: 1.1 });
    // zone 0: lookouts (sniper work from the roof)
    add(0, v3(-6, 15.35, GATE_Z + 1.5), undefined, [v3(-6, 15.35, GATE_Z + 1.5), v3(-13, 15.35, GATE_Z + 1.5)]);
    add(0, v3(7, 15.35, GATE_Z + 1.5), undefined, [v3(7, 15.35, GATE_Z + 1.5), v3(13, 15.35, GATE_Z + 1.5)]);
    add(0, v3(-34, 12.8, -76));
    add(0, v3(33, 13.4, -88));
    add(0, v3(5, 0, -84), undefined, [v3(5, 0, -84), v3(-6, 0, -76), v3(2, 0, -100)]);
    // zone 1: Place Boujloud
    add(1, v3(-9, 0, -95), v3(-9, 0, -93.4));
    add(1, v3(10, 0, -100), v3(10, 0, -98.6));
    add(1, v3(0, 0, -108), v3(-4.2, 0, -107));
    add(1, v3(17, 0, -88), v3(16.6, 0, -85.6));
    add(1, v3(-31, 9.5, -64));
    // zone 2: Talaa Kebira
    add(2, v3(-2.6, 0, -138), v3(-3.2, 0, -140));
    add(2, v3(3, 0, -146), v3(3, 0, -143.6));
    add(2, v3(4.6, 6.85, -152));
    add(2, v3(-2.5, 0, -160), v3(-3.4, 0, -158));
    // zone 3: Nejjarine square + hostage
    add(3, v3(-8, 0, -200), v3(-9, 0, -205));
    add(3, v3(8, 0, -204), v3(9.5, 0, -206));
    add(3, v3(-1.5, 0, -209), v3(-2.5, 0, -211), undefined, "leader");
    add(3, v3(-15, 6.35, -190));
    g.add({ pos: v3(2.5, 0, -211.5), outfit: 3, tag: "hostage", zone: 3, yaw: 0 });
  }

  private left(zone: number) {
    return this.ctx.guards.guards.filter((x) => x.alive && x.zone === zone && x.tag !== "hostage").length;
  }

  private total(zone: number) {
    return this.ctx.guards.guards.filter((x) => x.zone === zone && x.tag !== "hostage").length;
  }

  onEvent(e: string, ref?: unknown) {
    if (e === "advance") this.reached = ref as number;
  }

  onHit(hit: HitInfo) {
    if (hit.kind === "hostage") {
      this.hostageKilled = true;
      this.fail("الرهينة تقتلات");
    }
  }

  objectives(): ObjectiveView[] {
    return ZONE_LABELS.map((label, z) => {
      const left = this.left(z);
      const tot = this.total(z);
      const state = z === 3 && this.hostageKilled ? "failed" : left === 0 ? "done" : "active";
      return { id: `z${z}`, label: z === 3 ? "حرر الرهينة فساحة النجارين" : `صفّي ${label}`, state, progress: `${tot - left}/${tot}` };
    });
  }

  update(dt: number, t: number) {
    this.tick(dt, t);
    if (this.status !== "running") return;
    if (this.hostageKilled) return;
    if ([0, 1, 2, 3].every((z) => this.left(z) === 0)) this.status = "success";
    void this.reached;
  }
}
