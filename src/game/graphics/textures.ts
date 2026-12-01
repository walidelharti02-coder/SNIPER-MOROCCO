// Procedural canvas textures (no downloads): ground splats, corrugated
// container steel, concrete, adobe kasbah walls, lit window façades, water
// normals and soft sprites for muzzle flash / smoke / fire.

import * as THREE from "three";
import { makeRng } from "../math";

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (!g) throw new Error("2D canvas unavailable");
  return { c, g };
}

function tex(c: HTMLCanvasElement, color = true, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

function grain(g: CanvasRenderingContext2D, w: number, h: number, n: number, seed: number, colors: string[], size = 2) {
  const r = makeRng(seed);
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[Math.floor(r() * colors.length)];
    const s = 0.5 + r() * size;
    g.fillRect(r() * w, r() * h, s, s);
  }
}

export function groundTexture(base: string, specks: string[], seed: number): THREE.CanvasTexture {
  const { c, g } = canvas(256, 256);
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  grain(g, 256, 256, 9000, seed, specks, 2.5);
  return tex(c);
}

export function containerTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(128, 64);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 128, 64);
  for (let x = 0; x < 128; x += 6) {
    g.fillStyle = "rgba(0,0,0,0.22)";
    g.fillRect(x, 0, 2, 64);
    g.fillStyle = "rgba(255,255,255,0.25)";
    g.fillRect(x + 3, 0, 1, 64);
  }
  g.fillStyle = "rgba(60,30,10,0.25)";
  grain(g, 128, 64, 600, 3, ["rgba(90,50,20,0.35)", "rgba(0,0,0,0.2)"], 3);
  g.strokeStyle = "rgba(0,0,0,0.5)";
  g.lineWidth = 3;
  g.strokeRect(1, 1, 126, 62);
  return tex(c);
}

export function concreteTexture(seed = 5, base = "#8d8a84"): THREE.CanvasTexture {
  const { c, g } = canvas(256, 256);
  g.fillStyle = base;
  g.fillRect(0, 0, 256, 256);
  grain(g, 256, 256, 7000, seed, ["#7a7772", "#9c9993", "#6d6a66", "#a5a29c"], 2);
  g.strokeStyle = "rgba(0,0,0,0.18)";
  for (let y = 0; y < 256; y += 64) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(256, y);
    g.stroke();
  }
  return tex(c);
}

export function adobeTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(256, 256);
  g.fillStyle = "#b9764a";
  g.fillRect(0, 0, 256, 256);
  grain(g, 256, 256, 8000, 11, ["#a8653c", "#c98a5c", "#9a5a35", "#d39a6b"], 3);
  // decorative brick bands (kasbah)
  g.fillStyle = "rgba(70,35,15,0.35)";
  for (let y = 40; y < 256; y += 96) {
    for (let x = 0; x < 256; x += 16) g.fillRect(x + ((y / 96) % 2) * 8, y, 9, 6);
  }
  return tex(c);
}

/** façade with randomly lit windows; emissive copy returned separately */
export function windowsTexture(seed: number, wall: string): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const W = 128;
  const H = 256;
  const a = canvas(W, H);
  const b = canvas(W, H);
  a.g.fillStyle = wall;
  a.g.fillRect(0, 0, W, H);
  grain(a.g, W, H, 1500, seed, ["rgba(0,0,0,0.15)", "rgba(255,255,255,0.08)"], 2);
  b.g.fillStyle = "#000";
  b.g.fillRect(0, 0, W, H);
  const r = makeRng(seed);
  for (let y = 8; y < H; y += 32) {
    for (let x = 8; x < W; x += 30) {
      a.g.fillStyle = "#1b2230";
      a.g.fillRect(x, y, 16, 20);
      if (r() < 0.38) {
        const warm = r() < 0.75;
        b.g.fillStyle = warm ? "#ffcf7a" : "#9fc6ff";
        b.g.fillRect(x + 1, y + 1, 14, 18);
      }
    }
  }
  return { map: tex(a.c), emissive: tex(b.c) };
}

