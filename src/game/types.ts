// Shared game-wide types.

export type MissionId = "tangier" | "atlas" | "merzouga" | "casablanca" | "toubkal";
export type VisionMode = "optical" | "thermal" | "night";
export type Quality = "Ultra" | "High" | "Medium";
export type RifleId = "m24" | "ghost" | "sahara";
export type UpgradeId = "scope" | "breath" | "suppressor" | "ap";

export interface QualityProfile {
  pixelRatio: number;
  shadowMap: number;
  shadows: boolean;
  godrays: boolean;
  particles: number;
  terrainSegments: number;
}

export const QUALITY: Record<Quality, QualityProfile> = {
  Ultra: { pixelRatio: 2, shadowMap: 2048, shadows: true, godrays: true, particles: 1, terrainSegments: 200 },
  High: { pixelRatio: 1.5, shadowMap: 1024, shadows: true, godrays: true, particles: 0.7, terrainSegments: 150 },
  Medium: { pixelRatio: 1, shadowMap: 512, shadows: false, godrays: false, particles: 0.45, terrainSegments: 100 },
};

export type ObjectiveState = "active" | "done" | "failed";

export interface ObjectiveView {
  id: string;
  label: string;
  state: ObjectiveState;
  progress?: string;
}

/** what a bullet hit, resolved by the world */
export interface HitInfo {
  kind: "guard" | "hostage" | "vehicle-engine" | "vehicle-tire" | "vehicle-body" | "barrel" | "transformer" | "boat-engine" | "static" | "terrain" | "water" | "none";
  point: { x: number; y: number; z: number };
  distance: number;
  headshot: boolean;
  /** opaque reference used by the scenario */
  ref?: unknown;
  lethal: boolean;
}
