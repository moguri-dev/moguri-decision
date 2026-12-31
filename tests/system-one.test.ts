import test from "node:test";
import assert from "node:assert/strict";
import { decideQuestions, decisionModelCapability, defaultDecisionProviderSettings, JEV_INPUT_TOKENS, layaProvider, layaRequest, layaRevisions, SYSTEM_ONE_OUTPUT_HOLD, systemOneAdmission, systemOneProvider,
  type DecisionQuestions } from "../src/index.ts";
import { mockServer } from "./fixtures/mock-server.ts";

const REVISION = "a".repeat(40);
const questions: DecisionQuestions = { action: { type: "choice", instructions: "Generated review.", criteria: { allow: "Proceed only under the exact existing generated delegation, never beyond it.", deny: "Decline." } } };
const rate = { inputUsdPerMillion: 0.042, outputUsdPerMillion: 0 };
const jev = { provider: "jev" as const, model: "jev-1.16.0", allowHosted: true, rate };
const laya = { provider: "laya" as const, baseUrl: "http://127.0.0.1:8000", checkpoint: "multilingual" as const, revision: REVISION, windowTokens: 1024, allowHosted: false };
const answer = { type: "choice", choice: "allow", confidence: 0.95, probabilities: { allow: 0.97, deny: 0.03 } };

test("Jev holds its whole documented input cap plus a labelled output estimate, and needs a pinned version, consent and a zero output rate", () => {
  assert.deepEqual(systemOneAdmission(jev, "{}", questions), { provider: "jev", modelId: "jev-1.16.0", inputTokens: JEV_INPUT_TOKENS, outputTokens: SYSTEM_ONE_OUTPUT_HOLD, outputEstimated: true });
  const code = (change: object, expected: string) => assert.throws(() => systemOneAdmission({ ...jev, ...change }, "{}", questions), { code: expected });
  for (const model of ["jev-latest", "jev-preview", "jev-1", "other-1.16.0", ""]) code({ model }, "decision_model");
  code({ rate: null }, "decision_rate");
  code({ rate: { ...rate, outputUsdPerMillion: 0.01 } }, "decision_rate");
  code({ rate: { ...rate, inputUsdPerMillion: Number.NaN } }, "decision_rate");
  code({ allowHosted: false }, "decision_privacy");
});

test("Jev input is checked against both documented limits before anything is sent and is never shortened", () => {
  assert.throws(() => systemOneAdmission(jev, "\u{1f34a}".repeat(26_000), questions), { code: "decision_context" });
  const many = Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`q${index}`, { type: "score" as const, instructions: "G".repeat(3000), criteria: Array.from({ length: 10 }, (_, level) => `${level}${"G".repeat(1500)}`) }]));
  assert.throws(() => systemOneAdmission(jev, "{}", many), { code: "decision_context" }, "small questions still add up to one request limit");
});

test("Laya reserves the whole window once per question and refuses network use without consent or TLS", () => {
  const two = { ...questions, second: questions.action! };
  assert.deepEqual(systemOneAdmission(laya, "{}", two), { provider: "laya", modelId: "laya/multilingual", inputTokens: 2048, outputTokens: SYSTEM_ONE_OUTPUT_HOLD, outputEstimated: true });
  assert.throws(() => systemOneAdmission({ ...laya, baseUrl: "https://laya.example.test" }, "{}", questions), { code: "decision_privacy" });
  assert.equal(systemOneAdmission({ ...laya, baseUrl: "https://laya.example.test", allowHosted: true }, "{}", questions).inputTokens, 1024);
  assert.throws(() => systemOneAdmission({ ...laya, baseUrl: "http://laya.example.test", allowHosted: true }, "{}", questions), { code: "decision_input" });
  assert.throws(() => systemOneAdmission({ ...laya, revision: "main" }, "{}", questions), { code: "decision_model" });
  assert.throws(() => systemOneAdmission({ ...laya, windowTokens: 100 }, "{}", questions), { code: "decision_input" });
});

test("Laya gets every description in full: options are cut at 48 tokens there without a report, so they travel in the instructions", () => {
  const sent = layaRequest(questions, 1024), question = sent.questions.action!;
  assert.deepEqual(question.type === "choice" && question.criteria, { allow: "allow", deny: "deny" });
  assert.match(question.instructions, /allow: Proceed only under the exact existing generated delegation, never beyond it\./);
  assert.match(question.instructions, /deny: Decline\./);
  assert.equal(sent.max_len, 1024);
  assert.ok(sent.head_max_len >= Buffer.byteLength(question.instructions), "the instructions keep at least one token per byte");
  assert.throws(() => layaRequest({ action: { ...questions.action!, instructions: "G".repeat(900) } }, 1024), { code: "decision_context" });
  assert.throws(() => layaRequest({ action: { type: "choice", instructions: "Generated.", criteria: { ["g".repeat(60)]: "Generated.", b: "Generated." } } }, 1024), { code: "decision_context" });
  assert.throws(() => layaRequest({ action: { ...questions.action!, instructions: "Generated [MASK]" } }, 1024), { code: "decision_input" }, "the server would replace its own marker text");
});

