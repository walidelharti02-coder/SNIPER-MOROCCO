// "ورشة الأسلحة" — rifles, upgrades and tactical credits (DH), persisted in
// localStorage. Pure data + helpers; safe to import during SSR.

import type { RifleId, UpgradeId, VisionMode } from "./types";
import type { BallisticProfile } from "./ballistics";

export interface RifleDef {
  id: RifleId;
  name: string;
  nameAr: string;
  kind: string;
  price: number;
  ballistic: BallisticProfile;
  /** seconds to cycle the bolt / follow-up */
  cycle: number;
  /** 0 = deafening, 1 = silent */
  suppression: number;
  /** damage vs vehicles: shots to kill an engine */
  engineShots: number;
  swayMul: number;
  visions: VisionMode[] | "all";
  color: string;
  desc: string;
  /** rounds per magazine + calibre shown on the HUD */
  mag: number;
  caliber: string;
}

export const RIFLES: Record<RifleId, RifleDef> = {
  m24: {
    id: "m24",
    name: "Atlas-M24",
    nameAr: "أطلس M24",
    kind: "Bolt-Action",
    price: 0,
    ballistic: { muzzle: 790, drag: 0.00042 },
    cycle: 1.15,
    suppression: 0,
    engineShots: 2,
    swayMul: 1,
    visions: [],
    color: "#3d4a2f",
    desc: "دقة متوازنة · Précision équilibrée",
    mag: 5,
    caliber: "7.62mm",
  },
  ghost: {
    id: "ghost",
    name: "Ghost-V9",
    nameAr: "الشبح V9",
    kind: "Suppressed Stealth",
    price: 2500,
    ballistic: { muzzle: 610, drag: 0.0005 },
    cycle: 0.55,
    suppression: 0.9,
    engineShots: 3,
    swayMul: 0.85,
    visions: [],
    color: "#1c1f24",
    desc: "طلقة صامتة · Tir silencieux, rapide",
    mag: 10,
    caliber: "6.5mm",
  },
  sahara: {
    id: "sahara",
    name: "Sahara-50",
    nameAr: "الصحراء 50",
    kind: "Heavy Anti-Materiel",
    price: 6000,
    ballistic: { muzzle: 880, drag: 0.00028 },
    cycle: 1.6,
    suppression: 0,
    engineShots: 1,
    swayMul: 1.25,
    visions: "all",
    color: "#b89a6a",
    desc: "كتهرس المحركات · Thermique + Vision nocturne",
    mag: 10,
    caliber: ".50 BMG",
  },
};

export interface UpgradeDef {
  id: UpgradeId;
  nameAr: string;
  name: string;
  max: number;
  cost: (level: number) => number;
  desc: string;
}

export const UPGRADES: Record<UpgradeId, UpgradeDef> = {
  scope: { id: "scope", nameAr: "تكبير المنظار", name: "Scope Zoom", max: 2, cost: (l) => 900 * (l + 1), desc: "Lvl1: 16x · Lvl2: zoom plus fluide" },
  breath: { id: "breath", nameAr: "ثبات النفس", name: "Breath Stability", max: 3, cost: (l) => 600 * (l + 1), desc: "-20% balancement · +2s كتم النفس" },
  suppressor: { id: "suppressor", nameAr: "كاتم الصوت", name: "Suppressor", max: 2, cost: (l) => 1100 * (l + 1), desc: "طلقة أقل صوت للحراس" },
  ap: { id: "ap", nameAr: "رصاص خارق", name: "Armor-Piercing", max: 2, cost: (l) => 1000 * (l + 1), desc: "-1 طلقة باش تطيح محرك" },
};

export interface ArmoryState {
  credits: number;
  owned: RifleId[];
  equipped: RifleId;
  upgrades: Record<UpgradeId, number>;
  completed: string[];
  bestScores: Record<string, number>;
  nickname: string;
  city: string;
  dailyDone: string;
}

const KEY = "atlashawk:armory:v1";

