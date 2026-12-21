import test from "node:test";
import assert from "node:assert/strict";
import { automaticPlan, automaticPool, defaultKupoSettings, defaultKupoWorkflows, kupoWorkflowAllowed, remainingKupoRoles, validateKupoWorkflows,
  type AutomaticKupoSettings, type DecisionModelInfo, type KupoConstraints, type KupoMode, type KupoWorkflowSettings, type RoutingSnapshot } from "../src/index.ts";
import { generatedPriceCatalogs } from "./fixtures/prices.ts";

const all = ["low", "medium", "high", "xhigh", "max"] as const;
const hosted = (id: string, providerId: string, extra: Partial<DecisionModelInfo> = {}): DecisionModelInfo => ({ id, name: `Generated ${id}`, providerId, apiModelId: id, source: "hosted",
  endpointBoundary: "network", contextWindow: 65536, maxTokens: 4096, imageInput: false, environments: ["Local"], thinkingLevels: [...all], kupoThinkingLevels: [...all], ...extra });
const local = hosted("generated-local-model", "local.generated", { name: "Generated local", source: "local", endpointBoundary: "loopback", apiModelId: "generated-local-api", thinkingLevels: [], kupoThinkingLevels: [] });
const nano = hosted("gpt-5.4-nano", "hosted.openai"), sonnet = hosted("claude-sonnet-4.6", "hosted.anthropic"), astra = hosted("gpt-6-astra", "hosted.openai");
const opus = hosted("claude-opus-4.6", "hosted.anthropic"), unpriced = hosted("generated-unpriced-model", "hosted.generated");
const models = [local, nano, sonnet, astra, opus, unpriced];
const settings = (workflows?: Partial<KupoWorkflowSettings>, extra: Partial<AutomaticKupoSettings> = {}): AutomaticKupoSettings =>
  ({ ...defaultKupoSettings(), ...extra, ...(workflows ? { workflows: { ...defaultKupoWorkflows(), ...workflows } } : {}) });
const constraints = (mode: KupoMode, extra: KupoConstraints = {}): KupoConstraints => ({ mode, profileId: "default", priceCatalogs: generatedPriceCatalogs(), ...extra });
const pool = (mode: KupoMode, policy = settings(), extra: KupoConstraints = {}, pool = models) => automaticPool(policy, pool, "Local", 0, constraints(mode, extra));
const pairs = (entries: Array<{ modelId: string; escalationId?: string; criticId?: string }>) => entries.map((pair) => `${pair.modelId}>${pair.escalationId ?? pair.criticId}`);
const turn = (mode: KupoMode, policy = settings(), extra: KupoConstraints = {}, pool_ = models): RoutingSnapshot => {
  const result = pool(mode, policy, extra, pool_);
  return { mode, policy, candidateModelIds: result.candidates.map((model) => model.id), modelSnapshots: result.candidates, capabilities: result.capabilities,
    cascadePairs: result.cascadePairs, critiquePairs: result.critiquePairs, council: result.council, longTask: result.longTask };
};
const plan = (routing: RoutingSnapshot, value: Record<string, unknown>) => automaticPlan({ complexity: "moderate", taskKind: "substantive", confidence: 0.9, reason: "Generated route.", ...value }, routing);

test("Cascade pairs a strictly cheaper class with a pricier one without reviewed profiles, honoring overrides, exclusions and the switch", () => {
  const balanced = pool("balanced");
  assert.deepEqual(balanced.capabilities.map((capability) => [capability.modelId, capability.cascadeClass, capability.lab]), [
    ["generated-local-model", "economy", "local"], ["gpt-5.4-nano", "economy", "openai"], ["claude-sonnet-4.6", "standard", "anthropic"],
    ["gpt-6-astra", "frontier", "openai"], ["claude-opus-4.6", "frontier", "anthropic"], ["generated-unpriced-model", null, "unknown"]]);
  assert.deepEqual(pairs(balanced.cascadePairs), ["generated-local-model>claude-sonnet-4.6", "generated-local-model>gpt-6-astra", "generated-local-model>claude-opus-4.6",
    "gpt-5.4-nano>claude-sonnet-4.6", "gpt-5.4-nano>gpt-6-astra", "gpt-5.4-nano>claude-opus-4.6", "claude-sonnet-4.6>gpt-6-astra", "claude-sonnet-4.6>claude-opus-4.6"]);
  const overridden = pool("balanced", settings({ cascade: { enabled: true, classes: { "claude-sonnet-4.6": "excluded", "generated-unpriced-model": "standard", "gpt-5.4-nano": "frontier" } } }));
  assert.deepEqual(pairs(overridden.cascadePairs), ["generated-local-model>gpt-5.4-nano", "generated-local-model>gpt-6-astra", "generated-local-model>claude-opus-4.6",
    "generated-local-model>generated-unpriced-model", "generated-unpriced-model>gpt-5.4-nano", "generated-unpriced-model>gpt-6-astra", "generated-unpriced-model>claude-opus-4.6"]);
  assert.deepEqual(pool("balanced", settings({ cascade: { enabled: false } })).cascadePairs, []);
  assert.deepEqual(pairs(pool("savings").cascadePairs), ["generated-local-model>claude-sonnet-4.6", "gpt-5.4-nano>claude-sonnet-4.6"], "Savings never escalates to frontier");
  assert.deepEqual(pool("performance").cascadePairs, [], "Performance does not run Cascade");
  const routing = turn("balanced");
  assert.equal(plan(routing, { pattern: "cascade", modelId: "gpt-5.4-nano", escalationId: "gpt-6-astra" }).pattern, "cascade");
  assert.throws(() => plan(routing, { pattern: "cascade", modelId: "gpt-6-astra", escalationId: "gpt-5.4-nano" }), /strictly cheaper class/);
  assert.throws(() => plan(routing, { pattern: "cascade", modelId: "gpt-6-astra", escalationId: "claude-opus-4.6" }), /strictly cheaper class/, "same class never cascades");
});