test("a Laya answer counts only from the chosen checkpoint and revision, with its whole input read", async () => {
  const usage = { input_tokens: 300, output_tokens: 0, state_tokens: 4, state_tokens_dropped: 0, truncated: false, truncated_questions: [] };
  const good = { model: "laya-rl-agent", answers: { action: { ...answer, answer_confidence: 0.9, x_jev_confidence: 0.8, action: { act_probability: 0.5 } } }, usage, routing: { model: "multilingual", reason: "generated" } };
  let reply: unknown = good, health: unknown = { status: "ok", loaded: ["multilingual"], revisions: { multilingual: REVISION } };
  const server = await mockServer((request) => ({ json: request.path === "/health" ? health : reply }));
  try {
    const provider = layaProvider({ ...laya, baseUrl: server.url, apiKey: "generated-key" });
    const ask = () => decideQuestions({ provider, state: { text: "Generated state." }, questions, requireOutputBound: false });
    const result = await ask();
    assert.deepEqual([result.status, result.advice?.answers.action, result.calls[0]?.resolvedModel, result.calls[0]?.inputTokens], ["advised", answer, `laya/multilingual@${REVISION}`, 300]);
    const body = server.requests[0]!.body as { model: string; max_len: number };
    assert.deepEqual([body.model, body.max_len, server.requests.map((request) => [request.path, request.headers.authorization])],
      ["multilingual", 1024, [["/v1/systemone", "Bearer generated-key"], ["/health", "Bearer generated-key"]]]);
    const refused = async (value: unknown, code: string, state = health) => { reply = value; health = state; const { status, error, advice } = await ask(); assert.deepEqual([status, error?.code, advice], ["refused", code, null]); };
    const loaded = health;
    assert.deepEqual(await layaRevisions({ baseUrl: server.url }, AbortSignal.timeout(5000)), { multilingual: REVISION });
    await refused({ ...good, routing: { model: "english" } }, "decision_model");
    await refused({ model: good.model, answers: good.answers, usage: { input_tokens: 300, output_tokens: 0 } }, "decision_model");
    await refused({ ...good, usage: { ...usage, truncated: true, state_tokens_dropped: 9, truncated_questions: ["action"] } }, "decision_truncated");
    await refused({ ...good, usage: { ...usage, options: { action: { total: 2, distinct: 1 } } } }, "decision_truncated");
    await refused({ ...good, usage: { input_tokens: 300, output_tokens: 0 } }, "decision_truncated");
    await refused(good, "decision_model", { status: "ok" });
    await refused(good, "decision_model", { status: "ok", loaded: ["multilingual"], revisions: { multilingual: "b".repeat(40) } });
    reply = good; health = loaded;
    assert.equal((await ask()).status, "advised");
  } finally { await server.close(); }
});

test("Laya score and predicate answers come back under the original rubric", async () => {
  const asked: DecisionQuestions = { safe: { type: "noul", instructions: "Generated predicate.", criteria: { true: "Generated true case.", false: "Generated false case." } },
    quality: { type: "score", instructions: "Generated rubric.", criteria: ["Generated low", "Generated high"] } };
  let legend: Record<string, string> = { "0": "0", "1": "1" };
  const server = await mockServer((request) => ({ json: request.path === "/health" ? { revisions: { multilingual: REVISION } } : { model: "laya-rl-agent", routing: { model: "multilingual" },
    usage: { input_tokens: 10, output_tokens: 0, state_tokens_dropped: 0, truncated: false, truncated_questions: [] },
    answers: { safe: { type: "noul", noul: 0.9, confidence: 0.5 }, quality: { type: "score", score: 0.75, confidence: 0.4, legend, probabilities: { "0": 0.25, "1": 0.75 } } } } }));
  try {
    const ask = () => decideQuestions({ provider: layaProvider({ ...laya, baseUrl: server.url }), state: {}, questions: asked, requireOutputBound: false });
    assert.deepEqual((await ask()).advice?.answers, { safe: { type: "noul", noul: 0.9 }, quality: { type: "score", score: 0.75, confidence: 0.4, legend: { "0": "Generated low", "1": "Generated high" }, probabilities: { "0": 0.25, "1": 0.75 } } });
    legend = { "0": "1", "1": "0" };
    assert.equal((await ask()).error?.code, "decision_format");
  } finally { await server.close(); }
});

test("chat-model admission points typed providers at their own path, and Jev never gets the long-context header", async () => {
  const settings = { ...defaultDecisionProviderSettings(), enabled: true, modelId: "jev-1.16.0", allowHosted: true };
  for (const provider of ["jev", "laya"] as const) assert.throws(() => decisionModelCapability({ ...settings, provider }, [], "Local"), { code: "decision_provider" });
  const server = await mockServer(() => ({ json: { model: "jev-1.16.0", answers: { action: answer }, usage: { input_tokens: 5, output_tokens: 40 } } }));
  try {
    const result = await decideQuestions({ provider: systemOneProvider({ baseUrl: server.url, model: "jev-1.16.0", expectModel: "jev-1.16.0" }), state: {}, questions, requireOutputBound: false });
    assert.deepEqual([result.status, result.calls[0]?.outputTokens], ["advised", 40]);
    assert.equal(Object.keys(server.requests[0]!.headers).some((name) => name.startsWith("typesafe-")), false);
  } finally { await server.close(); }
});
