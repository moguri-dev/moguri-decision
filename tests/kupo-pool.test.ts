import test from "node:test";
import assert from "node:assert/strict";
import { automaticPool, defaultKupoSettings, defaultSingleKupoSettings, endpointBoundary, kupoAvailability, kupoModelOptions, kupoPool, KUPO_MODEL_ID, modelContextWindows, validateModelOptions,
  type DecisionModelInfo } from "../src/index.ts";

test("Kupo stays in the shared catalogue without configured models or usable budget", () => {
  for (const hardBudget of [false, true]) {
    const result = kupoAvailability(defaultKupoSettings(), [], hardBudget);
    assert.equal(result.model?.id, KUPO_MODEL_ID);
    assert.equal(result.model?.name, "Kupo");
    assert.equal(result.model?.synthetic, true);
    assert.deepEqual(result.model?.environments, []);
    assert.ok(result.diagnostics.length > 0);
  }
});

test("configured pools from three through twenty models retain every exact capability profile", () => {
  for (let count = 3; count <= 20; count++) {
    const models: DecisionModelInfo[] = Array.from({ length: count }, (_, index) => ({ id: `generated-${index}`, name: `Generated capability ${index}`,
      providerId: `generated-provider-${index}`, apiModelId: `generated-api-${index}`, source: "local", endpointBoundary: "loopback",
      contextWindow: index % 2 ? 32768 : 262144, maxTokens: 128, imageInput: index % 3 === 0,
      ...(index % 2 ? {} : { toolInput: true, thinkingLevels: ["high"] }), environments: ["Local"] }));
    const pool = automaticPool(defaultKupoSettings(), [...models, { ...models[0]!, id: KUPO_MODEL_ID, synthetic: true }], "Local");
    assert.equal(pool.candidates.length, count);
    assert.deepEqual(pool.capabilities.map((profile) => profile.modelId), models.map((model) => model.id));
    assert.deepEqual(pool.capabilities[0]?.categories, ["general", "reasoning", "tools", "vision", "long-context"]);
    assert.equal(pool.capabilities[1]?.toolInput, null);
    assert.equal(pool.critiquePairs.length, 0);
    assert.equal(automaticPool({ ...defaultKupoSettings(), approvedModelIds: models.slice(-2).map((model) => model.id) }, models, "Local").candidates.length, 2);
  }
});


test("Kupo sizes its classifier to the complete routing input and advertises its largest qualified window", () => {
  const generated = (id: string, contextWindow: number): DecisionModelInfo => ({ id, name: id, providerId: `${id}-provider`, apiModelId: `${id}-api`, source: "local",
    endpointBoundary: "loopback", contextWindow, maxTokens: 128, imageInput: false, environments: ["Local"] });
  const small = generated("aaa-generated-small-window", 16384), large = generated("generated-large-window", 262144), other = generated("generated-other-window", 131072);
  const models = [small, large, other];
  assert.equal(automaticPool(defaultKupoSettings(), models, "Local").classifier?.id, small.id);
  assert.equal(automaticPool(defaultKupoSettings(), models, "Local", 0, { routerInputBound: 20_000 }).classifier?.id, large.id);
  assert.throws(() => automaticPool({ ...defaultKupoSettings(), classifierModelId: small.id }, models, "Local", 0, { routerInputBound: 20_000 }), /classifier/);
  assert.throws(() => automaticPool(defaultKupoSettings(), models, "Local", 0, { routerInputBound: 300_000 }), /No eligible Kupo classifier fits/);
  assert.equal(kupoAvailability(defaultKupoSettings(), models, false).model?.contextWindow, 262144);
});


const model: DecisionModelInfo = {
  id: "generated-options-model", name: "Generated options model", providerId: "generated",
  apiModelId: "generated-options-api", source: "local", endpointBoundary: "loopback",
  environments: ["Local", "Remote", "Sandbox"], contextWindow: 32768, maxTokens: 512,
  thinkingLevels: ["low", "medium", "high"], kupoThinkingLevels: ["low", "medium", "high"],
  imageInput: true, toolInput: true,
};

test("Kupo carries an exact supported window and effort without changing the actual model binding", () => {
  const original = structuredClone(model);
  assert.deepEqual(kupoModelOptions(model, {
    mode: "balanced", modelOptions: { contextWindow: 24577, thinkingEffort: "high" },
  }), { contextWindow: 24577, thinkingEffort: "high" });
  assert.deepEqual(model, original);
});

test("Kupo excludes incompatible options before classifier admission instead of clamping a pool member", () => {
  const smaller = { ...model, id: "generated-small-options", contextWindow: 16384 };
  const pool = automaticPool(defaultKupoSettings(), [model, smaller], "Local", 0, {
    mode: "balanced", modelOptions: { contextWindow: 24577, thinkingEffort: "high" },
  });
  assert.deepEqual(pool.candidates.map((entry) => entry.id), [model.id]);
  assert.equal(pool.classifier, null);
  assert.equal(pool.capabilities[0]?.contextWindow, 24577);
});

