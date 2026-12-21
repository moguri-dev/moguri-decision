import test from "node:test";
import assert from "node:assert/strict";
import { automaticPool, customDecisionModel, decideRoute, DecisionError, defaultKupoSettings, defaultSingleKupoSettings, fallbackRoute, isFallbackPlan, kupoWorkflowAvailability,
  localDecisionModelWarning, openAICompatibleModel, parseRouterOutput, routerInput, type DecideRouteOptions, type DecisionCallRecord, type DecisionModel, type DecisionModelInfo,
  type KupoMode, type PlannedDecisionCall, type RoutingSnapshot } from "../src/index.ts";
import { chatReply, mockServer } from "./fixtures/mock-server.ts";
import { astra, local, models, opus, sonnet } from "./fixtures/models.ts";
import { generatedPriceCatalogs } from "./fixtures/prices.ts";

const route = { pattern: "single", modelId: "claude-sonnet-4.6", complexity: "moderate", taskKind: "substantive", confidence: 0.9, reason: "Generated route." };
const options = (decisionModel: DecisionModel, extra: Partial<DecideRouteOptions<DecisionModelInfo>> = {}): DecideRouteOptions<DecisionModelInfo> => ({
  settings: defaultKupoSettings(), models, decisionModel, task: "Generated task text.", mode: "balanced",
  constraints: { profileId: "default", priceCatalogs: generatedPriceCatalogs() }, ...extra });
const localModel = (url: string) => openAICompatibleModel({ baseUrl: `${url}/v1`, model: "generated-local-classifier", provider: "generated-runtime" });
/** A hosted stand-in with no network: a custom function on the default network boundary that reports usage. */
const hostedModel = (reply: () => string | Promise<string>, spy: { calls: number } = { calls: 0 }) => customDecisionModel({ id: "generated-hosted-classifier", provider: "generated",
  complete: async () => { spy.calls++; return { text: await reply(), model: "generated-hosted-resolved", usage: { inputTokens: 200, outputTokens: 30 }, finish: "stop" }; } });

test("a local decision model routes a request, with the plan validated and its cost, provenance and latency returned", async () => {
  const server = await mockServer(() => chatReply(JSON.stringify(route)));
  try {
    const result = await decideRoute(options(localModel(server.url)));
    assert.equal(result.status, "decided");
    assert.equal(result.error, null);
    assert.deepEqual([result.plan?.pattern, result.plan?.modelId, result.plan && "basis" in result.plan ? result.plan.basis : null], ["single", "claude-sonnet-4.6", "classifier"]);
    assert.deepEqual(result.models, [sonnet], "the plan's models come back as the host's own records");
    assert.equal(result.snapshot?.candidateModelIds.length, 6);
    const call = result.calls[0]!;
    assert.deepEqual({ ...call, startedAt: null, latencyMs: null, inputDigest: null, outputDigest: null, inputBytes: null }, { purpose: "route", provider: "generated-runtime", api: "chat-completions",
      modelId: "generated-local-classifier", location: "local", boundary: "loopback", endpoint: `${server.url}/v1/chat/completions`, maxOutputTokens: 512, timeoutMs: 15000,
      resolvedModel: "generated-resolved-model", inputTokens: 120, outputTokens: 24, usage: "reported", outcome: "ok", errorCode: null,
      startedAt: null, latencyMs: null, inputDigest: null, outputDigest: null, inputBytes: null });
    assert.match(call.inputDigest, /^[a-f0-9]{64}$/); assert.match(call.outputDigest ?? "", /^[a-f0-9]{64}$/);
    assert.ok(Number.isFinite(Date.parse(call.startedAt)) && call.latencyMs >= 0 && result.latencyMs === call.latencyMs);
    const sent = server.requests[0]!.body as { max_completion_tokens: number; messages: Array<{ role: string; content: string }> };
    assert.equal(sent.max_completion_tokens, 512);
    assert.match(sent.messages[0]!.content, /^Choose the most appropriate eligible Kupo workflow/);
    assert.ok(sent.messages[1]!.content.startsWith("Generated task text.\n\n{\"candidates\":["), "the routing context follows the task as data");
  } finally { await server.close(); }
});