test("Critique pairs a critic from a different known lab, narrowed by lab pairs, and never an unknown lab or the same binding", () => {
  const balanced = pool("balanced");
  assert.deepEqual(pairs(balanced.critiquePairs), ["generated-local-model>gpt-5.4-nano", "generated-local-model>claude-sonnet-4.6", "generated-local-model>gpt-6-astra",
    "generated-local-model>claude-opus-4.6", "gpt-5.4-nano>generated-local-model", "gpt-5.4-nano>claude-sonnet-4.6", "gpt-5.4-nano>claude-opus-4.6",
    "claude-sonnet-4.6>generated-local-model", "claude-sonnet-4.6>gpt-5.4-nano", "claude-sonnet-4.6>gpt-6-astra", "gpt-6-astra>generated-local-model",
    "gpt-6-astra>claude-sonnet-4.6", "gpt-6-astra>claude-opus-4.6", "claude-opus-4.6>generated-local-model", "claude-opus-4.6>gpt-5.4-nano", "claude-opus-4.6>gpt-6-astra"]);
  assert.deepEqual(balanced.critiquePairs[0], { modelId: "generated-local-model", criticId: "gpt-5.4-nano", reviewId: null, labs: ["local", "openai"] });
  const narrowed = pool("balanced", settings({ critique: { enabled: true, labPairs: [["openai", "anthropic"]] } }));
  assert.ok(narrowed.critiquePairs.length && narrowed.critiquePairs.every((pair) => new Set(pair.labs).size === 2 && pair.labs!.every((lab) => ["openai", "anthropic"].includes(lab))));
  assert.deepEqual(pool("balanced", settings({ critique: { enabled: false, labPairs: [] } })).critiquePairs, []);
  assert.deepEqual(pool("savings").critiquePairs, [], "Savings does not run Critique");
  const aliases = pool("balanced", settings(), {}, [nano, { ...nano, id: "generated-alias-of-nano", name: "Claude alias" }]);
  assert.deepEqual(aliases.critiquePairs, [], "two IDs for one provider binding are not independent");
  const routing = turn("balanced");
  assert.equal(plan(routing, { pattern: "critique", modelId: "gpt-5.4-nano", criticId: "claude-sonnet-4.6" }).pattern, "critique");
  assert.throws(() => plan(routing, { pattern: "critique", modelId: "gpt-5.4-nano", criticId: "gpt-6-astra" }), /different known AI lab/);
  assert.throws(() => plan(routing, { pattern: "critique", modelId: "gpt-5.4-nano", criticId: "generated-unpriced-model" }), /different known AI lab/);
  assert.throws(() => plan(turn("balanced", settings({ critique: { enabled: false, labPairs: [] } })), { pattern: "critique", modelId: "gpt-5.4-nano", criticId: "claude-sonnet-4.6" }), /switched off/);
});