test("Kupo options preserve provider-declared windows and incompatible mode effort as explicit errors", () => {
  assert.throws(() => kupoModelOptions({ ...model, supportedContextWindows: [32768, 16384] }, {
    mode: "balanced", modelOptions: { contextWindow: 24577 },
  }), /window|context/i);
  assert.throws(() => kupoModelOptions(model, {
    mode: "savings", modelOptions: { thinkingEffort: "max" },
  }), /effort|thinking/i);
  assert.throws(() => kupoModelOptions({ ...model, thinkingLevels: ["high"], kupoThinkingLevels: ["high"] }, {
    mode: "balanced", modelOptions: { thinkingEffort: "low" },
  }), /effort|thinking/i);
  assert.throws(() => kupoModelOptions({ ...model, maxTokens: 8192, kupoThinkingMinimumOutput: { high: 4096 } }, {
    modelOptions: { thinkingEffort: "high" },
  }, 512), /effort|thinking|output/i);
});

test("complete future reviews must fit the explicitly selected pool window in every Env", () => {
  for (const env of ["Local", "Remote", "Sandbox"] as const) {
    assert.throws(() => automaticPool(defaultKupoSettings(), [model], env, 15000, {
      mode: "balanced", modelOptions: { contextWindow: 16384 },
    }), /No configured model/);
  }
});

test("configured provider labels never substitute for an actual loopback boundary or consent for network/unknown model destinations", () => {
  assert.equal(endpointBoundary("http://127.0.0.1:4321/v1"), "loopback");
  assert.equal(endpointBoundary("https://localhost/v1"), "loopback");
  assert.equal(endpointBoundary("http://[::1]:4321/v1"), "loopback");
  assert.equal(endpointBoundary("https://generated-model.invalid/v1"), "network");
  const network = { id: "generated-network", name: "Generated nominally local provider", contextWindow: 8192, maxTokens: 128, imageInput: false, source: "local" as const, endpointBoundary: "network" as const };
  const policy = { ...defaultSingleKupoSettings(), enabled: true, classifierModelId: network.id, approvedModelIds: [network.id] };
  assert.throws(() => kupoPool(policy, [network], "Local"), /classifier|hosted-data/i);
  assert.throws(() => kupoPool(policy, [{ ...network, endpointBoundary: undefined }], "Local"), /classifier|hosted-data/i);
  assert.equal(kupoPool({ ...policy, allowHosted: true }, [network], "Local").classifier.id, network.id);
  const classifier = { ...network, id: "generated-loopback", endpointBoundary: "loopback" as const };
  assert.throws(() => kupoPool({ ...policy, classifierModelId: classifier.id }, [classifier, network], "Local"), /approved solver|privacy/i);
});

test("working windows use the exact maximum and floored half, or only actual provider declarations", () => {
  assert.deepEqual(modelContextWindows({ contextWindow: 32769 }), { source: "maximum-and-half", values: [32769, 16384] });
  assert.deepEqual(modelContextWindows({ contextWindow: 16383 }), { source: "maximum-and-half", values: [16383] });
  assert.deepEqual(modelContextWindows({ contextWindow: 8192 }), { source: "maximum-and-half", values: [8192] });
  assert.deepEqual(modelContextWindows({ contextWindow: 8191 }), { source: "maximum-and-half", values: [] });
  const declared = { contextWindow: 131072, supportedContextWindows: [32768, 65536, 32768, 4096] };
  assert.deepEqual(modelContextWindows(declared), { source: "provider", values: [65536, 32768] });
  assert.throws(() => modelContextWindows({ contextWindow: 32768, supportedContextWindows: [65536] }), /declared|window/i);
  assert.throws(() => modelContextWindows({ contextWindow: Number.NaN }), /window/i);
  assert.doesNotThrow(() => validateModelOptions({ contextWindow: 32768 }, { contextWindow: 24576 }));
  assert.doesNotThrow(() => validateModelOptions({ contextWindow: 32768 }, { contextWindow: 8192 }));
  for (const contextWindow of [8191, 32769, Number.NaN, Number.POSITIVE_INFINITY, 24576.5]) {
    assert.throws(() => validateModelOptions({ contextWindow: 32768 }, { contextWindow }), /supported|offered|window|context/i);
  }
  assert.throws(() => validateModelOptions(declared, { contextWindow: 131072 }), /supported|offered/i);
  validateModelOptions(declared, { contextWindow: 32768 });
});

test("pool eligibility and its synthetic capacity use the actual declared default window with request headroom", () => {
  const model = { id: "generated-window-model", name: "Generated declared windows", contextWindow: 131072, supportedContextWindows: [8192],
    imageInput: false, maxTokens: 128, source: "local" as const, endpointBoundary: "loopback" as const };
  const policy = { ...defaultKupoSettings(), enabled: true, classifierModelId: model.id, approvedModelIds: [model.id] };
  assert.throws(() => kupoPool(policy, [model], "Local", 4000), /fits|context/);
  assert.equal(kupoPool(policy, [model], "Local", 3000).candidates.length, 1);
  assert.equal(kupoAvailability(policy, [model], false).model?.contextWindow, 8192);
});