export const defaultArmory = (): ArmoryState => ({
  credits: 1500,
  owned: ["m24"],
  equipped: "m24",
  upgrades: { scope: 0, breath: 0, suppressor: 0, ap: 0 },
  completed: [],
  bestScores: {},
  nickname: "",
  city: "Casablanca",
  dailyDone: "",
});

export function loadArmory(): ArmoryState {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return defaultArmory();
    const parsed = JSON.parse(raw) as Partial<ArmoryState>;
    const d = defaultArmory();
    return { ...d, ...parsed, upgrades: { ...d.upgrades, ...(parsed.upgrades ?? {}) } };
  } catch {
    return defaultArmory();
  }
}

export function saveArmory(s: ArmoryState) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

/** test mode: 999,999 DH, every rifle, every upgrade maxed, every chapter cleared */
export function unlockAllArmory(s: ArmoryState): ArmoryState {
  return {
    ...s,
    credits: 999_999,
    owned: Object.keys(RIFLES) as RifleId[],
    equipped: "sahara",
    upgrades: Object.fromEntries(Object.entries(UPGRADES).map(([k, u]) => [k, u.max])) as ArmoryState["upgrades"],
    completed: ["tangier", "atlas", "merzouga", "casablanca", "toubkal", "fes", "tangier_raid"],
  };
}

export function buyRifle(s: ArmoryState, id: RifleId): ArmoryState | null {
  const r = RIFLES[id];
  if (s.owned.includes(id) || s.credits < r.price) return null;
  return { ...s, credits: s.credits - r.price, owned: [...s.owned, id], equipped: id };
}

export function buyUpgrade(s: ArmoryState, id: UpgradeId): ArmoryState | null {
  const u = UPGRADES[id];
  const lvl = s.upgrades[id];
  if (lvl >= u.max) return null;
  const cost = u.cost(lvl);
  if (s.credits < cost) return null;
  return { ...s, credits: s.credits - cost, upgrades: { ...s.upgrades, [id]: lvl + 1 } };
}

/** effective loadout numbers used by the engine */
export interface Loadout {
  rifle: RifleDef;
  zooms: number[];
  swayMul: number;
  breathSeconds: number;
  suppression: number;
  engineShots: number;
  allVisions: boolean;
}

export function loadoutFor(s: ArmoryState): Loadout {
  const rifle = RIFLES[s.equipped] ?? RIFLES.m24;
  const u = s.upgrades;
  const zooms = u.scope >= 1 || rifle.id === "sahara" ? [1, 4, 8, 16] : [1, 4, 8];
  return {
    rifle,
    zooms,
    swayMul: rifle.swayMul * (1 - 0.2 * u.breath),
    breathSeconds: 4 + 2 * u.breath,
    suppression: Math.min(1, rifle.suppression + 0.35 * u.suppressor),
    engineShots: Math.max(1, rifle.engineShots - u.ap),
    allVisions: rifle.visions === "all",
  };
}

/** deterministic daily contract */
export interface DailyContract {
  date: string;
  mission: string;
  textAr: string;
  text: string;
  bonus: number;
  kind: "longshot" | "headshots" | "stealth";
  value: number;
}

export function dailyContract(date = new Date()): DailyContract {
  const key = date.toISOString().slice(0, 10);
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const missions = ["tangier", "atlas", "merzouga", "casablanca", "toubkal"];
  const mission = missions[h % missions.length];
  const kind = (["longshot", "headshots", "stealth"] as const)[(h >>> 3) % 3];
  const value = kind === "longshot" ? 450 + ((h >>> 5) % 4) * 100 : kind === "headshots" ? 3 + ((h >>> 5) % 3) : 1;
  const textAr =
    kind === "longshot" ? `دير طلقة قاتلة أكثر من ${value} م` : kind === "headshots" ? `${value} طلقات فالراس فمهمة وحدة` : "كمّل المهمة بتخفي 100%";
  const text = kind === "longshot" ? `Kill shot > ${value} m` : kind === "headshots" ? `${value} headshots in one mission` : "Finish with 100% stealth";
  return { date: key, mission, textAr, text, bonus: 750, kind, value };
}
