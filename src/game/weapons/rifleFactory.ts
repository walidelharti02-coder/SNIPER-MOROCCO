// First-person sculpted sniper rifles (Atlas-M24 / Ghost-V9 / Sahara-50):
// multi-part gunmetal + matte polymer + glass, merged per material, with
// recoil spring, bolt-action cycling, muzzle-flash sprite and ejecting brass.
// Rendered in a separate overlay scene so it never clips into the world.

import * as THREE from "three";
import type { RifleId } from "../types";
import { withHeat } from "../graphics/vision";
import { MergeBuilder } from "../world/structures";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

interface Shell {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
}

export class RifleView {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(55, 1, 0.01, 10);
  private root = new THREE.Group();
  private gun = new THREE.Group();
  private bolt = new THREE.Group();
  private flash: THREE.Sprite;
  private flashLight: THREE.PointLight;
  private shells: Shell[] = [];
  private meshes: THREE.Mesh[] = [];
  private mats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private recoil = 0;
  private recoilVel = 0;
  private cycleT = -1;
  private cycleDur = 1;
  private flashT = 0;
  private ejected = false;
  private muzzleZ: number;
  private scopedAmt = 0;

  constructor(id: RifleId, env: THREE.Texture, flashTex: THREE.Texture) {
    this.scene.environment = env;
    this.scene.add(new THREE.HemisphereLight("#cfd8e6", "#2a2520", 1.2));
    const key = new THREE.DirectionalLight("#fff4e0", 2.2);
    key.position.set(1, 2, 1.5);
    this.scene.add(key);
    this.scene.add(this.camera);

    const polymerColor = id === "m24" ? "#3d4a2f" : id === "ghost" ? "#1d2024" : "#b89a6a";
    const metal = withHeat(new THREE.MeshPhysicalMaterial({ color: "#2b2d30", metalness: 0.92, roughness: 0.32, clearcoat: 0.3 }), 0.28);
    const polymer = withHeat(new THREE.MeshStandardMaterial({ color: polymerColor, roughness: 0.82, metalness: 0.05 }), 0.22);
    const glass = withHeat(new THREE.MeshPhysicalMaterial({ color: "#0c1a24", metalness: 0.2, roughness: 0.02, clearcoat: 1, iridescence: 0.6 }), 0.1);
    const accent = withHeat(new THREE.MeshPhysicalMaterial({ color: id === "sahara" ? "#8a6a3a" : "#3a3f45", metalness: 1, roughness: 0.25 }), 0.3);
    this.mats.push(metal, polymer, glass, accent);
    const mats = { metal, polymer, glass, accent };

    const heavy = id === "sahara";
    const len = heavy ? 1.0 : 0.82;
    const r = heavy ? 0.018 : 0.012;
    const mb = new MergeBuilder();
    // barrel (+ fluting rings), receiver, rail
    mb.cylinder("metal", r, r * 1.25, len, 0, 0, -len / 2 - 0.12, 16, false, Math.PI / 2);
    for (let k = 0; k < 6; k++) mb.cylinder("accent", r * 1.3, r * 1.3, 0.008, 0, 0, -0.2 - k * 0.07, 12, false, Math.PI / 2);
    mb.box("metal", 0.055, 0.06, 0.32, 0, 0.005, 0.02, 0, false, 0.2);
    mb.box("accent", 0.03, 0.012, 0.36, 0, 0.042, 0.0, 0, false, 0.2);
    // muzzle device
    if (id === "ghost") {
      mb.cylinder("polymer", 0.024, 0.024, 0.26, 0, 0, -len - 0.24, 18, false, Math.PI / 2);
      this.muzzleZ = -len - 0.38;
    } else if (heavy) {
      mb.box("metal", 0.06, 0.04, 0.1, 0, 0, -len - 0.16, 0, false, 0.1);
      this.muzzleZ = -len - 0.22;
    } else {
      mb.cylinder("metal", 0.016, 0.016, 0.06, 0, 0, -len - 0.14, 12, false, Math.PI / 2);
      this.muzzleZ = -len - 0.18;
    }
    // stock / chassis
    const stock = new THREE.Shape();
    stock.moveTo(0.18, -0.02);
    stock.lineTo(0.5, -0.03);
    stock.lineTo(0.56, -0.15);
    stock.lineTo(0.48, -0.17);
    stock.quadraticCurveTo(0.34, -0.09, 0.2, -0.1);
    stock.lineTo(0.12, -0.12);
    stock.lineTo(0.08, -0.04);
    stock.lineTo(-0.42, -0.035);
    stock.lineTo(-0.42, 0.0);
    stock.lineTo(0.18, 0.0);
    const sg = new THREE.ExtrudeGeometry(stock, { depth: 0.05, bevelEnabled: true, bevelSize: 0.006, bevelThickness: 0.006, bevelSegments: 2 });
    sg.translate(0, 0, -0.025).rotateY(-Math.PI / 2);
    mb.add("polymer", sg);
    mb.box("polymer", 0.03, 0.09, 0.04, 0, -0.1, 0.1, 0, false, 0.1); // grip
    mb.box("metal", 0.04, 0.07, 0.07, 0, -0.07, -0.06, 0, false, 0.1); // magazine
    mb.box("accent", 0.008, 0.025, 0.04, 0, -0.045, 0.03, 0, false, 0.1); // trigger guard
    // bipod
    for (const s of [-1, 1]) mb.cylinder("metal", 0.006, 0.006, 0.2, s * 0.03, -0.1, -0.46, 8, false, 0.25 * s, 0.35 * s);
    // scope: tube, bells, turrets, mounts
    const sy = 0.095;
    mb.cylinder("metal", 0.017, 0.017, 0.34, 0, sy, -0.04, 18, false, Math.PI / 2);
    mb.cylinder("metal", 0.032, 0.02, 0.1, 0, sy, -0.25, 18, false, Math.PI / 2);
    mb.cylinder("metal", 0.02, 0.026, 0.07, 0, sy, 0.16, 18, false, Math.PI / 2);
    mb.cylinder("accent", 0.012, 0.012, 0.035, 0, sy + 0.028, -0.03, 12, false);
    mb.cylinder("accent", 0.012, 0.012, 0.035, 0.028, sy, -0.03, 12, false, 0, Math.PI / 2);
    for (const z of [-0.12, 0.06]) mb.box("metal", 0.028, 0.05, 0.02, 0, 0.065, z, 0, false, 0.1);
    mb.cylinder("glass", 0.029, 0.029, 0.004, 0, sy, -0.302, 18, false, Math.PI / 2);
    mb.cylinder("glass", 0.023, 0.023, 0.004, 0, sy, 0.197, 18, false, Math.PI / 2);
    this.meshes = mb.build(mats, { cast: false, receive: false });
    this.meshes.forEach((m) => this.gun.add(m));

    // bolt handle (animated)
    const handleGeo = new THREE.CylinderGeometry(0.006, 0.006, 0.07, 8).rotateZ(Math.PI / 2).translate(0.035, 0, 0);
    const knobGeo = new THREE.SphereGeometry(0.013, 12, 8).translate(0.072, 0, 0);
    this.geos.push(handleGeo, knobGeo);
    const boltGeo = mergeGeometries([handleGeo.toNonIndexed(), knobGeo.toNonIndexed()]) ?? handleGeo;
    this.geos.push(boltGeo);
    this.bolt.add(new THREE.Mesh(boltGeo, accent));
    this.bolt.position.set(0.02, 0.02, 0.1);
    this.gun.add(this.bolt);

    // muzzle flash
    const flashMat = new THREE.SpriteMaterial({ map: flashTex, color: "#ffffff", blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
    this.mats.push(flashMat);
    this.flash = new THREE.Sprite(flashMat);
    this.flash.position.set(0, 0, this.muzzleZ - 0.08);
    this.flash.scale.setScalar(heavy ? 0.45 : 0.32);
    this.flash.visible = false;
    this.gun.add(this.flash);
    this.flashLight = new THREE.PointLight("#ffb35a", 0, 3, 2);
    this.flashLight.position.set(0, 0, this.muzzleZ);
    this.gun.add(this.flashLight);

    // brass casings pool
    const caseGeo = new THREE.CylinderGeometry(0.0055, 0.0055, 0.05, 10).rotateX(Math.PI / 2);
    const brass = new THREE.MeshPhysicalMaterial({ color: "#d4a243", metalness: 1, roughness: 0.2 });
    this.geos.push(caseGeo);
    this.mats.push(brass);
    for (let i = 0; i < 4; i++) {
      const mesh = new THREE.Mesh(caseGeo, brass);
      mesh.visible = false;
      this.scene.add(mesh);
      this.shells.push({ mesh, vel: new THREE.Vector3(), spin: new THREE.Vector3(), life: 0 });
    }

    this.root.add(this.gun);
    this.root.position.set(0.17, -0.19, -0.42);
    this.root.rotation.y = 0.04;
    this.camera.add(this.root);
  }

  /** swap the procedural rifle for a loaded GLB (barrel along -Z) */
  useModel(model: THREE.Group) {
    this.meshes.forEach((m) => (m.visible = false));
    model.position.z -= 0.3;
    this.gun.add(model);
    const glbBolt = model.getObjectByName("bolt") ?? model.getObjectByName("Bolt");
    if (glbBolt) {
      this.bolt.visible = false;
      this.glbBolt = glbBolt;
    } else this.bolt.visible = true;
    this.glbModel = model;
  }

  private glbBolt: THREE.Object3D | null = null;
  private glbModel: THREE.Object3D | null = null;

  setAspect(a: number) {
    this.camera.aspect = a;
    this.camera.updateProjectionMatrix();
  }

  fire(cycle: number) {
    this.recoilVel += 2.6;
    this.flashT = 0.06;
    this.flash.material.rotation = Math.random() * Math.PI;
    this.cycleT = 0.18;
    this.cycleDur = cycle;
    this.ejected = false;
  }

  get cycling() {
    return this.cycleT >= 0;
  }

  private eject() {
    const s = this.shells.find((x) => x.life <= 0) ?? this.shells[0];
    const p = new THREE.Vector3(0.05, 0.03, 0.08);
    this.gun.localToWorld(p);
    this.camera.worldToLocal(p);
    s.mesh.position.copy(p);
    this.camera.add(s.mesh);
    s.vel.set(1.2 + Math.random() * 0.4, 1.4, 0.2);
    s.spin.set(Math.random() * 20, Math.random() * 30, 10);
    s.life = 0.9;
    s.mesh.visible = true;
  }

  /** sway in radians; scoped 0..1 hides the rifle (scope eyepiece view) */
  update(dt: number, swayX: number, swayY: number, scoped: number) {
    // recoil spring
    this.recoilVel += (-this.recoil * 120 - this.recoilVel * 14) * dt;
    this.recoil += this.recoilVel * dt;
    this.scopedAmt += (scoped - this.scopedAmt) * (1 - Math.exp(-dt * 12));
    this.gun.position.set(0, -this.scopedAmt * 0.35, this.recoil * 0.06);
    this.gun.rotation.set(this.recoil * 0.12 + swayY * 2, swayX * 2, -this.recoil * 0.03);
    this.root.visible = this.scopedAmt < 0.95;

    // bolt cycle: lift → back → forward → down
    if (this.cycleT >= 0) {
      this.cycleT += dt;
      const f = this.cycleT / this.cycleDur;
      const lift = f < 0.2 ? f / 0.2 : f > 0.8 ? 1 - (f - 0.8) / 0.2 : 1;
      const back = f < 0.2 ? 0 : f < 0.5 ? (f - 0.2) / 0.3 : f < 0.8 ? 1 - (f - 0.5) / 0.3 : 0;
      this.bolt.rotation.z = lift * 1.1;
      this.bolt.position.z = 0.1 + back * 0.09;
      if (this.glbBolt) this.glbBolt.rotation.z = lift * 1.1;
      if (back > 0.9 && !this.ejected) {
        this.ejected = true;
        this.eject();
      }
      if (f >= 1) {
        this.cycleT = -1;
        this.bolt.rotation.z = 0;
        this.bolt.position.z = 0.1;
      }
    }
    // flash
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flash.visible = true;
      this.flashLight.intensity = 8;
    } else {
      this.flash.visible = false;
      this.flashLight.intensity = 0;
    }
    for (const s of this.shells) {
      if (s.life <= 0) continue;
      s.life -= dt;
      s.vel.y -= 6 * dt;
      s.mesh.position.addScaledVector(s.vel, dt * 0.35);
      s.mesh.rotation.x += s.spin.x * dt;
      s.mesh.rotation.y += s.spin.y * dt;
      if (s.life <= 0) s.mesh.visible = false;
    }
  }

  dispose() {
    if (this.glbModel) {
      this.glbModel.traverse((n) => {
        if (n instanceof THREE.Mesh) {
          n.geometry.dispose();
          (Array.isArray(n.material) ? n.material : [n.material]).forEach((m) => m.dispose());
        }
      });
    }
    this.meshes.forEach((m) => m.geometry.dispose());
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
    this.flashLight.dispose();
  }
}
