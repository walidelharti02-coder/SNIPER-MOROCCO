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
