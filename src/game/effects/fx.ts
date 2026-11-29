// Pooled particle FX (2 draw calls: additive fire/sparks + alpha smoke/dust)
// with shockwave rings and one reusable flash light: fiery barrel chain
// explosions, transformer sparks, impact puffs, water splashes, engine smoke.

import * as THREE from "three";

const vert = /* glsl */ `
  attribute float aSize; attribute float aAlpha; attribute vec3 aColor;
  varying float vAlpha; varying vec3 vColor;
  uniform float uScale;
  void main() {
    vAlpha = aAlpha; vColor = aColor;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_PointSize = aSize * uScale / max(0.5, -mv.z);
    gl_Position = projectionMatrix * mv;
  }`;

const frag = /* glsl */ `
  uniform sampler2D map; varying float vAlpha; varying vec3 vColor;
  void main() {
    vec4 t = texture2D(map, gl_PointCoord);
    gl_FragColor = vec4(vColor * t.rgb, t.a * vAlpha);
    if (gl_FragColor.a < 0.01) discard;
  }`;

interface Pool {
  points: THREE.Points;
  mat: THREE.ShaderMaterial;
  pos: Float32Array;
  vel: Float32Array;
  col: Float32Array;
  size: Float32Array;
  alpha: Float32Array;
  life: Float32Array;
  maxLife: Float32Array;
  grow: Float32Array;
  grav: Float32Array;
  drag: Float32Array;
  a0: Float32Array;
  cursor: number;
  n: number;
}

function makePool(n: number, map: THREE.Texture, additive: boolean): Pool {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3);
  const col = new Float32Array(n * 3);
  const size = new Float32Array(n);
  const alpha = new Float32Array(n);
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aColor", new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage));
  geo.setAttribute("aAlpha", new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: { map: { value: map }, uScale: { value: 600 } },
    transparent: true,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = additive ? 9 : 7;
  return {
    points, mat, pos, col, size, alpha, n, cursor: 0,
    vel: new Float32Array(n * 3), life: new Float32Array(n), maxLife: new Float32Array(n).fill(1),
    grow: new Float32Array(n), grav: new Float32Array(n), drag: new Float32Array(n), a0: new Float32Array(n),
  };
}

export interface EmitOpts {
  count: number;
  pos: THREE.Vector3;
  speed: number;
  up?: number;
  color: THREE.Color;
  color2?: THREE.Color;
  size: number;
  grow: number;
  life: number;
  gravity?: number;
  drag?: number;
  alpha?: number;
  spread?: number;
}

export class FX {
  readonly group = new THREE.Group();
  private fire: Pool;
  private smoke: Pool;
  private rings: { mesh: THREE.Mesh; t: number; max: number; scale: number }[] = [];
  private ringGeo = new THREE.RingGeometry(0.85, 1, 48);
  private flash: THREE.PointLight;
  private flashT = 0;
  private textures: THREE.Texture[];
  private tmpC = new THREE.Color();