test("a local decision model always carries a typed slower-decisions warning with the measured latency", async () => {
  const server = await mockServer(() => ({ ...chatReply(JSON.stringify(route)), delayMs: 60 }));
  try {
    const model = localModel(server.url);
    assert.deepEqual(localDecisionModelWarning(model), { code: "local-decision-model-slow", modelId: "generated-local-classifier", latencyMs: null,
      message: "Decisions run on the local model \"generated-local-classifier\". Local decision models are usually slower than small hosted ones, so each routed turn may wait longer before it starts." });
    const result = await decideRoute(options(model, { slowAfterMs: 50 }));
    assert.deepEqual(result.warnings.map((warning) => warning.code), ["local-decision-model-slow", "slow-decision"]);
    const warning = result.warnings[0]!;
    assert.ok(warning.latencyMs !== null && warning.latencyMs >= 50 && warning.latencyMs === result.latencyMs);
    assert.match(warning.message, /This decision took \d+\.\d s\.$/);
    const hosted = await decideRoute(options(hostedModel(() => JSON.stringify(route))));
    assert.deepEqual([hosted.status, hosted.warnings], ["decided", []], "a fast hosted model carries no warning");
    assert.equal(localDecisionModelWarning({ id: "generated-hosted-classifier", location: "hosted" }), null);
  } finally { await server.close(); }
});

test("one eligible model runs directly: no decision call, no cost and no warning", async () => {
  const spy = { calls: 0 };
  const result = await decideRoute(options(hostedModel(() => JSON.stringify(route), spy), { models: [sonnet] }));
  assert.deepEqual([result.status, result.plan, result.calls, result.latencyMs, spy.calls], ["decided",
    { pattern: "single", modelId: "claude-sonnet-4.6", basis: "only-model", complexity: null, confidence: null, reason: "The only eligible configured model runs directly, without a classifier call." }, [], 0, 0]);
});

test("a hosted decision model never receives the task unless the policy allows hosted data", async () => {
  const spy = { calls: 0 }, loopback = [local, { ...local, id: "generated-second-local", apiModelId: "generated-second-api" }];
  const result = await decideRoute(options(hostedModel(() => JSON.stringify(route), spy), { settings: { ...defaultKupoSettings(), allowHosted: false }, models: loopback, onFailure: "fallback" }));
  assert.deepEqual([result.status, result.error?.code, result.plan, result.calls.length, spy.calls], ["refused", "routing_privacy", null, 0, 0], "a privacy refusal is never papered over by a fallback");
});

test("untrusted decision output is refused without repair: not JSON, extra fields, foreign or ineligible choices", async () => {
  const invalid: Array<[string, string, RegExp]> = [
    ["Generated prose, not a plan.", "routing_plan", /not exact JSON/],
    [`\`\`\`json\n${JSON.stringify(route)}\n\`\`\``, "routing_plan", /not exact JSON/],
    [JSON.stringify({ ...route, approved: true }), "routing_plan", /invalid or below-threshold/],
    [JSON.stringify({ ...route, modelId: "generated-foreign-model" }), "routing_model", /foreign/],
    [JSON.stringify({ ...route, pattern: "cascade", escalationId: "gpt-5.4-nano", modelId: "gpt-6-astra" }), "routing_evaluation", /strictly cheaper class/],
    [JSON.stringify({ ...route, efforts: { "claude-sonnet-4.6": "max" } }), "routing_effort", /effort/],
    [JSON.stringify({ ...route, reason: "G".repeat(17 * 1024) }), "routing_plan", /bounded size/],
  ];
  for (const [text, code, message] of invalid) {
    const result = await decideRoute(options(hostedModel(() => text)));
    assert.deepEqual([result.status, result.plan, result.error?.code], ["refused", null, code], text.slice(0, 40));
    assert.match(result.error?.message ?? "", message);
    assert.deepEqual([result.calls[0]?.outcome, result.calls[0]?.usage, result.calls[0]?.inputTokens], ["invalid", "reported", 200], "an invalid plan still cost its tokens");
  }
});

