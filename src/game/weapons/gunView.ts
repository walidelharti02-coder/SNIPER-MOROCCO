// First-person assault weapons (Atlas AR-7 / Derb-9): procedural multi-part
// PBR models (merged per material, ~6 draw calls), gloved hands, holographic
// red-dot, recoil spring, ADS blend, magazine-drop reload, weapon raise /
// lower, muzzle flash + light. Lives in the RifleView overlay scene/camera.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { withHeat } from "../graphics/vision";
import { MergeBuilder } from "../world/structures";
import type { GunDef } from "./guns";

const HIP = new THREE.Vector3(0.15, -0.17, -0.36);
const ADS_Y = -0.082;

export class GunView {
  readonly root = new THREE.Group();
  private gun = new THREE.Group();
  private mag = new THREE.Group();
  private flash: THREE.Sprite;
  private flashLight: THREE.PointLight;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];
  private recoil = 0;
  private recoilVel = 0;
  private kickX = 0;
  private adsAmt = 0;
  private reloadT = -1;
  private reloadDur = 2;
  private raise = 1;
  private flashT = 0;
  private t = 0;
  private muzzleZ: number;
  private magBase = new THREE.Vector3();
  readonly def: GunDef;

  constructor(def: GunDef, parent: THREE.Object3D, flashTex: THREE.Texture) {
    this.def = def;
    const smg = def.cls === "smg";
    const metal = withHeat(new THREE.MeshPhysicalMaterial({ color: "#4a4d52", metalness: 0.85, roughness: 0.38, clearcoat: 0.25 }), 0.3);
    const polymer = withHeat(new THREE.MeshStandardMaterial({ color: def.color, roughness: 0.78, metalness: 0.05 }), 0.22);
    const accent = withHeat(new THREE.MeshPhysicalMaterial({ color: smg ? "#4a4f57" : "#6b5a3a", metalness: 0.85, roughness: 0.3 }), 0.28);
    // plain tinted glass: a transmissive lens would refract the empty overlay buffer (black)
    const glass = new THREE.MeshPhysicalMaterial({ color: "#bfe4ff", metalness: 0, roughness: 0.04, clearcoat: 1, transparent: true, opacity: 0.14, depthWrite: false });
    const dot = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 0.25, 0.2), toneMapped: false });
    this.mats.push(metal, polymer, accent, glass, dot);

    const mb = new MergeBuilder();
    const len = smg ? 0.2 : 0.38;
    // receiver, top rail, handguard, barrel, muzzle device
    mb.box("metal", 0.05, 0.065, smg ? 0.26 : 0.3, 0, 0, 0.02, 0, false, 0.2);
    mb.box("accent", 0.026, 0.012, smg ? 0.28 : 0.42, 0, 0.04, -0.03, 0, false, 0.2);
    for (let k = 0; k < (smg ? 8 : 14); k++) mb.box("metal", 0.03, 0.006, 0.008, 0, 0.049, 0.1 - k * 0.026, 0, false, 0.1);
    if (!smg) {
      mb.box("polymer", 0.056, 0.058, 0.24, 0, 0.0, -0.24, 0, false, 0.2);
      for (let k = 0; k < 5; k++) mb.box("accent", 0.058, 0.01, 0.024, 0, -0.012, -0.15 - k * 0.042, 0, false, 0.1);
    }
    mb.cylinder("metal", 0.0095, 0.0095, len, 0, 0.004, -0.13 - len / 2, 12, false, Math.PI / 2);
    if (smg) {
      mb.cylinder("metal", 0.02, 0.02, 0.17, 0, 0.004, -0.38, 16, false, Math.PI / 2); // integral suppressor
      this.muzzleZ = -0.47;
    } else {
      mb.cylinder("accent", 0.014, 0.014, 0.06, 0, 0.004, -0.55, 10, false, Math.PI / 2);
      for (let k = 0; k < 3; k++) mb.box("metal", 0.03, 0.004, 0.006, 0, 0.004, -0.535 - k * 0.015, 0, false, 0.1);
      this.muzzleZ = -0.6;
    }
    // pistol grip, trigger guard, stock
    const grip = new THREE.BoxGeometry(0.032, 0.095, 0.042);
    grip.rotateX(0.32).translate(0, -0.075, 0.1);
    mb.add("polymer", grip);
    mb.box("accent", 0.008, 0.03, 0.05, 0, -0.045, 0.045, 0, false, 0.1);
    if (smg) {
      mb.box("metal", 0.012, 0.012, 0.22, 0.02, 0.0, 0.26, 0, false, 0.1);
      mb.box("metal", 0.012, 0.012, 0.22, -0.02, 0.0, 0.26, 0, false, 0.1);
      mb.box("polymer", 0.05, 0.08, 0.02, 0, -0.02, 0.37, 0, false, 0.1);
    } else {
      mb.cylinder("metal", 0.014, 0.014, 0.14, 0, 0.0, 0.22, 10, false, Math.PI / 2);
      const st = new THREE.Shape();
      st.moveTo(0, 0.025);
      st.lineTo(0.18, 0.03);
      st.lineTo(0.2, -0.085);
      st.lineTo(0.16, -0.09);
      st.lineTo(0.04, -0.035);
      st.lineTo(0, -0.03);
      const sg = new THREE.ExtrudeGeometry(st, { depth: 0.045, bevelEnabled: true, bevelSize: 0.004, bevelThickness: 0.004, bevelSegments: 1 });
      sg.translate(0, 0, -0.0225).rotateY(-Math.PI / 2).translate(0, 0, 0.24);
      mb.add("polymer", sg);
    }
    // holographic / red-dot sight
    const sy = 0.075;
    mb.box("metal", 0.04, 0.012, 0.07, 0, 0.052, -0.02, 0, false, 0.1);
    if (smg) {
      mb.cylinder("metal", 0.019, 0.019, 0.05, 0, sy, -0.02, 18, false, Math.PI / 2);
    } else {
      mb.box("metal", 0.05, 0.006, 0.075, 0, sy + 0.026, -0.02, 0, false, 0.1);
      mb.box("metal", 0.006, 0.05, 0.075, 0.023, sy, -0.02, 0, false, 0.1);
      mb.box("metal", 0.006, 0.05, 0.075, -0.023, sy, -0.02, 0, false, 0.1);
      mb.box("metal", 0.05, 0.012, 0.075, 0, sy - 0.022, -0.02, 0, false, 0.1);
    }
    mb.box("glass", 0.04, 0.04, 0.002, 0, sy, -0.05, 0, false, 0.1);
    mb.add("dot", new THREE.SphereGeometry(0.0011, 6, 4).translate(0, sy, -0.051));
    for (const m of mb.build({ metal, polymer, accent, glass, dot }, { cast: false, receive: false })) {
      m.renderOrder = m.material === glass ? 2 : 0;
      this.gun.add(m);
    }

    // magazine (animated on reload)
    const mmb = new MergeBuilder();
    if (smg) mmb.box("metal", 0.026, 0.16, 0.034, 0, -0.08, 0, 0, false, 0.1);
    else {
      for (let k = 0; k < 4; k++) {
        const seg = new THREE.BoxGeometry(0.03, 0.05, 0.06);
        seg.rotateX(-0.12 * k).translate(0, -0.025 - k * 0.045, 0.006 * k * k);
        mmb.add("metal", seg);
      }
    }
    for (const m of mmb.build({ metal: smg ? metal : polymer }, { cast: false, receive: false })) this.mag.add(m);
    this.magBase.set(0, -0.03, smg ? -0.02 : -0.06);
    this.mag.position.copy(this.magBase);
    this.gun.add(this.mag);

    this.buildHands(smg);

    const fm = new THREE.SpriteMaterial({ map: flashTex, color: "#ffffff", blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    this.mats.push(fm);
    this.flash = new THREE.Sprite(fm);
    this.flash.position.set(0, 0.004, this.muzzleZ - 0.05);
    this.flash.scale.setScalar(smg ? 0.12 : 0.22);
    this.flash.visible = false;
    this.gun.add(this.flash);
    this.flashLight = new THREE.PointLight("#ffb35a", 0, 3, 2);
    this.flashLight.position.set(0, 0, this.muzzleZ);
    this.gun.add(this.flashLight);

    this.root.add(this.gun);
    this.root.position.copy(HIP);
    this.root.visible = false;
    parent.add(this.root);
  }

  private buildHands(smg: boolean) {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
      g.translate(x, y, z);
      parts.push(g.index ? g.toNonIndexed() : g);
    };
    const finger = (l: number) => new THREE.CapsuleGeometry(0.0085, l, 3, 8);
    // right hand on the grip
    add(new THREE.CapsuleGeometry(0.03, 0.05, 4, 10).scale(1, 1, 0.75), 0.004, -0.085, 0.115, 0.35);
    for (let k = 0; k < 3; k++) add(finger(0.035), -0.026, -0.095 - k * 0.018, 0.09, 0, 0, Math.PI / 2);
    add(finger(0.045), -0.02, -0.05, 0.05, Math.PI / 2 - 0.2);
    add(new THREE.CylinderGeometry(0.034, 0.042, 0.3, 12), 0.03, -0.16, 0.27, 1.05, 0, 0.15);
    // support hand: AR handguard / SMG magwell
    const fz = smg ? -0.06 : -0.25;
    add(new THREE.CapsuleGeometry(0.03, 0.05, 4, 10).scale(1, 0.75, 1), 0, -0.05, fz, Math.PI / 2, 0, 0.2);
    for (let k = 0; k < 4; k++) add(finger(0.03), 0.03, -0.028, fz - 0.03 + k * 0.018, 0, 0, 0.5);
    add(new THREE.CylinderGeometry(0.036, 0.044, 0.4, 12), -0.06, -0.2, fz + 0.15, -0.9, 0, -0.45);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const glove = withHeat(new THREE.MeshPhysicalMaterial({ color: "#2f302b", roughness: 0.8, sheen: 0.6, sheenRoughness: 0.6, sheenColor: new THREE.Color("#6b6f66") }), 0.85);
    this.mats.push(glove);
    this.geos.push(merged);
    this.gun.add(new THREE.Mesh(merged, glove));
  }

  setActive(on: boolean) {
    this.root.visible = on;
    if (on) this.raise = 0;
  }

  get reloading() {
    return this.reloadT >= 0;
  }

  fire() {
    this.recoilVel += 1.4;
    this.kickX += (Math.random() - 0.5) * 0.02;
    this.flashT = 0.04;
    this.flash.material.rotation = Math.random() * Math.PI;
  }

  reload(dur: number) {
    this.reloadT = 0;
    this.reloadDur = dur;
  }

  /** ads 0..1, moving 0..1 (advancing between cover points), crouch 0..1 */
  update(dt: number, swayX: number, swayY: number, ads: number, moving: number) {
    this.t += dt;
    this.recoilVel += (-this.recoil * 260 - this.recoilVel * 22) * dt;
    this.recoil += this.recoilVel * dt;
    this.kickX *= Math.exp(-dt * 10);
    this.adsAmt += (ads - this.adsAmt) * (1 - Math.exp(-dt * 14));
    this.raise = Math.min(1, this.raise + dt * 3);
    const a = this.adsAmt;
    const bob = moving * (1 - a);
    const bx = Math.sin(this.t * 9) * 0.012 * bob;
    const by = Math.abs(Math.cos(this.t * 9)) * 0.014 * bob;
    const idle = Math.sin(this.t * 1.3) * 0.002 * (1 - a);
    // reload: tilt the gun, drop the mag, seat a new one
    let tilt = 0;
    if (this.reloadT >= 0) {
      this.reloadT += dt;
      const f = this.reloadT / this.reloadDur;
      tilt = Math.sin(Math.min(1, f) * Math.PI);
      const drop = f < 0.45 ? Math.min(1, f / 0.2) : f < 0.75 ? 1 - (f - 0.45) / 0.3 : 0;
      this.mag.position.set(this.magBase.x, this.magBase.y - drop * 0.35, this.magBase.z);
      this.mag.visible = !(f > 0.3 && f < 0.5);
      if (f >= 1) {
        this.reloadT = -1;
        this.mag.position.copy(this.magBase);
        this.mag.visible = true;
      }
    }
    const lower = (1 - this.raise) * 0.3;
    this.root.position.set(HIP.x * (1 - a) + bx, HIP.y * (1 - a) + ADS_Y * a + by + idle - lower - tilt * 0.04, HIP.z * (1 - a) - 0.2 * a);
    this.gun.position.set(0, 0, this.recoil * 0.07);
    this.gun.rotation.set(this.recoil * 0.12 + swayY * 2 * (1 - a * 0.6) - tilt * 0.35, swayX * 2 * (1 - a * 0.6) + this.kickX, -tilt * 0.6 + bx * 2);
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flash.visible = true;
      this.flashLight.intensity = 6;
    } else {
      this.flash.visible = false;
      this.flashLight.intensity = 0;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.root.traverse((n) => {
      if (n instanceof THREE.Mesh) n.geometry.dispose();
    });
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.flashLight.dispose();
  }
}