  constructor(fireTex: THREE.Texture, smokeTex: THREE.Texture) {
    this.textures = [fireTex, smokeTex];
    this.fire = makePool(700, fireTex, true);
    this.smoke = makePool(700, smokeTex, false);
    this.group.add(this.fire.points, this.smoke.points);
    for (let i = 0; i < 5; i++) {
      const mesh = new THREE.Mesh(this.ringGeo, new THREE.MeshBasicMaterial({ color: "#fff2d0", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      mesh.visible = false;
      mesh.renderOrder = 9;
      this.group.add(mesh);
      this.rings.push({ mesh, t: 1, max: 1, scale: 1 });
    }
    this.flash = new THREE.PointLight("#ff9a3a", 0, 120, 1.6);
    this.group.add(this.flash);
  }

  setScale(viewportHeight: number, fov: number) {
    const s = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
    this.fire.mat.uniforms.uScale.value = s;
    this.smoke.mat.uniforms.uScale.value = s;
  }

  emit(additive: boolean, o: EmitOpts) {
    const p = additive ? this.fire : this.smoke;
    for (let k = 0; k < o.count; k++) {
      const i = p.cursor;
      p.cursor = (p.cursor + 1) % p.n;
      const sp = o.spread ?? 1;
      p.pos[i * 3] = o.pos.x + (Math.random() - 0.5) * sp;
      p.pos[i * 3 + 1] = o.pos.y + (Math.random() - 0.5) * sp * 0.5;
      p.pos[i * 3 + 2] = o.pos.z + (Math.random() - 0.5) * sp;
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(Math.random() * 2 - 1);
      const v = o.speed * (0.4 + Math.random() * 0.6);
      p.vel[i * 3] = Math.sin(ph) * Math.cos(th) * v;
      p.vel[i * 3 + 1] = Math.abs(Math.cos(ph)) * v * 0.6 + (o.up ?? 0) * (0.5 + Math.random());
      p.vel[i * 3 + 2] = Math.sin(ph) * Math.sin(th) * v;
      const c = o.color2 ? this.tmpC.copy(o.color).lerp(o.color2, Math.random()) : o.color;
      c.toArray(p.col, i * 3);
      p.size[i] = o.size * (0.6 + Math.random() * 0.8);
      p.grow[i] = o.grow;
      p.life[i] = o.life * (0.6 + Math.random() * 0.6);
      p.maxLife[i] = p.life[i];
      p.grav[i] = o.gravity ?? 0;
      p.drag[i] = o.drag ?? 1.2;
      p.a0[i] = o.alpha ?? 1;
    }
  }

  ring(pos: THREE.Vector3, scale: number, duration: number, color = "#fff2d0") {
    const r = this.rings.find((x) => x.t >= x.max) ?? this.rings[0];
    r.mesh.position.copy(pos);
    r.t = 0;
    r.max = duration;
    r.scale = scale;
    r.mesh.visible = true;
    (r.mesh.material as THREE.MeshBasicMaterial).color.set(color);
  }

  explosion(pos: THREE.Vector3, size = 1) {
    this.emit(true, { count: 70, pos, speed: 9 * size, up: 4, color: new THREE.Color(4, 1.6, 0.4), color2: new THREE.Color(3, 0.6, 0.1), size: 3.2 * size, grow: 4, life: 0.9, drag: 2.2, spread: 1.5 });
    this.emit(true, { count: 40, pos, speed: 26 * size, up: 6, color: new THREE.Color(4, 2.5, 1), size: 0.35, grow: 0, life: 1.2, gravity: 12, drag: 0.4 });
    this.emit(false, { count: 50, pos, speed: 5 * size, up: 5, color: new THREE.Color("#2b2522"), color2: new THREE.Color("#5c524a"), size: 4 * size, grow: 5, life: 4, drag: 1.2, alpha: 0.8, spread: 2 });
    this.ring(pos, 16 * size, 0.6, "#ffcf8a");
    this.flash.position.copy(pos).setY(pos.y + 3);
    this.flash.intensity = 4000 * size;
    this.flashT = 0.35;
  }

  sparks(pos: THREE.Vector3) {
    this.emit(true, { count: 90, pos, speed: 14, up: 5, color: new THREE.Color(2.5, 3.5, 5), color2: new THREE.Color(5, 4, 2), size: 0.25, grow: 0, life: 1.1, gravity: 14, drag: 0.5 });
    this.emit(true, { count: 12, pos, speed: 2, color: new THREE.Color(1.5, 3, 6), size: 3, grow: 3, life: 0.35 });
    this.flash.position.copy(pos);
    this.flash.color.set("#8fd8ff");
    this.flash.intensity = 2500;
    this.flashT = 0.25;
  }

  impact(pos: THREE.Vector3, kind: "dust" | "water" | "metal" | "hit" | "sand") {
    if (kind === "water") {
      this.emit(false, { count: 26, pos, speed: 1.5, up: 7, color: new THREE.Color("#cfe3ee"), size: 0.5, grow: 1.2, life: 0.9, gravity: 14, alpha: 0.8 });
    } else if (kind === "metal") {
      this.emit(true, { count: 16, pos, speed: 9, up: 2, color: new THREE.Color(4, 3, 1.5), size: 0.15, grow: 0, life: 0.4, gravity: 10 });
    } else if (kind === "hit") {
      this.emit(false, { count: 14, pos, speed: 1.6, up: 0.4, color: new THREE.Color("#5a1010"), color2: new THREE.Color("#8a1a1a"), size: 0.45, grow: 1.4, life: 0.7, alpha: 0.75 });
    } else {
      const c = kind === "sand" ? "#c9935c" : "#8e877c";
      this.emit(false, { count: 20, pos, speed: 2.4, up: 2.5, color: new THREE.Color(c), size: 0.9, grow: 2.2, life: 1.3, gravity: 2, alpha: 0.7 });
    }
  }

  smokeFrom(pos: THREE.Vector3, dark = true) {
    this.emit(false, { count: 1, pos, speed: 0.6, up: 2.2, color: new THREE.Color(dark ? "#1e1b19" : "#8c8a86"), size: 1.6, grow: 2.6, life: 3.5, alpha: 0.6, spread: 0.8 });
  }

  update(dt: number, camera: THREE.Camera) {
    for (const p of [this.fire, this.smoke]) {
      for (let i = 0; i < p.n; i++) {
        if (p.life[i] <= 0) {
          p.alpha[i] = 0;
          continue;
        }
        p.life[i] -= dt;
        const k = Math.exp(-p.drag[i] * dt);
        p.vel[i * 3] *= k;
        p.vel[i * 3 + 1] = p.vel[i * 3 + 1] * k - p.grav[i] * dt;
        p.vel[i * 3 + 2] *= k;
        p.pos[i * 3] += p.vel[i * 3] * dt;
        p.pos[i * 3 + 1] += p.vel[i * 3 + 1] * dt;
        p.pos[i * 3 + 2] += p.vel[i * 3 + 2] * dt;
        p.size[i] += p.grow[i] * dt;
        const f = Math.max(0, p.life[i] / p.maxLife[i]);
        p.alpha[i] = p.a0[i] * Math.min(1, f * 2.2) * Math.min(1, (1 - f) * 12 + 0.2);
      }
      const g = p.points.geometry;
      (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (g.attributes.aSize as THREE.BufferAttribute).needsUpdate = true;
      (g.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
      (g.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
    }
    for (const r of this.rings) {
      if (r.t >= r.max) continue;
      r.t += dt;
      const f = Math.min(1, r.t / r.max);
      r.mesh.scale.setScalar(0.5 + f * r.scale);
      r.mesh.quaternion.copy(camera.quaternion);
      (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - f) * 0.8;
      if (f >= 1) r.mesh.visible = false;
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      this.flash.intensity *= Math.exp(-dt * 9);
      if (this.flashT <= 0) {
        this.flash.intensity = 0;
        this.flash.color.set("#ff9a3a");
      }
    }
  }

  dispose() {
    for (const p of [this.fire, this.smoke]) {
      p.points.geometry.dispose();
      p.mat.dispose();
    }
    this.rings.forEach((r) => (r.mesh.material as THREE.Material).dispose());
    this.ringGeo.dispose();
    this.flash.dispose();
    this.textures.forEach((t) => t.dispose());
  }
}