test("a cut-off reply, unreported hosted usage or an exceeded output bound authorizes nothing", async () => {
  const finish = (value: "length" | "refusal" | "other") => customDecisionModel({ id: "generated-hosted-classifier", provider: "generated",
    complete: async () => ({ text: JSON.stringify(route), model: null, usage: { inputTokens: 1, outputTokens: 1 }, finish: value }) });
  for (const value of ["length", "refusal", "other"] as const) assert.equal((await decideRoute(options(finish(value)))).error?.code, "routing_result", value);
  const silent = customDecisionModel({ id: "generated-hosted-classifier", provider: "generated", complete: async () => JSON.stringify(route) });
  assert.equal((await decideRoute(options(silent))).error?.code, "routing_usage", "unknown hosted cost is never treated as free");
  assert.equal((await decideRoute(options(silent, { requireUsage: false }))).status, "decided");
  const loopback = customDecisionModel({ id: "generated-loopback-classifier", provider: "generated", location: "local", boundary: "loopback", complete: async () => JSON.stringify(route) });
  assert.equal((await decideRoute(options(loopback))).status, "decided", "a loopback model has no API fee to report");
  const verbose = customDecisionModel({ id: "generated-hosted-classifier", provider: "generated",
    complete: async () => ({ text: JSON.stringify(route), model: null, usage: { inputTokens: 1, outputTokens: 513 }, finish: "stop" }) });
  assert.equal((await decideRoute(options(verbose))).error?.code, "routing_output_limit");
});

test("a slow decision model is cut off at the timeout: refused by default, or a visible deterministic fallback when opted in", async () => {
  const server = await mockServer(() => ({ ...chatReply(JSON.stringify(route)), delayMs: 5000 }));
  try {
    const started = performance.now();
    const refused = await decideRoute(options(localModel(server.url), { timeoutMs: 80 }));
    assert.ok(performance.now() - started < 2000, "the turn is released at the timeout, not when the server answers");
    assert.deepEqual([refused.status, refused.plan, refused.error?.code], ["refused", null, "routing_timeout"]);
    assert.deepEqual([refused.calls[0]?.outcome, refused.calls[0]?.usage, refused.calls[0]?.errorCode], ["timeout", "unreported", "routing_timeout"]);
    assert.equal(refused.warnings[0]?.code, "local-decision-model-slow");
    const fallback = await decideRoute(options(localModel(server.url), { timeoutMs: 80, onFailure: "fallback" }));
    assert.equal(fallback.status, "fallback");
    assert.ok(fallback.plan && isFallbackPlan(fallback.plan));
    assert.deepEqual({ ...fallback.plan, reason: null }, { pattern: "single", modelId: "generated-local-model", basis: "fallback", complexity: null, confidence: null, reason: null,
      cause: fallback.error, efforts: { "generated-local-model": "provider" } });
    assert.match(fallback.plan.reason, /could not decide \(routing_timeout\)/);
    assert.deepEqual(fallback.models, [local]);
    assert.equal(fallback.calls.length, 1, "the fallback calls no other model");
  } finally { await server.close(); }
});

