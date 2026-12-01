// AAA first-person rifle (modern procedural models, see sniperModels.ts)
// "bolt_action_rifle_7_62" (real diffuse / normal / ARM maps) upgraded to
// clearcoated physical PBR, curved transmissive scope glass (ior 1.5),
// sculpted gloved hands, idle micro-sway, recoil kick, an animated
// two-part bolt, muzzle flash + smoke wisps, scope glint and physically
// spinning brass (the model's own 7.62×54 cartridge).
// A procedural multi-part rifle is built first so something sharp is on
// screen instantly; a user GLB (public/models/weapons) overrides both.
// Rendered in its own overlay scene so it never clips into the world.

import * as THREE from "three";
import type { RifleId } from "../types";
import { withHeat } from "../graphics/vision";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { buildSniper } from "./sniperModels";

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
  private bolt: THREE.Group;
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

    // detailed modern rifle (merged per material) + animated bolt / charging handle
    const model = buildSniper(id);
    model.meshes.forEach((m) => this.gun.add(m));
    this.mats.push(...model.materials);
    this.meshes = model.meshes;
    this.muzzleZ = model.muzzleZ;
    this.lensPos.copy(model.lens);
    this.bolt = model.bolt;
    this.boltZ0 = model.bolt.position.z;
    this.semiAuto = id === "sahara";
    this.gun.add(this.bolt);
    const heavy = id === "sahara";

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
    // concept framing: rifle enters bottom-right, muzzle toward the centre, slight cant
    this.root.position.set(0.2, -0.165, -0.56);
    this.root.rotation.set(0.035, 0.11, -0.05);
    this.camera.add(this.root);

    this.buildHands();
    this.buildSmokeAndGlint(flashTex);
    this.glint.position.copy(this.lensPos).add(new THREE.Vector3(0, 0, -0.003));
  }

  private lensPos = new THREE.Vector3();
  private boltZ0 = 0.1;
  private semiAuto = false;

  // ------------------------------------------------ gloved hands (1 draw)
  private buildHands() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
      g.translate(x, y, z);
      parts.push(g.index ? g.toNonIndexed() : g);
    };
    const finger = (len: number) => new THREE.CapsuleGeometry(0.0085, len, 3, 8);
    // right hand on the pistol grip, index finger along the trigger guard
    add(new THREE.CapsuleGeometry(0.03, 0.05, 4, 10).scale(1, 1, 0.75), 0.004, -0.085, 0.17, 0.35, 0, 0);
    for (let k = 0; k < 3; k++) add(finger(0.035), -0.026 + k * 0.001, -0.1 - k * 0.018, 0.145, 0, 0, Math.PI / 2);
    add(finger(0.045), -0.02, -0.055, 0.105, Math.PI / 2 - 0.2, 0, 0); // trigger finger
    add(finger(0.04), 0.03, -0.045, 0.15, 0.4, 0, -0.5); // thumb over the stock
    add(new THREE.CylinderGeometry(0.034, 0.042, 0.32, 12), 0.03, -0.17, 0.34, 1.05, 0, 0.15); // sleeve
    // (support hand rests on the rear monopod, out of frame — like the concept shot)
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const tan = this.semiAuto;
    const glove = withHeat(
      new THREE.MeshPhysicalMaterial({ color: tan ? "#7d6a4f" : "#2b2d2a", roughness: 0.82, metalness: 0, sheen: 0.7, sheenRoughness: 0.55, sheenColor: new THREE.Color(tan ? "#b59f7c" : "#6b6f66") }),
      0.85,
    );
    this.mats.push(glove);
    this.geos.push(merged);
    this.hands = new THREE.Mesh(merged, glove);
    this.gun.add(this.hands);
  }
  private hands: THREE.Mesh | null = null;

  // ------------------------------------------------ smoke wisps + glint
  private smokePts!: THREE.Points;
  private smokePos = new Float32Array(24 * 3);
  private smokeLife = new Float32Array(24);
  private smokeAlpha = new Float32Array(24);
  private smokeCursor = 0;
  private glint!: THREE.Sprite;
  private t = 0;

  private buildSmokeAndGlint(flashTex: THREE.Texture) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.smokePos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute("aAlpha", new THREE.BufferAttribute(this.smokeAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      vertexShader: `attribute float aAlpha; varying float vA; void main(){ vA = aAlpha; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = 900.0 * (1.2 - aAlpha) / max(0.05, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vA; void main(){ float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vec3(0.78, 0.76, 0.72), vA * 0.35 * (1.0 - d * 2.0)); }`,
      transparent: true,
      depthWrite: false,
    });
    this.mats.push(mat);
    this.geos.push(geo);
    this.smokePts = new THREE.Points(geo, mat);
    this.smokePts.frustumCulled = false;
    this.smokePts.visible = false;
    this.gun.add(this.smokePts);
    const gm = new THREE.SpriteMaterial({ map: flashTex, color: "#e6f3ff", blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.0 });
    this.mats.push(gm);
    this.glint = new THREE.Sprite(gm);
    this.glint.scale.setScalar(0.035);
    this.glint.position.set(0, 0.095, -0.3);
    this.gun.add(this.glint);
  }

  private puff() {
    for (let k = 0; k < 6; k++) {
      const i = this.smokeCursor;
      this.smokeCursor = (this.smokeCursor + 1) % this.smokeLife.length;
      this.smokePos.set([(Math.random() - 0.5) * 0.02, 0.005, this.muzzleZ - 0.02 - Math.random() * 0.05], i * 3);
      this.smokeLife[i] = 1 + Math.random() * 0.6;
    }
    this.smokePts.visible = true;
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
  private hidden = false;

  /** hide the sniper rifle while an assault weapon is drawn */
  setHidden(h: boolean) {
    this.hidden = h;
    this.root.visible = !h;
  }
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
    this.puff();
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
    // physically tumbling brass: fast end-over-end spin + roll
    s.spin.set(18 + Math.random() * 10, 26 + Math.random() * 14, 8 + Math.random() * 6);
    s.life = 0.9;
    s.mesh.visible = true;
  }

  /** sway in radians; scoped 0..1 hides the rifle (scope eyepiece view) */
  update(dt: number, swayX: number, swayY: number, scoped: number) {
    // recoil spring
    this.recoilVel += (-this.recoil * 120 - this.recoilVel * 14) * dt;
    this.recoil += this.recoilVel * dt;
    this.scopedAmt += (scoped - this.scopedAmt) * (1 - Math.exp(-dt * 12));
    this.t += dt;
    // idle micro-sway (breathing + muscle tremor) on top of aim sway
    const mx = Math.sin(this.t * 0.7) * 0.0025 + Math.sin(this.t * 2.9) * 0.0008;
    const my = Math.sin(this.t * 0.95 + 1.1) * 0.002 + Math.sin(this.t * 3.7) * 0.0006;
    this.gun.position.set(mx * 0.5, -this.scopedAmt * 0.35 + my * 0.5, this.recoil * 0.085);
    this.gun.rotation.set(this.recoil * 0.16 + swayY * 2 + my, swayX * 2 + mx, -this.recoil * 0.04);
    this.root.visible = !this.hidden && this.scopedAmt < 0.95;
    // scope glint twinkles as the objective lens catches the light
    const gl = Math.max(0, Math.sin(this.t * 0.8 + swayX * 300)) ** 6 * 0.55;
    (this.glint.material as THREE.SpriteMaterial).opacity = gl;
    this.glint.visible = gl > 0.02;
    // muzzle smoke wisps drift up and away
    let alive = false;
    for (let i = 0; i < this.smokeLife.length; i++) {
      if (this.smokeLife[i] <= 0) {
        this.smokeAlpha[i] = 0;
        continue;
      }
      alive = true;
      this.smokeLife[i] -= dt;
      this.smokePos[i * 3] += (Math.random() - 0.4) * dt * 0.05;
      this.smokePos[i * 3 + 1] += dt * 0.05;
      this.smokePos[i * 3 + 2] -= dt * 0.03;
      this.smokeAlpha[i] = Math.max(0, Math.min(1, this.smokeLife[i]));
    }
    if (alive) {
      const g = this.smokePts.geometry;
      (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (g.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
    }
    this.smokePts.visible = alive;

    // bolt cycle: lift → back → forward → down
    if (this.cycleT >= 0) {
      this.cycleT += dt;
      const f = this.cycleT / this.cycleDur;
      const lift = f < 0.2 ? f / 0.2 : f > 0.8 ? 1 - (f - 0.8) / 0.2 : 1;
      const back = f < 0.2 ? 0 : f < 0.5 ? (f - 0.2) / 0.3 : f < 0.8 ? 1 - (f - 0.5) / 0.3 : 0;
      this.bolt.rotation.z = this.semiAuto ? 0 : lift * 1.1;
      this.bolt.position.z = this.boltZ0 + (this.semiAuto ? Math.min(1, back * 2.5) * 0.05 : back * 0.09);
      if (this.glbBolt) this.glbBolt.rotation.z = lift * 1.1;
      if (back > 0.9 && !this.ejected) {
        this.ejected = true;
        this.eject();
      }
      if (f >= 1) {
        this.cycleT = -1;
        this.bolt.rotation.z = 0;
        this.bolt.position.z = this.boltZ0;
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
