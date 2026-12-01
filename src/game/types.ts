// Shared game-wide types.

export type MissionId = "tangier" | "atlas" | "merzouga" | "casablanca" | "toubkal" | "fes" | "tangier_raid";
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
  /** half-resolution HDR bloom (3 draw calls) */
  bloom: boolean;
  /** real HDRI sky resolution */
  hdri: "1k" | "2k";
  msaa: number;
  /** half-res screen-space ambient occlusion */
  ao: boolean;
  /** ray-march steps for fog banks (0 = analytic height fog only) */
  fogSteps: number;
}

export const QUALITY: Record<Quality, QualityProfile> = {
  Ultra: { pixelRatio: 2, shadowMap: 4096, shadows: true, godrays: true, particles: 1, terrainSegments: 256, bloom: true, hdri: "2k", msaa: 4, ao: true, fogSteps: 7 },
  High: { pixelRatio: 1.5, shadowMap: 2048, shadows: true, godrays: true, particles: 0.8, terrainSegments: 180, bloom: true, hdri: "2k", msaa: 2, ao: true, fogSteps: 5 },
  Medium: { pixelRatio: 1, shadowMap: 1024, shadows: true, godrays: false, particles: 0.5, terrainSegments: 110, bloom: false, hdri: "1k", msaa: 0, ao: false, fogSteps: 3 },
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
