// Scenario factory across all chapters (sniper + assault).

import type { MissionId } from "../types";
import { AtlasValley } from "./atlas";
import { FesMedina } from "./fes";
import { createScenario, type Scenario, type ScenarioCtx } from "./scenarios";

export function buildScenario(id: MissionId, ctx: ScenarioCtx): Scenario {
  if (id === "fes") return new FesMedina(ctx);
  if (id === "atlas") return new AtlasValley(ctx);
  return createScenario(id, ctx);
}