test("an unreachable or failing decision model is refused or falls back, and a function that ignores cancellation still releases the turn", async () => {
  const server = await mockServer(() => ({ status: 503, json: { error: { message: "Generated overload." } } }));
  try {
    const failed = await decideRoute(options(localModel(server.url)));
    assert.deepEqual([failed.status, failed.error?.code, failed.calls[0]?.outcome], ["refused", "decision_http", "failed"]);
    assert.equal((await decideRoute(options(localModel(server.url), { onFailure: "fallback" }))).status, "fallback");
  } finally { await server.close(); }
  const throwing = customDecisionModel({ id: "generated-hosted-classifier", provider: "generated", complete: async () => { throw new Error("Generated SDK failure."); } });
  const thrown = await decideRoute(options(throwing));
  assert.deepEqual([thrown.status, thrown.error?.code], ["refused", "decision_failed"]);
  assert.match(thrown.error?.message ?? "", /Generated SDK failure\./);
  for (const reply of [null, { text: 7 }, { text: JSON.stringify(route), model: null, usage: { inputTokens: -1, outputTokens: 1 }, finish: "stop" }, { text: JSON.stringify(route), model: null, usage: null, finish: "stop" },
    { text: JSON.stringify(route), model: null, usage: { inputTokens: 1, outputTokens: 1 }, finish: "done" }]) {
    const malformed: DecisionModel = { id: "generated-handwritten", provider: "generated", api: "custom", location: "local", boundary: "loopback", endpoint: null, complete: async () => reply as never };
    const result = await decideRoute(options(malformed));
    assert.deepEqual([result.status, result.plan, result.error?.code, result.calls[0]?.outcome], ["refused", null, "decision_format", "failed"], JSON.stringify(reply));
  }
  const deaf = customDecisionModel({ id: "generated-hosted-classifier", provider: "generated", complete: () => new Promise<string>(() => undefined) });
  const stuck = await decideRoute(options(deaf, { timeoutMs: 50 }));
  assert.deepEqual([stuck.status, stuck.error?.code], ["refused", "routing_timeout"]);
});

test("user cancellation stops the decision at once and never falls back", async () => {
  const server = await mockServer(() => ({ ...chatReply(JSON.stringify(route)), delayMs: 5000 }));
  try {
    const controller = new AbortController(), started = performance.now();
    setTimeout(() => controller.abort(), 40);
    const result = await decideRoute(options(localModel(server.url), { signal: controller.signal, onFailure: "fallback" }));
    assert.ok(performance.now() - started < 2000);
    assert.deepEqual([result.status, result.plan, result.error?.code, result.calls[0]?.outcome, result.calls[0]?.usage], ["cancelled", null, "routing_cancelled", "cancelled", "unreported"]);
    const before = await decideRoute(options(localModel(server.url), { signal: AbortSignal.abort() }));
    assert.deepEqual([before.status, before.calls.length, server.requests.length], ["cancelled", 0, 1], "an already cancelled turn sends nothing");
  } finally { await server.close(); }
});

test("the deterministic fallback obeys the same policy as a classifier plan and never substitutes a configured model", () => {
  const snapshot = (mode: KupoMode, pool: DecisionModelInfo[], extra: object = {}): RoutingSnapshot => {
    const policy = defaultKupoSettings(), result = automaticPool(policy, pool, "Local", 0, { mode, profileId: "default", priceCatalogs: generatedPriceCatalogs(), externalClassifier: true, ...extra });
    return { mode, policy, candidateModelIds: result.candidates.map((model) => model.id), modelSnapshots: result.candidates, capabilities: result.capabilities,
      cascadePairs: result.cascadePairs, critiquePairs: result.critiquePairs, council: result.council, longTask: result.longTask };
  };
  const cause = { code: "routing_timeout", message: "Generated cause." };
  assert.equal(fallbackRoute(snapshot("balanced", models), cause).modelId, "generated-local-model", "a loopback model comes first");
  assert.equal(fallbackRoute(snapshot("balanced", [astra, opus, sonnet]), cause).modelId, "claude-sonnet-4.6", "then the cheapest class");
  assert.equal(fallbackRoute(snapshot("balanced", [astra, opus]), cause).modelId, "claude-opus-4.6", "then the lower known price");
  const performance = fallbackRoute(snapshot("performance", models), cause);
  assert.deepEqual([performance.modelId, performance.efforts], ["claude-opus-4.6", { "claude-opus-4.6": "xhigh" }], "Performance falls back only to a frontier model at its mode effort");
  assert.equal(fallbackRoute(snapshot("dynamic", models), cause).mode, "balanced", "Dynamic resolves to Balanced without a classifier");
  const long = snapshot("balanced", [astra, opus, sonnet], { solverInputBound: 40_000 });
  assert.throws(() => fallbackRoute(long, cause, "gpt-6-astra"), { code: "routing_fallback" }, "a long Balanced task refuses a frontier fallback rather than replacing it");
  assert.equal(fallbackRoute(long, cause, "claude-sonnet-4.6").modelId, "claude-sonnet-4.6");
  assert.throws(() => fallbackRoute(snapshot("savings", models), cause, "gpt-6-astra"), { code: "routing_fallback" });
  const single = { ...defaultSingleKupoSettings(), enabled: true, approvedModelIds: ["generated-b", "generated-a"] };
  assert.deepEqual(fallbackRoute({ policy: single, candidateModelIds: ["generated-b", "generated-a"] }, cause), { pattern: "single", modelId: "generated-a", basis: "fallback",
    complexity: null, confidence: null, reason: "The decision model could not decide (routing_timeout), so the policy's deterministic fallback runs this eligible model directly.", cause });
});