test("Council needs one drafter and size - 1 reviewers from as many distinct known labs, within any chosen labs", () => {
  const council = pool("balanced").council!;
  assert.equal(council.size, 3);
  assert.deepEqual(council.members.map((member) => [member.modelId, member.labId]), [["generated-local-model", "local"], ["gpt-5.4-nano", "openai"],
    ["claude-sonnet-4.6", "anthropic"], ["gpt-6-astra", "openai"], ["claude-opus-4.6", "anthropic"]]);
  assert.equal(pool("balanced", settings({ council: { enabled: true, labs: [], size: 4 } })).council, null, "only three known labs are available");
  assert.equal(pool("balanced", settings({ council: { enabled: true, labs: ["openai", "anthropic"], size: 3 } })).council, null);
  assert.equal(pool("balanced", settings({ council: { enabled: false, labs: [], size: 3 } })).council, null);
  assert.equal(pool("savings").council, null, "Savings does not run Council");
  const routing = turn("balanced");
  const accepted = plan(routing, { pattern: "council", modelId: "generated-local-model", councilIds: ["gpt-5.4-nano", "claude-sonnet-4.6"] });
  assert.deepEqual(accepted.pattern === "council" ? accepted.councilIds : null, ["gpt-5.4-nano", "claude-sonnet-4.6"]);
  assert.deepEqual(Object.keys(accepted.efforts ?? {}), ["generated-local-model", "gpt-5.4-nano", "claude-sonnet-4.6"]);
  assert.throws(() => plan(routing, { pattern: "council", modelId: "generated-local-model", councilIds: ["gpt-5.4-nano", "gpt-6-astra"] }), /different known AI lab/);
  assert.throws(() => plan(routing, { pattern: "council", modelId: "generated-local-model", councilIds: ["gpt-5.4-nano", "generated-unpriced-model"] }), /different known AI lab/);
  assert.throws(() => plan(routing, { pattern: "council", modelId: "generated-local-model", councilIds: ["gpt-5.4-nano"] }), /invalid or below-threshold/);
  assert.throws(() => plan({ ...routing, mode: undefined }, { pattern: "council", modelId: "generated-local-model", councilIds: ["gpt-5.4-nano", "claude-sonnet-4.6"] }), /needs a selected Kupo mode/);
  assert.deepEqual(remainingKupoRoles(accepted, "draft", {}), [{ phase: "draft", modelId: "generated-local-model" }, { phase: "critic", modelId: "gpt-5.4-nano" },
    { phase: "critic", modelId: "claude-sonnet-4.6" }, { phase: "revision", modelId: "generated-local-model" }, { phase: "critic", modelId: "gpt-5.4-nano" }, { phase: "critic", modelId: "claude-sonnet-4.6" }]);
  assert.deepEqual(remainingKupoRoles(accepted, "critic", { member: 1, revisions: 1 }), [{ phase: "critic", modelId: "claude-sonnet-4.6" }]);
  assert.throws(() => remainingKupoRoles(accepted, "critic", { member: 2 }), /outside its captured plan/);
});

test("Performance runs every task role on a frontier model while any eligible model, even a pinned economy one, classifies", () => {
  const pinned = pool("performance", settings(undefined, { classifierModelId: "gpt-5.4-nano" }));
  assert.deepEqual(pinned.candidates.map((model) => model.id).sort(), ["claude-opus-4.6", "gpt-6-astra"]);
  assert.equal(pinned.classifier?.id, "gpt-5.4-nano");
  assert.ok(["claude-opus-4.6", "gpt-6-astra"].includes(pool("performance").classifier?.id ?? ""), "unpinned Performance still prefers a frontier classifier");
  assert.throws(() => plan(turn("performance"), { pattern: "single", modelId: "gpt-5.4-nano", complexity: "simple", taskKind: "summary" }), /foreign/);
});

test("preferences gate workflows: Savings runs Single and Cascade, Performance Single, Critique and Council, and Dynamic falls back to Balanced", () => {
  assert.deepEqual((["savings", "balanced", "performance"] as const).map((mode) => ["single", "cascade", "critique", "council"].filter((workflow) =>
    kupoWorkflowAllowed(mode, workflow as "single", undefined))), [["single", "cascade"], ["single", "cascade", "critique", "council"], ["single", "critique", "council"]]);
  assert.equal(kupoWorkflowAllowed("balanced", "council", { ...defaultKupoWorkflows(), council: { enabled: false, labs: [], size: 3 } }), false);
  const performance = turn("performance");
  assert.equal(plan(performance, { pattern: "critique", modelId: "gpt-6-astra", criticId: "claude-opus-4.6" }).pattern, "critique");
  assert.throws(() => plan(performance, { pattern: "critique", modelId: "claude-sonnet-4.6", criticId: "gpt-6-astra" }), /foreign/, "a standard model is not a Performance candidate");
  const dynamic = turn("dynamic"), mode = (value: Record<string, unknown>) => { const result = plan(dynamic, value); return result.mode; };
  assert.equal(mode({ pattern: "critique", modelId: "gpt-6-astra", criticId: "claude-opus-4.6", complexity: "complex" }), "performance");
  assert.equal(mode({ pattern: "cascade", modelId: "generated-local-model", escalationId: "claude-sonnet-4.6", complexity: "simple", taskKind: "summary" }), "savings");
  assert.equal(mode({ pattern: "critique", modelId: "generated-local-model", criticId: "gpt-5.4-nano", complexity: "simple" }), "balanced", "Savings never runs Critique");
  assert.equal(mode({ pattern: "cascade", modelId: "gpt-5.4-nano", escalationId: "gpt-6-astra", complexity: "complex" }), "balanced", "Performance never runs Cascade");
  assert.equal(mode({ pattern: "council", modelId: "gpt-6-astra", councilIds: ["claude-opus-4.6", "generated-local-model"], complexity: "complex" }), "balanced", "a non-frontier member keeps Balanced");
});

