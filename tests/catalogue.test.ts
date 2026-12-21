import test from "node:test";
import assert from "node:assert/strict";
import { catalogueDecisionModel, decisionModelCatalogue, DECISION_MODEL_CATALOGUE, DECISION_MODEL_CATALOGUE_DATE, DECISION_RUNTIMES, modelLab, type DecisionModelCatalogueEntry } from "../src/index.ts";

/** A fetch stand-in that captures the request and answers locally, so catalogue base URLs are never contacted. */
function capture(reply: unknown) {
  const seen: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
  const fake: typeof fetch = async (input, init) => {
    seen.push({ url: String(input), headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return Response.json(reply);
  };
  return { seen, fake };
}
const request = { system: "Generated instructions.", messages: [{ role: "user" as const, content: "Generated task." }], maxOutputTokens: 64, signal: new AbortController().signal };

test("the catalogue is dated, sourced from official pages and lists only confirmed small fast models", () => {
  assert.match(DECISION_MODEL_CATALOGUE_DATE, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(DECISION_MODEL_CATALOGUE.map((entry) => entry.id), ["claude-haiku-5-5", "claude-haiku-4-5", "gpt-6-luna", "gemini-3.5-flash-lite", "jev-1.16.0", "jev-1.14.0"]);
  for (const entry of DECISION_MODEL_CATALOGUE) {
    assert.match(entry.source, /^https:\/\//, entry.id);
    assert.match(entry.baseUrl, /^https:\/\//, entry.id);
    assert.ok(entry.apis.length > 0, entry.id);
  }
  for (const id of ["claude-haiku-5-5", "gpt-6-luna", "gemini-3.5-flash-lite"]) {
    assert.equal(modelLab({ id, name: id }).id, DECISION_MODEL_CATALOGUE.find((entry) => entry.id === id)?.lab, "the catalogue lab matches name-based lab detection");
  }
  assert.deepEqual(DECISION_RUNTIMES.map((runtime) => [runtime.id, runtime.baseUrl]), [["ollama", "http://localhost:11434/v1"], ["lm-studio", "http://localhost:1234/v1"], ["llama-cpp", null], ["laya", null]]);
});

test("callers replace, extend or drop catalogue entries without touching the bundled list", async () => {
  const added: DecisionModelCatalogueEntry = { id: "generated-small-model", name: "Generated small model", lab: "generated", hosting: "self-hosted", apis: ["chat-completions"],
    baseUrl: "https://generated-model.invalid/v1", source: "https://generated-model.invalid/docs" };
  const merged = decisionModelCatalogue([added, { ...DECISION_MODEL_CATALOGUE[2]!, baseUrl: "https://generated-gateway.invalid/v1" }], ["jev-1.14.0"]);
  assert.deepEqual(merged.map((entry) => entry.id), ["claude-haiku-5-5", "claude-haiku-4-5", "gpt-6-luna", "gemini-3.5-flash-lite", "jev-1.16.0", "generated-small-model"]);
  assert.equal(merged[2]?.baseUrl, "https://generated-gateway.invalid/v1");
  assert.equal(DECISION_MODEL_CATALOGUE[2]?.baseUrl, "https://api.openai.com/v1");
  const { seen, fake } = capture({ choices: [{ message: { content: "Generated answer." }, finish_reason: "stop" }] });
  const model = catalogueDecisionModel("generated-small-model", { apiKey: "generated-key", catalogue: merged, fetch: fake });
  assert.deepEqual([model.provider, model.api, model.location], ["generated", "chat-completions", "hosted"]);
  assert.equal((await model.complete(request)).text, "Generated answer.");
  assert.equal(seen[0]?.url, "https://generated-model.invalid/v1/chat/completions");
});

test("catalogue models are built on the right adapter with their documented request settings", async () => {
  const claude = capture({ stop_reason: "end_turn", content: [{ type: "text", text: "Generated answer." }] });
  const haiku = catalogueDecisionModel("claude-haiku-5-5", { apiKey: "generated-key", fetch: claude.fake });
  await haiku.complete(request);
  assert.deepEqual([haiku.api, claude.seen[0]?.url, claude.seen[0]?.body.thinking, claude.seen[0]?.body.output_config], ["anthropic-messages", "https://api.anthropic.com/v1/messages", { type: "disabled" }, undefined]);
  const legacy = catalogueDecisionModel("claude-haiku-4-5", { apiKey: "generated-key", fetch: claude.fake });
  await legacy.complete(request);
  assert.deepEqual(Object.keys(claude.seen[1]!.body).sort(), ["max_tokens", "messages", "model", "system"]);
  const openai = capture({ status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Generated answer." }] }] });
  const luna = catalogueDecisionModel("gpt-6-luna", { apiKey: "generated-key", fetch: openai.fake });
  await luna.complete(request);
  assert.deepEqual([luna.api, luna.provider, openai.seen[0]?.url, openai.seen[0]?.body.max_output_tokens], ["responses", "openai", "https://api.openai.com/v1/responses", 64]);
  assert.equal(catalogueDecisionModel("gpt-6-luna", { apiKey: "generated-key", api: "chat-completions", fetch: openai.fake }).api, "chat-completions");
  assert.equal(catalogueDecisionModel("gemini-3.5-flash-lite", { apiKey: "generated-key", fetch: openai.fake }).endpoint, "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
  assert.throws(() => catalogueDecisionModel("generated-unlisted-model", { apiKey: "generated-key" }), { code: "decision_model" });
  assert.throws(() => catalogueDecisionModel("jev-1.16.0", { apiKey: "generated-key" }), { code: "decision_model" }, "typed-only entries are never reached through a text API");
  assert.throws(() => catalogueDecisionModel("claude-haiku-5-5", { apiKey: "generated-key", api: "responses" }), { code: "decision_model" });
});