test("a configured fallback model outside the eligible pool refuses the turn instead of picking another", async () => {
  const result = await decideRoute(options(hostedModel(() => "Generated prose."), { mode: "savings", onFailure: "fallback", fallbackModelId: "gpt-6-astra" }));
  assert.deepEqual([result.status, result.plan, result.error?.code], ["refused", null, "routing_fallback"]);
});

test("host hooks admit before any request and record every dispatched call; a failed record authorizes nothing", async () => {
  const spy = { calls: 0 }, admitted: PlannedDecisionCall[] = [], recorded: DecisionCallRecord[] = [];
  const denied = await decideRoute(options(hostedModel(() => JSON.stringify(route), spy), { onFailure: "fallback",
    hooks: { admit: (call) => { admitted.push(call); throw new DecisionError("budget_exhausted", "Generated budget refusal.", 402); } } }));
  assert.deepEqual([denied.status, denied.error, denied.plan, spy.calls, denied.calls.length], ["refused", { code: "budget_exhausted", message: "Generated budget refusal." }, null, 0, 0]);
  assert.deepEqual([admitted[0]?.purpose, admitted[0]?.modelId, admitted[0]?.maxOutputTokens, admitted[0]?.boundary], ["route", "generated-hosted-classifier", 512, "network"]);
  const ok = await decideRoute(options(hostedModel(() => JSON.stringify(route)), { hooks: { record: (call) => { recorded.push(call); } } }));
  assert.deepEqual([ok.status, recorded.length, recorded[0]?.outcome, recorded[0]], ["decided", 1, "ok", ok.calls[0]]);
  await decideRoute(options(hostedModel(() => "Generated prose."), { hooks: { record: (call) => { recorded.push(call); } } }));
  assert.equal(recorded[1]?.outcome, "invalid", "failed calls are recorded too");
  const unrecorded = await decideRoute(options(hostedModel(() => JSON.stringify(route)), { onFailure: "fallback", hooks: { record: () => { throw new Error("Generated ledger outage."); } } }));
  assert.deepEqual([unrecorded.status, unrecorded.plan, unrecorded.error?.code, unrecorded.calls.length], ["refused", null, "decision_record", 1]);
});

test("policy failures are returned as refusals and invalid arguments are rejected before any call", async () => {
  const spy = { calls: 0 }, model = hostedModel(() => JSON.stringify(route), spy);
  const disabled = await decideRoute(options(model, { settings: { ...defaultKupoSettings(), enabled: false } }));
  assert.deepEqual([disabled.status, disabled.error?.code, disabled.snapshot], ["refused", "routing_disabled", null]);
  assert.equal((await decideRoute(options(model, { models: [] }))).error?.code, "routing_pool");
  assert.equal((await decideRoute(options(model, { settings: { ...defaultKupoSettings(), minimumConfidence: 2 } }))).error?.code, "routing_policy");
  assert.equal((await decideRoute(options(model, { task: "G".repeat(64), maxInputBytes: 32 }))).error?.code, "routing_context");
  await assert.rejects(() => decideRoute(options(model, { timeoutMs: 0 })), { code: "decision_input" });
  await assert.rejects(() => decideRoute(options(model, { maxOutputTokens: 0 })), { code: "decision_input" });
  assert.equal(spy.calls, 0);
});