test("Balanced avoids frontier drafts and solvers for long requests while a non-frontier model is eligible", () => {
  const long = { solverInputBound: 40_000 }, routing = turn("balanced", settings(), long);
  assert.equal(routing.longTask, true); assert.equal(turn("balanced").longTask, false);
  assert.throws(() => plan(routing, { pattern: "single", modelId: "gpt-6-astra" }), /avoids frontier models/);
  assert.throws(() => plan(routing, { pattern: "critique", modelId: "claude-opus-4.6", criticId: "gpt-6-astra" }), /avoids frontier models/);
  assert.equal(plan(routing, { pattern: "single", modelId: "claude-sonnet-4.6" }).pattern, "single");
  assert.equal(plan(routing, { pattern: "cascade", modelId: "gpt-5.4-nano", escalationId: "gpt-6-astra" }).pattern, "cascade", "escalation stays available");
  assert.equal(plan(turn("balanced", settings(), long, [astra, opus]), { pattern: "single", modelId: "gpt-6-astra" }).pattern, "single", "only frontier models remain");
  const dynamic = turn("dynamic", settings(), long);
  assert.equal(plan(dynamic, { pattern: "single", modelId: "gpt-6-astra", complexity: "complex" }).mode, "performance");
  assert.throws(() => plan(dynamic, { pattern: "single", modelId: "gpt-6-astra", complexity: "moderate" }), /avoids frontier models/);
});

test("provider-declared prices class models, Performance admits High-only frontier models for Single and workflow settings are validated", () => {
  const routed: DecisionModelInfo = hosted("openrouter/generated-declared-model", "hosted.openrouter", { name: "Generated declared" });
  const declared = (output: number) => ({ declaredPrices: { [routed.id]: { inputUsdPerMillion: 1, outputUsdPerMillion: output, basis: "provider-declared" as const } } });
  assert.deepEqual(pool("balanced", settings(), declared(30), [routed]).capabilities[0]?.modelClass, { category: "frontier", basis: "provider-declared",
    inputUsdPerMillion: 1, outputUsdPerMillion: 30, sourceUrl: null });
  assert.equal(pool("savings", settings(), declared(2), [routed]).capabilities[0]?.modelClass?.category, "economy");
  const budgeted = { ...opus, maxTokens: 32000, kupoThinkingLevels: ["low", "medium", "high"] as DecisionModelInfo["kupoThinkingLevels"], kupoThinkingMinimumOutput: { low: 3072, medium: 9216, high: 17408 } };
  const performance = pool("performance", settings(), {}, [budgeted, astra]);
  assert.deepEqual(performance.capabilities.map((capability) => [capability.modelId, capability.efforts]), [["claude-opus-4.6", ["high"]], ["gpt-6-astra", ["high", "xhigh"]]]);
  assert.deepEqual(performance.critiquePairs, [], "High's thinking budget cannot fit the bounded draft and review roles");
  const dynamic = turn("dynamic", settings(), {}, [budgeted, astra]);
  const single = plan(dynamic, { pattern: "single", modelId: "claude-opus-4.6", complexity: "complex" });
  assert.deepEqual([single.mode, single.efforts?.["claude-opus-4.6"]], ["performance", "high"]);
  assert.equal(plan(dynamic, { pattern: "critique", modelId: "claude-opus-4.6", criticId: "gpt-6-astra", complexity: "complex" }).mode, "balanced",
    "Dynamic keeps Balanced when a role cannot reach Performance's effort within its output bound");
  assert.throws(() => validateKupoWorkflows(settings({ critique: { enabled: true, labPairs: [["openai", "openai"]] } })), /two different known AI labs/);
  assert.throws(() => validateKupoWorkflows(settings({ critique: { enabled: true, labPairs: [["openai", "anthropic"], ["anthropic", "openai"]] } })), /duplicate/);
  assert.throws(() => validateKupoWorkflows(settings({ critique: { enabled: true, labPairs: [["openai", "unknown"]] } })), /known AI labs/);
  assert.throws(() => validateKupoWorkflows(settings({ council: { enabled: true, labs: ["generated-lab"], size: 3 } })), /known AI labs/);
  assert.deepEqual(validateKupoWorkflows(defaultKupoSettings()), defaultKupoWorkflows());
});