export function waterNormal(): THREE.CanvasTexture {
  const S = 256;
  const { c, g } = canvas(S, S);
  const img = g.createImageData(S, S);
  const h = (x: number, y: number) => {
    const u = (x / S) * Math.PI * 2;
    const v = (y / S) * Math.PI * 2;
    return Math.sin(u * 3 + v * 2) * 0.5 + Math.sin(u * 7 - v * 5) * 0.25 + Math.sin(u * 13 + v * 11) * 0.12 + Math.sin(-u * 5 + v * 17) * 0.1;
  };
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const nx = -(h(x + 1, y) - h(x - 1, y)) * 2;
      const ny = -(h(x, y + 1) - h(x, y - 1)) * 2;
      const l = Math.hypot(nx, ny, 1);
      const i = (y * S + x) * 4;
      img.data[i] = ((nx / l) * 0.5 + 0.5) * 255;
      img.data[i + 1] = ((ny / l) * 0.5 + 0.5) * 255;
      img.data[i + 2] = (0.5 / l + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  g.putImageData(img, 0, 0);
  return tex(c, false);
}

export function radialSprite(inner: string, mid: string, outer = "rgba(0,0,0,0)"): THREE.CanvasTexture {
  const { c, g } = canvas(128, 128);
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, inner);
  gr.addColorStop(0.35, mid);
  gr.addColorStop(1, outer);
  g.fillStyle = gr;
  g.fillRect(0, 0, 128, 128);
  return tex(c, true, false);
}

/** 4-point star muzzle flash */
export function flashSprite(): THREE.CanvasTexture {
  const { c, g } = canvas(128, 128);
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 60);
  gr.addColorStop(0, "rgba(255,255,230,1)");
  gr.addColorStop(0.25, "rgba(255,190,80,0.9)");
  gr.addColorStop(1, "rgba(255,90,0,0)");
  g.fillStyle = gr;
  g.beginPath();
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2;
    const rr = k % 2 ? 18 : k % 4 === 0 ? 62 : 38;
    g.lineTo(64 + Math.cos(a) * rr, 64 + Math.sin(a) * rr);
  }
  g.closePath();
  g.fill();
  return tex(c, true, false);
}

export function flagTexture(colors: [string, string]): THREE.CanvasTexture {
  const { c, g } = canvas(64, 32);
  g.fillStyle = colors[0];
  g.fillRect(0, 0, 64, 32);
  g.fillStyle = colors[1];
  g.beginPath();
  const cx = 32;
  const cy = 16;
  for (let k = 0; k < 10; k++) {
    const a = -Math.PI / 2 + (k * Math.PI * 4) / 5;
    g.lineTo(cx + Math.cos(a) * 9, cy + Math.sin(a) * 9);
  }
  g.closePath();
  g.lineWidth = 2;
  g.strokeStyle = colors[1];
  g.stroke();
  return tex(c, true, false);
}

/** Fassi zellige: 8-point khatam stars in a glazed tile grid (Bab Boujloud blue / Bou Inania green) */
export function zelligeTexture(kind: "blue" | "green"): THREE.CanvasTexture {
  const S = 256;
  const { c, g } = canvas(S, S);
  const pal = kind === "blue" ? { base: "#1d4f9a", star: "#2f6fd0", line: "#e3b64a", dot: "#f2ead7", deep: "#123a73" } : { base: "#1f6b4a", star: "#2f8f63", line: "#e7d6a8", dot: "#f2ead7", deep: "#124a33" };
  g.fillStyle = pal.base;
  g.fillRect(0, 0, S, S);
  const star = (cx: number, cy: number, r: number, fill: string, stroke: string) => {
    g.beginPath();
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + Math.PI / 8;
      const rr = k % 2 === 0 ? r : r * 0.72;
      g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
    }
    g.closePath();
    g.fillStyle = fill;
    g.fill();
    g.lineWidth = 3;
    g.strokeStyle = stroke;
    g.stroke();
  };
  const cell = S / 2;
  for (let y = 0; y <= 2; y++)
    for (let x = 0; x <= 2; x++) {
      star(x * cell, y * cell, cell * 0.42, pal.star, pal.line);
      star(x * cell, y * cell, cell * 0.18, pal.dot, pal.deep);
      star(x * cell + cell / 2, y * cell + cell / 2, cell * 0.22, pal.deep, pal.line);
    }
  // interlace lines
  g.strokeStyle = pal.line;
  g.lineWidth = 2;
  for (let k = 0; k <= 4; k++) {
    g.beginPath();
    g.moveTo((k * S) / 2 - S, 0);
    g.lineTo((k * S) / 2, S);
    g.moveTo((k * S) / 2 + S, 0);
    g.lineTo((k * S) / 2, S);
    g.globalAlpha = 0.35;
    g.stroke();
    g.globalAlpha = 1;
  }
  // glaze irregularity (hand-cut tiles)
  grain(g, S, S, 2500, kind === "blue" ? 61 : 67, ["rgba(255,255,255,0.08)", "rgba(0,0,0,0.12)"], 3);
  return tex(c);
}

