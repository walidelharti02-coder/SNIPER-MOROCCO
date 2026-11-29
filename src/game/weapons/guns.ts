// Multi-role loadout: the armory sniper rifle plus issued assault weapons.
// Pure data, safe for SSR. Damage model: guards have 100 HP, a sniper round
// always kills, AR/SMG rounds fall off with range; headshots multiply.

import type { BallisticProfile } from "../ballistics";

export type WeaponClass = "sniper" | "ar" | "smg";

export interface GunDef {
  cls: Exclude<WeaponClass, "sniper">;
  name: string;
  nameAr: string;
  /** rounds per minute (full-auto) */
  rpm: number;
  mag: number;
  reserve: number;
  /** body damage at close range (guards have 100 HP) */
  damage: number;
  headMul: number;
  /** damage falloff: full until `start` m, `minMul` from `end` m */
  falloff: { start: number; end: number; minMul: number };
  ballistic: BallisticProfile;
  /** cone half-angle in mrad */
  hipSpread: number;
  adsSpread: number;
  /** recoil per shot (rad): vertical climb + random horizontal */
  recoil: { v: number; h: number };
  /** ADS magnification (red dot / holo) */
  ads: number;
  reload: number;
  suppression: number;
  color: string;
}

export const GUNS: Record<GunDef["cls"], GunDef> = {
  ar: {
    cls: "ar",
    name: "Atlas AR-7",
    nameAr: "أطلس AR-7",
    rpm: 720,
    mag: 30,
    reserve: 150,
    damage: 34,
    headMul: 3,
    falloff: { start: 60, end: 220, minMul: 0.7 },
    ballistic: { muzzle: 880, drag: 0.0011 },
    hipSpread: 22,
    adsSpread: 3,
    recoil: { v: 0.0065, h: 0.0035 },
    ads: 1.8,
    reload: 2.1,
    suppression: 0,
    color: "#8a7656",
  },
  smg: {
    cls: "smg",
    name: "Derb-9",
    nameAr: "الدرب 9",
    rpm: 900,
    mag: 32,
    reserve: 192,
    damage: 27,
    headMul: 2.6,
    falloff: { start: 18, end: 55, minMul: 0.55 },
    ballistic: { muzzle: 400, drag: 0.0025 },
    hipSpread: 14,
    adsSpread: 5,
    recoil: { v: 0.0042, h: 0.004 },
    ads: 1.35,
    reload: 1.7,
    suppression: 0.15,
    color: "#3a3f46",
  },
};

export const WEAPON_LABEL: Record<WeaponClass, { ar: string; fr: string; icon: string }> = {
  sniper: { ar: "قناصة", fr: "SNIPER", icon: "🎯" },
  ar: { ar: "رشاش هجومي", fr: "ASSAULT", icon: "🔫" },
  smg: { ar: "رشاش خفيف", fr: "SMG", icon: "⚡" },
};

/** damage of one AR/SMG round at `distance` m */
export function gunDamage(g: GunDef, distance: number, head: boolean) {
  const f = g.falloff;
  const k = distance <= f.start ? 1 : distance >= f.end ? f.minMul : 1 - ((distance - f.start) / (f.end - f.start)) * (1 - f.minMul);
  return g.damage * k * (head ? g.headMul : 1);
}
