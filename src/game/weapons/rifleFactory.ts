// AAA first-person rifle. Default: Poly Haven's photoscanned CC0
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
import { MergeBuilder } from "../world/structures";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { RIFLE_DIR } from "../graphics/assetLibrary";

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

    this.buildHands();
    this.buildSmokeAndGlint(flashTex);
    this.loadPhotoscannedRifle(id, brass);
  }

  // ------------------------------------------------ photoscanned CC0 rifle
  private photo: THREE.Group | null = null;
  private photoBolts: { node: THREE.Object3D; pos: THREE.Vector3; rot: THREE.Euler }[] = [];
  private customLoaded = false;

  private loadPhotoscannedRifle(id: RifleId, brass: THREE.MeshPhysicalMaterial) {
    new GLTFLoader()
      .loadAsync(`${RIFLE_DIR}/bolt_action_rifle_7_62.gltf`)
      .then((g) => {
        if (this.customLoaded) return;
        const model = g.scene;
        const glassMat = withHeat(
          new THREE.MeshPhysicalMaterial({ color: "#a9c8d8", metalness: 0, roughness: 0.02, transmission: 1, thickness: 0.012, ior: 1.5, clearcoat: 1, clearcoatRoughness: 0.02, attenuationColor: new THREE.Color("#5f8fa8"), attenuationDistance: 0.05, iridescence: 0.35, envMapIntensity: 1.6 }),
          0.1,
        );
        this.mats.push(glassMat);
        const upgraded = new Map<THREE.Material, THREE.Material>();
        model.traverse((n) => {
          if (!(n instanceof THREE.Mesh)) return;
          const src = n.material as THREE.MeshStandardMaterial;
          if (/glass/i.test(src.name)) {
            n.material = glassMat;
            return;
          }
          let m = upgraded.get(src);
          if (!m) {
            // photographic maps + clearcoat (oiled wood / blued steel sheen)
            const phys = new THREE.MeshPhysicalMaterial({
              map: src.map, normalMap: src.normalMap, roughnessMap: src.roughnessMap, metalnessMap: src.metalnessMap, aoMap: src.aoMap,
              color: id === "sahara" ? new THREE.Color("#d8bf96") : id === "ghost" ? new THREE.Color("#7c8088") : new THREE.Color("#ffffff"),
              metalness: 1, roughness: 1, clearcoat: 0.35, clearcoatRoughness: 0.25, envMapIntensity: 1.25,
            });
            phys.normalScale.set(1.2, 1.2);
            m = withHeat(phys, 0.25);
            upgraded.set(src, m);
            this.mats.push(m);
          }
          n.material = m;
          n.castShadow = false;
          if (/bullet/i.test(n.name)) {
            // use the real cartridge for ejected brass
            const geo = n.geometry.clone();
            geo.computeBoundingBox();
            const c = geo.boundingBox!.getCenter(new THREE.Vector3());
            geo.translate(-c.x, -c.y, -c.z).rotateY(Math.PI / 2);
            this.geos.push(geo);
            this.shells.forEach((sh) => (sh.mesh.geometry = geo));
            n.visible = false;
          }
        });
        // merge every static part per material (draw-call budget); bolts stay animated
        const boltNames = /bolt_a|bolt_b/;
        model.updateMatrixWorld(true);
        const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
        const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
        const victims: THREE.Mesh[] = [];
        model.traverse((n) => {
          if (!(n instanceof THREE.Mesh) || !n.visible) return;
          let p: THREE.Object3D | null = n;
          while (p && p !== model) {
            if (boltNames.test(p.name)) return;
            p = p.parent;
          }
          const geo = (n.geometry.index ? n.geometry.toNonIndexed() : n.geometry.clone()).applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, n.matrixWorld));
          for (const k of Object.keys(geo.attributes)) if (!["position", "normal", "uv"].includes(k)) geo.deleteAttribute(k);
          const list = byMat.get(n.material as THREE.Material) ?? [];
          list.push(geo);
          byMat.set(n.material as THREE.Material, list);
          victims.push(n);
        });
        victims.forEach((v) => v.removeFromParent());
        byMat.forEach((list, mat) => {
          const merged = mergeGeometries(list, false);
          list.forEach((g) => g.dispose());
          if (!merged) return;
          merged.setAttribute("uv1", merged.attributes.uv);
          model.add(new THREE.Mesh(merged, mat));
        });
        for (const name of ["bolt_action_rifle_7_62_bolt_a", "bolt_action_rifle_7_62_bolt_b"]) {
          const node = model.getObjectByName(name);
          if (node) this.photoBolts.push({ node, pos: node.position.clone(), rot: node.rotation.clone() });
        }
        // barrel +X → -Z, stock end at the shooter's cheek
        const holder = new THREE.Group();
        holder.add(model);
        model.rotation.y = Math.PI / 2;
        model.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(model);
        const c = box.getCenter(new THREE.Vector3());
        model.position.set(-c.x, -c.y + 0.02, -box.max.z + 0.4);
        holder.updateMatrixWorld(true);
        const box2 = new THREE.Box3().setFromObject(holder);
        if (id === "ghost" || id === "sahara") {
          const extra = new MergeBuilder();
          if (id === "ghost") extra.cylinder("can", 0.022, 0.022, 0.24, 0, 0.004, box2.min.z - 0.11, 18, false, Math.PI / 2);
          else {
            extra.box("can", 0.05, 0.034, 0.1, 0, 0.004, box2.min.z - 0.04, 0, false, 0.1);
            for (const k of [-1, 1]) extra.box("can", 0.006, 0.02, 0.07, k * 0.026, 0.004, box2.min.z - 0.04, 0, false, 0.05);
          }
          const can = withHeat(new THREE.MeshPhysicalMaterial({ color: "#1b1c1f", metalness: 0.85, roughness: 0.42, clearcoat: 0.2 }), 0.35);
          this.mats.push(can);
          extra.build({ can }, { cast: false, receive: false }).forEach((m) => holder.add(m));
          this.muzzleZ = box2.min.z - (id === "ghost" ? 0.24 : 0.1);
        } else this.muzzleZ = box2.min.z;
        this.flash.position.set(0, 0.004, this.muzzleZ - 0.06);
        this.flashLight.position.set(0, 0, this.muzzleZ);
        // glint sits on the objective lens (front of the transmissive glass)
        let lens: THREE.Box3 | null = null;
        holder.traverse((n) => {
          if (n instanceof THREE.Mesh && n.material === glassMat) {
            const b = new THREE.Box3().setFromObject(n);
            if (!lens || b.min.z < lens.min.z) lens = b;
          }
        });
        const lb = lens as THREE.Box3 | null;
        if (lb) this.glint.position.set((lb.min.x + lb.max.x) / 2, (lb.min.y + lb.max.y) / 2, lb.min.z - 0.004);
        else this.glint.position.set(0, box2.max.y - 0.025, box2.min.z + (box2.max.z - box2.min.z) * 0.42);
        this.meshes.forEach((m) => (m.visible = false));
        this.bolt.visible = false;
        this.gun.add(holder);
        this.photo = holder;
        void brass;
      })
      .catch(() => {
        /* procedural rifle stays */
      });
  }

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
    // left hand cupping the forend
    add(new THREE.CapsuleGeometry(0.03, 0.055, 4, 10).scale(1, 0.75, 1), 0.0, -0.06, -0.3, Math.PI / 2, 0, 0.2);
    for (let k = 0; k < 4; k++) add(finger(0.032), 0.028, -0.035, -0.33 + k * 0.018, 0, 0, 0.5);
    add(finger(0.035), -0.03, -0.03, -0.29, 0.2, 0, -0.6);
    add(new THREE.CylinderGeometry(0.036, 0.044, 0.4, 12), -0.05, -0.2, -0.16, -0.9, 0, -0.45);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const glove = withHeat(new THREE.MeshPhysicalMaterial({ color: "#2b2d2a", roughness: 0.78, metalness: 0, sheen: 0.6, sheenRoughness: 0.6, sheenColor: new THREE.Color("#6b6f66") }), 0.85);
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
    this.customLoaded = true;
    if (this.photo) this.photo.visible = false;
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
      this.bolt.rotation.z = lift * 1.1;
      this.bolt.position.z = 0.1 + back * 0.09;
      if (this.glbBolt) this.glbBolt.rotation.z = lift * 1.1;
      // photoscanned bolt: rotate up about the bore, slide back (model -X)
      for (const b of this.photoBolts) {
        b.node.rotation.set(b.rot.x + lift * 1.05, b.rot.y, b.rot.z);
        b.node.position.set(b.pos.x - back * 0.085, b.pos.y, b.pos.z);
      }
      if (back > 0.9 && !this.ejected) {
        this.ejected = true;
        this.eject();
      }
      if (f >= 1) {
        this.cycleT = -1;
        this.bolt.rotation.z = 0;
        this.bolt.position.z = 0.1;
        for (const b of this.photoBolts) {
          b.node.rotation.copy(b.rot);
          b.node.position.copy(b.pos);
        }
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
    this.photo?.traverse((n) => {
      if (n instanceof THREE.Mesh) n.geometry.dispose();
    });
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