/** woven market textiles / awnings: bold Amazigh stripes */
export function textileTexture(): THREE.CanvasTexture {
  const { c, g } = canvas(256, 256);
  const cols = ["#b3261e", "#e0a526", "#1d3f7a", "#f1e6cf", "#6b2a5a", "#2e7d4f", "#c8571b"];
  const r = makeRng(77);
  let y = 0;
  while (y < 256) {
    const h = 6 + Math.floor(r() * 22);
    g.fillStyle = cols[Math.floor(r() * cols.length)];
    g.fillRect(0, y, 256, h);
    if (r() < 0.4) {
      g.fillStyle = cols[Math.floor(r() * cols.length)];
      for (let x = 0; x < 256; x += 16) {
        g.beginPath();
        g.moveTo(x, y + h);
        g.lineTo(x + 8, y);
        g.lineTo(x + 16, y + h);
        g.fill();
      }
    }
    y += h;
  }
  grain(g, 256, 256, 3000, 79, ["rgba(0,0,0,0.15)", "rgba(255,255,255,0.08)"], 2);
  return tex(c);
}

/** Hassan II minaret / prayer-hall façade: carved marble with lit pointed
 *  arches, green zellige bands — map + matching emissive (floodlit at night) */
export function mosqueFacade(seed: number): { map: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const S = 512;
  const a = canvas(S, S);
  const e = canvas(S, S);
  const g = a.g;
  const ge = e.g;
  g.fillStyle = "#d8cfbd";
  g.fillRect(0, 0, S, S);
  grain(g, S, S, 6000, seed, ["#cfc5b1", "#e2d9c7", "#c6bba5"], 2);
  ge.fillStyle = "#000";
  ge.fillRect(0, 0, S, S);
  // green zellige bands
  for (const y of [0, 236]) {
    g.fillStyle = "#1f6a4d";
    g.fillRect(0, y, S, 40);
    for (let x = 0; x < S; x += 32) {
      g.fillStyle = "#e7d9a6";
      g.beginPath();
      g.moveTo(x + 16, y + 6);
      g.lineTo(x + 26, y + 20);
      g.lineTo(x + 16, y + 34);
      g.lineTo(x + 6, y + 20);
      g.closePath();
      g.fill();
    }
    ge.fillStyle = "rgba(60,255,140,0.35)";
    ge.fillRect(0, y, S, 40);
  }
  // carved pointed arches (lit from inside)
  const arch = (x: number, y: number, w: number, h: number) => {
    const path = (ctx: CanvasRenderingContext2D) => {
      ctx.beginPath();
      ctx.moveTo(x, y + h);
      ctx.lineTo(x, y + w * 0.6);
      ctx.quadraticCurveTo(x, y, x + w / 2, y - w * 0.15);
      ctx.quadraticCurveTo(x + w, y, x + w, y + w * 0.6);
      ctx.lineTo(x + w, y + h);
      ctx.closePath();
    };
    path(g);
    g.fillStyle = "#3a2f22";
    g.fill();
    g.strokeStyle = "#b9a988";
    g.lineWidth = 3;
    g.stroke();
    path(ge);
    ge.fillStyle = "rgba(255,214,150,0.95)";
    ge.fill();
  };
  for (let k = 0; k < 4; k++) arch(28 + k * 120, 70, 60, 150);
  for (let k = 0; k < 8; k++) arch(14 + k * 62, 300, 34, 90);
  // geometric carving lattice
  g.strokeStyle = "rgba(120,100,70,0.35)";
  g.lineWidth = 1;
  for (let x = 0; x < S; x += 16)
    for (let y = 400; y < S; y += 16) {
      g.strokeRect(x + 2, y + 2, 12, 12);
    }
  return { map: tex(a.c), emissive: tex(e.c) };
}
