// Signature slow-motion Bullet Cam: a gleaming spinning brass round with a
// glowing tracer and translucent sonic shock rings; the camera detaches,
// rides alongside the bullet and compresses its FOV right up to impact.

import * as THREE from "three";
import type { Projectile } from "../ballistics";

export const BULLET_CAM_SCALE = 0.12;
const TRAIL = 64;
const STRANDS = 4;

export class BulletCam {
  readonly group = new THREE.Group();
  active = false;
  private projectile: Projectile | null = null;
  private bullet: THREE.Group;
  private tracer: THREE.Mesh;
  private rings: { mesh: THREE.Mesh; age: number }[] = [];
  private ringTimer = 0;
  private hold = 0;
  private impactPoint = new THREE.Vector3();
  private side = new THREE.Vector3();
  private dir = new THREE.Vector3(0, 0, -1);
  private camPos = new THREE.Vector3();
  private predicted = 0;
  private geos: THREE.BufferGeometry[] = [];
  private mats: THREE.Material[] = [];

  constructor(env: THREE.Texture) {
    const brass = new THREE.MeshPhysicalMaterial({ color: "#d9a441", metalness: 1, roughness: 0.18, clearcoat: 1, envMap: env, envMapIntensity: 2.2 });
    const copper = new THREE.MeshPhysicalMaterial({ color: "#c46a3a", metalness: 1, roughness: 0.22, envMap: env, envMapIntensity: 2 });
    // full cartridge (the concept's hero shot): bottle-neck brass case + copper ogive
    const caseProfile: [number, number][] = [
      [0.0, 0.0], [0.0058, 0.0], [0.0062, 0.0008], [0.0062, 0.0022], [0.0054, 0.0026], [0.0054, 0.0034], [0.0066, 0.0038],
      [0.0066, 0.036], [0.0046, 0.041], [0.0046, 0.049], [0.0, 0.049],
    ];
    const body = new THREE.LatheGeometry(caseProfile.map(([r, y]) => new THREE.Vector2(r, y)), 36).rotateX(-Math.PI / 2).translate(0, 0, 0.02);
    const ogive: [number, number][] = [];
    for (let k = 0; k <= 12; k++) {
      const t = k / 12;
      ogive.push([0.0046 * Math.sqrt(Math.max(0, 1 - t * t * 0.96)), t * 0.026]);
    }
    ogive.push([0, 0.0262]);
    const tip = new THREE.LatheGeometry(ogive.map(([r, y]) => new THREE.Vector2(r, y)), 36).rotateX(-Math.PI / 2).translate(0, 0, 0.02 - 0.049);
    const band = new THREE.CircleGeometry(0.0022, 18).translate(0, 0, 0.0201);
    this.geos.push(body, tip, band);
    this.mats.push(brass, copper);
    this.bullet = new THREE.Group();
    this.bullet.add(new THREE.Mesh(body, brass), new THREE.Mesh(tip, copper), new THREE.Mesh(band, copper));
    // sonic shock bubble: fresnel-rimmed sphere riding with the round + clinging droplets
    const sphGeo = new THREE.SphereGeometry(1, 40, 24);
    const sphMat = new THREE.ShaderMaterial({
      vertexShader: `varying vec3 vN; varying vec3 vV; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec3 vN; varying vec3 vV; uniform float uA; void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 3.0); gl_FragColor = vec4(vec3(0.85, 0.92, 1.0) * (f * 1.6 + 0.03), (f * 0.9 + 0.02) * uA); }`,
      uniforms: { uA: { value: 1 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.shock = new THREE.Mesh(sphGeo, sphMat);
    this.geos.push(sphGeo);
    this.mats.push(sphMat);
    const dropPos = new Float32Array(90 * 3);
    for (let i = 0; i < 90; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(0.9 + Math.random() * 0.2);
      dropPos.set([v.x, v.y, v.z], i * 3);
    }
    const dropGeo = new THREE.BufferGeometry();
    dropGeo.setAttribute("position", new THREE.BufferAttribute(dropPos, 3));
    const dropMat = new THREE.PointsMaterial({ color: "#e8f4ff", size: 0.035, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending });
    this.drops = new THREE.Points(dropGeo, dropMat);
    this.shock.add(this.drops);
    this.geos.push(dropGeo);
    this.mats.push(dropMat);
    this.bullet.scale.setScalar(28); // readable on screen; cinematic, not 1:1
    const tracerGeo = new THREE.CylinderGeometry(0.05, 0.004, 2.4, 8, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.45);
    const tracerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 1.6, 0.6), transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false });
    this.tracer = new THREE.Mesh(tracerGeo, tracerMat);
    this.geos.push(tracerGeo);
    this.mats.push(tracerMat);
    const ringGeo = new THREE.TorusGeometry(0.12, 0.012, 6, 32);
    this.geos.push(ringGeo);
    for (let i = 0; i < 10; i++) {
      const m = new THREE.MeshBasicMaterial({ color: "#dff1ff", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
      this.mats.push(m);
      const mesh = new THREE.Mesh(ringGeo, m);
      mesh.visible = false;
      this.group.add(mesh);
      this.rings.push({ mesh, age: 99 });
    }
    // trailing heat-smoke ribbon (one draw call, rebuilt from the flight path)
    this.trailPos = new Float32Array(TRAIL * STRANDS * 2 * 3);
    this.trailA = new Float32Array(TRAIL * STRANDS * 2);
    const tg = new THREE.BufferGeometry();
    tg.setAttribute("position", new THREE.BufferAttribute(this.trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute("aA", new THREE.BufferAttribute(this.trailA, 1).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let st = 0; st < STRANDS; st++) {
      const o = st * TRAIL * 2;
      for (let i = 0; i < TRAIL - 1; i++) idx.push(o + i * 2, o + i * 2 + 1, o + i * 2 + 2, o + i * 2 + 1, o + i * 2 + 3, o + i * 2 + 2);
    }
    tg.setIndex(idx);
    const tm = new THREE.ShaderMaterial({
      vertexShader: `attribute float aA; varying float vA; void main(){ vA = aA; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
      fragmentShader: `varying float vA; void main(){ gl_FragColor = vec4(mix(vec3(1.0,0.62,0.18), vec3(2.6,1.9,0.8), vA*vA) * vA, 1.0); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.geos.push(tg);
    this.mats.push(tm);
    this.trail = new THREE.Mesh(tg, tm);
    this.trail.frustumCulled = false;
    this.group.add(this.bullet, this.tracer, this.trail, this.shock);
    this.group.visible = false;
  }

  get impactAt() {
    return this.impactPoint;
  }

  private trail: THREE.Mesh;
  private shock!: THREE.Mesh;
  private drops!: THREE.Points;
  private trailPos: Float32Array;
  private trailA: Float32Array;
  private history: THREE.Vector3[] = [];
  /** camera trauma (0..1) — shake on impact */
  trauma = 0;
  /** set once when the round lands (engine spawns sparks/dust) */
  impacted = false;

  private writeTrail() {
    const n = this.history.length;
    const up = new THREE.Vector3().crossVectors(this.side, this.dir).normalize();
    const t = performance.now() * 0.001;
    for (let st = 0; st < STRANDS; st++) {
      for (let i = 0; i < TRAIL; i++) {
        const h = this.history[Math.max(0, n - 1 - i)] ?? this.bullet.position;
        const age = i / TRAIL;
        // helix: radius grows as the wake spreads, phase rotates along the path
        const R = 0.1 + age * 0.75;
        const ph = (st / STRANDS) * Math.PI * 2 + i * 0.3 - t * 7;
        const cx = h.x + (this.side.x * Math.cos(ph) + up.x * Math.sin(ph)) * R;
        const cy = h.y + (this.side.y * Math.cos(ph) + up.y * Math.sin(ph)) * R;
        const cz = h.z + (this.side.z * Math.cos(ph) + up.z * Math.sin(ph)) * R;
        const w = 0.012 + age * 0.05;
        const k = (st * TRAIL + i) * 6;
        this.trailPos[k] = cx + up.x * w;
        this.trailPos[k + 1] = cy + up.y * w;
        this.trailPos[k + 2] = cz + up.z * w;
        this.trailPos[k + 3] = cx - up.x * w;
        this.trailPos[k + 4] = cy - up.y * w;
        this.trailPos[k + 5] = cz - up.z * w;
        const a = i < n ? (1 - age) * (0.55 + 0.45 * Math.sin(ph * 0.5 + st)) : 0;
        this.trailA[(st * TRAIL + i) * 2] = a;
        this.trailA[(st * TRAIL + i) * 2 + 1] = a;
      }
    }
    const g = this.trail.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.aA as THREE.BufferAttribute).needsUpdate = true;
  }

  start(p: Projectile, predictedDistance: number) {
    this.projectile = p;
    this.active = true;
    this.hold = 0;
    this.predicted = Math.max(50, predictedDistance);
    this.group.visible = true;
    this.dir.copy(p.vel).normalize();
    this.side.crossVectors(this.dir, new THREE.Vector3(0, 1, 0)).normalize();
    this.camPos.copy(p.pos).addScaledVector(this.dir, -2.5).addScaledVector(this.side, 0.9).add(new THREE.Vector3(0, 0.35, 0));
    this.history = [];
    this.trauma = 0;
    this.impacted = false;
    this.trail.visible = true;
  }

  /** realDt = wall-clock seconds; returns false when the sequence is over */
  update(realDt: number, simDt: number, camera: THREE.PerspectiveCamera): boolean {
    const p = this.projectile;
    if (!this.active || !p) return false;
    if (!p.done) {
      this.dir.copy(p.vel).normalize();
      this.bullet.position.copy(p.pos);
      this.bullet.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), this.dir);
      this.bullet.rotateZ(performance.now() * 0.03);
      this.tracer.position.copy(p.pos);
      this.tracer.quaternion.copy(this.bullet.quaternion);
      this.shock.position.copy(p.pos).addScaledVector(this.dir, -0.15);
      this.shock.quaternion.copy(this.bullet.quaternion);
      this.shock.scale.set(0.95, 0.95, 1.15);
      this.shock.visible = true;
      this.drops.rotation.z += realDt * 2;
      const last = this.history[this.history.length - 1];
      if (!last || last.distanceToSquared(p.pos) > 0.09) {
        this.history.push(p.pos.clone());
        if (this.history.length > TRAIL) this.history.shift();
      }
      this.writeTrail();
      // sonic shock rings shed behind the round
      this.ringTimer -= simDt;
      if (this.ringTimer <= 0) {
        this.ringTimer = 0.006;
        const r = this.rings.find((x) => x.age > 0.35) ?? this.rings[0];
        r.age = 0;
        r.mesh.position.copy(p.pos);
        r.mesh.quaternion.copy(this.bullet.quaternion);
        r.mesh.visible = true;
      }
      const remaining = Math.max(0, this.predicted - p.origin.distanceTo(p.pos));
      const near = THREE.MathUtils.clamp(remaining / 60, 0, 1);
      // side-on hero framing (round left-of-centre, flying into frame), then
      // swing in behind it for the last metres before impact
      const want = new THREE.Vector3()
        .copy(p.pos)
        .addScaledVector(this.dir, -(0.25 + (1 - near) * 1.4))
        .addScaledVector(this.side, 1.15 + near * 0.6)
        .add(new THREE.Vector3(0, 0.18 + near * 0.1, 0));
      this.camPos.lerp(want, 1 - Math.exp(-realDt * 14));
      camera.position.copy(this.camPos);
      camera.lookAt(p.pos.clone().addScaledVector(this.dir, 0.55 + (1 - near) * 3));
      camera.fov = THREE.MathUtils.lerp(30, 50, near);
      camera.updateProjectionMatrix();
      this.impactPoint.copy(p.pos);
    } else {
      // brief hold on the impact, with camera trauma shake
      if (!this.impacted) {
        this.impacted = true;
        this.trauma = 1;
      }
      this.hold += realDt;
      this.bullet.visible = false;
      this.tracer.visible = false;
      this.shock.visible = false;
      this.trauma = Math.max(0, this.trauma - realDt * 1.6);
      const sh = this.trauma * this.trauma * 0.35;
      camera.position.copy(this.camPos).add(new THREE.Vector3((Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh, (Math.random() - 0.5) * sh));
      camera.lookAt(this.impactPoint);
      camera.rotateZ((Math.random() - 0.5) * sh * 0.3);
      camera.fov = Math.max(14, camera.fov - realDt * 20);
      camera.updateProjectionMatrix();
      if (this.hold > 1.1) {
        this.stop();
        return false;
      }
    }
    for (const r of this.rings) {
      if (r.age > 0.35) continue;
      r.age += simDt * 4;
      const f = Math.min(1, r.age / 0.35);
      r.mesh.scale.setScalar(1 + f * 6);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - f) * 0.45;
      if (f >= 1) r.mesh.visible = false;
    }
    return true;
  }

  stop() {
    this.active = false;
    this.projectile = null;
    this.group.visible = false;
    this.bullet.visible = true;
    this.tracer.visible = true;
    this.rings.forEach((r) => {
      r.mesh.visible = false;
      r.age = 99;
    });
  }

  dispose() {
    this.geos.forEach((g) => g.dispose());
    this.mats.forEach((m) => m.dispose());
  }
}
