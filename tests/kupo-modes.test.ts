import test from "node:test";
import assert from "node:assert/strict";
import { automaticPlan, automaticPool, defaultKupoSettings, kupoEfforts, kupoModeLabel, kupoThinking, type DecisionModelInfo } from "../src/index.ts";
import { generatedPriceCatalogs } from "./fixtures/prices.ts";

test("mode effort follows task complexity with genuine supported levels and never exceeds xhigh", () => {
  const model: DecisionModelInfo = { id: "generated-mode-model", name: "Generated mode", contextWindow: 32768, maxTokens: 512, imageInput: false, thinkingLevels: ["low", "medium", "high"], kupoThinkingLevels: ["low", "medium", "high"] };
  assert.equal(kupoThinking(model, "savings", "simple"), "low"); assert.equal(kupoThinking(model, "savings", "complex"), "high");
  assert.equal(kupoThinking(model, "balanced", "moderate"), "medium");
  assert.equal(kupoThinking(model, "performance", "complex"), "high", "a model without xhigh/max runs Performance at High");
  assert.deepEqual(kupoEfforts(model, "performance"), ["high"]);
  assert.deepEqual(kupoEfforts({ ...model, kupoThinkingLevels: ["high", "xhigh", "max"] }, "performance"), ["high", "xhigh"], "Kupo never chooses Max");
  assert.deepEqual(kupoEfforts({ ...model, kupoThinkingLevels: ["low", "high", "xhigh", "max"] }, "balanced"), ["low", "high", "xhigh"]);
  assert.deepEqual(kupoEfforts({ ...model, kupoThinkingLevels: ["low", "medium"] }, "performance"), [], "Performance never goes below High");
  assert.deepEqual(kupoEfforts({ ...model, kupoThinkingLevels: ["high"], kupoThinkingMinimumOutput: { high: 17408 } }, "performance", 512), [], "High still needs its complete thinking budget");
  const capped = { ...model, kupoThinkingLevels: ["low", "medium", "high", "xhigh", "max"] as DecisionModelInfo["kupoThinkingLevels"] };
  assert.deepEqual(["simple", "moderate", "complex"].map((complexity) => kupoThinking(capped, "performance", complexity as "simple")), ["high", "xhigh", "xhigh"]);
  assert.deepEqual(["simple", "moderate", "complex"].map((complexity) => kupoThinking(capped, "balanced", complexity as "simple")), ["low", "medium", "xhigh"]);
  assert.deepEqual(["simple", "moderate", "complex"].map((complexity) => kupoThinking(capped, "savings", complexity as "simple")), ["low", "medium", "high"]);
  assert.throws(() => automaticPool(defaultKupoSettings(), [{ ...model, id: "generated-frontier-name-only", environments: ["Local"] }], "Local", 0,
    { mode: "performance", profileId: "default" }), /No configured model/);
});

test("Savings and Performance class models by exact published price without a profile, and Dynamic resolves a mode per request", () => {
  const all = ["low", "medium", "high", "xhigh", "max"] as const;
  const base = { contextWindow: 32768, maxTokens: 4096, imageInput: false, environments: ["Local" as const], thinkingLevels: [...all] };
  const economy: DecisionModelInfo = { ...base, id: "gpt-5.4-nano", name: "GPT-5.4 nano", kupoThinkingLevels: ["low", "medium", "high"] };
  const frontier: DecisionModelInfo = { ...base, id: "gpt-6-astra", name: "GPT-6 Astra", kupoThinkingLevels: ["high", "xhigh", "max"] };
  const unpriced: DecisionModelInfo = { ...base, id: "generated-unpriced-model", name: "Generated unpriced", kupoThinkingLevels: [...all] };
  const priceCatalogs = generatedPriceCatalogs();
  const pool = (mode: "savings" | "performance" | "dynamic", catalogs = priceCatalogs) =>
    automaticPool(defaultKupoSettings(), [economy, frontier, unpriced], "Local", 0, { mode, profileId: "default", priceCatalogs: catalogs });
  assert.deepEqual(pool("savings").candidates.map((model) => model.id), ["gpt-5.4-nano"]);
  assert.deepEqual(pool("performance").candidates.map((model) => model.id), ["gpt-6-astra"], "Performance task roles are frontier only, even for README/summary/trivial work");
  assert.throws(() => pool("savings", []), /No configured model/);
  assert.throws(() => pool("performance", []), /No configured model/);
  const dynamic = pool("dynamic");
  assert.deepEqual(dynamic.capabilities.map((capability) => [capability.modelId, capability.modelClass?.category ?? null, capability.modelClass?.basis ?? null, capability.modes]), [
    ["gpt-5.4-nano", "economy", "published-price", ["balanced", "savings"]], ["gpt-6-astra", "frontier", "published-price", ["balanced", "performance"]],
    ["generated-unpriced-model", null, null, ["balanced"]]]);
  const turn = (mode: "dynamic" | "performance") => ({ mode, candidateModelIds: dynamic.candidates.map((model) => model.id), modelSnapshots: dynamic.candidates,
    capabilities: dynamic.capabilities, cascadePairs: [], critiquePairs: [], policy: defaultKupoSettings() });
  const plan = (modelId: string, complexity: "simple" | "moderate" | "complex", taskKind: "substantive" | "summary" | "trivial", efforts?: Record<string, "high">, mode: "dynamic" | "performance" = "dynamic") => {
    const result = automaticPlan({ pattern: "single", modelId, complexity, taskKind, confidence: 0.9, reason: "Generated route.", ...(efforts ? { efforts } : {}) }, turn(mode));
    return [result.mode ?? null, result.efforts?.[modelId]];
  };
  assert.deepEqual(plan("gpt-5.4-nano", "simple", "summary"), ["savings", "low"]);
  assert.deepEqual(plan("gpt-6-astra", "complex", "substantive"), ["performance", "xhigh"]);
  assert.deepEqual(plan("gpt-5.4-nano", "moderate", "substantive"), ["balanced", "medium"]);
  assert.deepEqual(plan("gpt-6-astra", "simple", "trivial"), ["balanced", "high"], "a frontier model is never labeled Savings");
  assert.deepEqual(plan("generated-unpriced-model", "complex", "substantive"), ["balanced", "xhigh"], "an unclassed model never runs as Performance");
  assert.deepEqual(plan("gpt-6-astra", "complex", "substantive", { "gpt-6-astra": "high" }), ["performance", "high"], "an advised High is a valid Performance effort");
  assert.throws(() => plan("gpt-6-astra", "complex", "substantive", { "gpt-6-astra": "max" } as unknown as Record<string, "high">), /effort/, "advised Max is refused, never clamped");
  assert.deepEqual(plan("gpt-6-astra", "complex", "substantive", undefined, "performance"), [null, "xhigh"]);
  assert.throws(() => plan("gpt-5.4-nano", "complex", "substantive", undefined, "performance"), /non-frontier/);
  assert.throws(() => plan("gpt-5.4-nano", "simple", "summary", undefined, "performance"), /non-frontier/, "no README/summary/trivial exception");
  assert.equal(kupoModeLabel("dynamic", "savings"), "Dynamic: Savings");
  assert.equal(kupoModeLabel("performance"), "Performance");
});
