// Signature slow-motion Bullet Cam: a gleaming spinning brass round with a
// glowing tracer and translucent sonic shock rings; the camera detaches,
// rides alongside the bullet and compresses its FOV right up to impact.

import * as THREE from "three";
import type { Projectile } from "../ballistics";

export const BULLET_CAM_SCALE = 0.12;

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
    const body = new THREE.CylinderGeometry(0.0062, 0.0062, 0.026, 18).rotateX(Math.PI / 2);
    const tip = new THREE.ConeGeometry(0.0062, 0.024, 18).rotateX(-Math.PI / 2).translate(0, 0, -0.025);
    const band = new THREE.TorusGeometry(0.0063, 0.0009, 6, 18).translate(0, 0, 0.004);
    this.geos.push(body, tip, band);
    this.mats.push(brass, copper);
    this.bullet = new THREE.Group();
    this.bullet.add(new THREE.Mesh(body, brass), new THREE.Mesh(tip, copper), new THREE.Mesh(band, copper));
    this.bullet.scale.setScalar(14); // readable on screen; cinematic, not 1:1
    const tracerGeo = new THREE.CylinderGeometry(0.05, 0.004, 2.4, 8, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.45);
    const tracerMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.8, 0.7), transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false });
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
    this.group.add(this.bullet, this.tracer);
    this.group.visible = false;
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
      const want = new THREE.Vector3()
        .copy(p.pos)
        .addScaledVector(this.dir, -(0.9 + near * 0.9))
        .addScaledVector(this.side, 0.75 + near * 0.45)
        .add(new THREE.Vector3(0, 0.28 + near * 0.12, 0));
      this.camPos.lerp(want, 1 - Math.exp(-realDt * 14));
      camera.position.copy(this.camPos);
      camera.lookAt(p.pos.clone().addScaledVector(this.dir, 2.5));
      camera.fov = THREE.MathUtils.lerp(24, 52, near);
      camera.updateProjectionMatrix();
      this.impactPoint.copy(p.pos);
    } else {
      // brief hold on the impact
      this.hold += realDt;
      this.bullet.visible = false;
      this.tracer.visible = false;
      camera.lookAt(this.impactPoint);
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