test("legacy Single settings route among approved models with a 128-token bound and the Single prompt", async () => {
  const approved = [local, { ...local, id: "generated-second-local", apiModelId: "generated-second-api" }];
  const settings = { ...defaultSingleKupoSettings(), enabled: true, approvedModelIds: approved.map((model) => model.id) };
  const plan = { pattern: "single", modelId: "generated-second-local", confidence: 0.95, reason: "Generated route." };
  const server = await mockServer(() => chatReply(JSON.stringify(plan)));
  try {
    const result = await decideRoute({ settings, models: approved, decisionModel: localModel(server.url), task: [{ role: "user", content: "Generated task." }, { role: "assistant", content: "Generated reply." }] });
    assert.deepEqual([result.status, result.plan, result.calls[0]?.maxOutputTokens], ["decided", plan, 128]);
    const sent = server.requests[0]!.body as { messages: Array<{ role: string; content: string }> };
    assert.deepEqual(sent.messages.map((message) => message.role), ["system", "user", "assistant", "user"]);
    assert.match(sent.messages[0]!.content, /^You classify a Moguri task for an explicitly approved Single workflow\./);
    assert.deepEqual(Object.keys(JSON.parse(sent.messages[3]!.content) as object), ["candidates"]);
    const low = await decideRoute({ settings, models: approved, decisionModel: customDecisionModel({ id: "generated", provider: "generated", boundary: "loopback", complete: async () => JSON.stringify({ ...plan, confidence: 0.5 }) }) , task: "Generated task." });
    assert.deepEqual([low.status, low.error?.code], ["refused", "routing_confidence"], "advice below the policy's confidence is refused");
  } finally { await server.close(); }
});

test("an external decision model needs no pool classifier, and the routing context lists exactly what the policy allows", () => {
  const constraints = { mode: "dynamic" as const, profileId: "default", priceCatalogs: generatedPriceCatalogs(), routerInputBound: 300_000 };
  assert.throws(() => automaticPool(defaultKupoSettings(), models, "Local", 0, constraints), { code: "routing_classifier" });
  const pool = automaticPool(defaultKupoSettings(), models, "Local", 0, { ...constraints, externalClassifier: true });
  assert.deepEqual([pool.classifier, pool.candidates.length], [null, 6]);
  const context = JSON.parse(routerInput(pool.candidates, { policy: defaultKupoSettings(), pool, mode: "dynamic" })) as Record<string, unknown>;
  assert.deepEqual(Object.keys(context), ["candidates", "mode", "capabilities", "eligibleCritiquePairs", "eligibleCascadePairs", "eligibleCouncil", "longTask", "workflows", "workflowsByMode"]);
  assert.deepEqual((context.candidates as unknown[])[0], { id: "generated-local-model", name: "Generated local", source: "local", endpointBoundary: "loopback", contextWindow: 65536, maxTokens: 4096 });
  assert.deepEqual(context.workflowsByMode, { balanced: ["single", "cascade", "critique", "council"], savings: ["single", "cascade"], performance: ["single", "critique", "council"] });
  assert.deepEqual(kupoWorkflowAvailability(defaultKupoSettings(), pool, "savings").map((entry) => [entry.id, entry.available, entry.reason]), [
    ["single", true, "The classifier picks one qualified model."], ["cascade", true, "8 draft and escalation pairs."],
    ["critique", false, "Savings does not use Critique."], ["council", false, "Savings does not use Council."]]);
  const snapshot: RoutingSnapshot = { policy: { ...defaultSingleKupoSettings(), enabled: true }, candidateModelIds: ["generated-a"] };
  assert.throws(() => parseRouterOutput("{", snapshot), { code: "routing_plan" });
});
