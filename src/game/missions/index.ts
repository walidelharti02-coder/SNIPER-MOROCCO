// Scenario factory across all chapters (sniper + assault).

import type { MissionId } from "../types";
import { FesMedina } from "./fes";
import { createScenario, type Scenario, type ScenarioCtx } from "./scenarios";

export function buildScenario(id: MissionId, ctx: ScenarioCtx): Scenario {
  return id === "fes" ? new FesMedina(ctx) : createScenario(id, ctx);
}
