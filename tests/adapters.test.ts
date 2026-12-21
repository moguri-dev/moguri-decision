import test from "node:test";
import assert from "node:assert/strict";
import { anthropicMessagesModel, ANTHROPIC_API_VERSION, customDecisionModel, DecisionError, openAICompatibleModel, type DecisionModelRequest } from "../src/index.ts";
import { chatReply, mockServer } from "./fixtures/mock-server.ts";

const request = (extra: Partial<DecisionModelRequest> = {}): DecisionModelRequest => ({ system: "Generated instructions.", messages: [{ role: "user", content: "Generated task." }],
  maxOutputTokens: 64, signal: new AbortController().signal, ...extra });
const body = (value: unknown) => value as Record<string, unknown>;

test("the OpenAI-compatible adapter posts a bounded chat completion and reports text, usage and the resolved model", async () => {
  const server = await mockServer(() => chatReply("Generated answer."));
  try {
    const model = openAICompatibleModel({ baseUrl: `${server.url}/v1/`, model: "generated-small-model", apiKey: "generated-key", extraBody: { max_completion_tokens: 9999, seed: 7 } });
    assert.deepEqual([model.api, model.location, model.boundary, model.endpoint], ["chat-completions", "local", "loopback", `${server.url}/v1/chat/completions`]);
    const result = await model.complete(request({ messages: [{ role: "user", content: "Generated task." }, { role: "user", content: "Generated context." }] }));
    assert.deepEqual(result, { text: "Generated answer.", model: "generated-resolved-model", usage: { inputTokens: 120, outputTokens: 24 }, finish: "stop" });
    const sent = server.requests[0]!;
    assert.deepEqual([sent.method, sent.path, sent.headers.authorization], ["POST", "/v1/chat/completions", "Bearer generated-key"]);
    assert.deepEqual(sent.body, { max_completion_tokens: 64, seed: 7, model: "generated-small-model",
      messages: [{ role: "system", content: "Generated instructions." }, { role: "user", content: "Generated task.\n\nGenerated context." }] });
  } finally { await server.close(); }
});

test("older and reasoning servers get max_tokens, a developer message and a reasoning effort only when asked", async () => {
  const server = await mockServer(() => chatReply("Generated answer.", { usage: false }));
  try {
    const model = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model", maxTokensField: "max_tokens", systemRole: "developer", reasoningEffort: "low" });
    assert.deepEqual((await model.complete(request())).usage, { inputTokens: null, outputTokens: null }, "missing usage is reported as unknown, never as zero");
    const sent = body(server.requests[0]!.body);
    assert.deepEqual([sent.max_tokens, sent.max_completion_tokens, sent.reasoning_effort], [64, undefined, "low"]);
    assert.equal((sent.messages as Array<{ role: string }>)[0]?.role, "developer");
    assert.equal(server.requests[0]!.headers.authorization, undefined, "a local server needs no credential");
  } finally { await server.close(); }
});

test("a cut-off, filtered, refused or tool-calling chat completion never finishes as a usable answer", async () => {
  let reply = chatReply("Generated partial", { finish: "length" });
  const server = await mockServer(() => reply);
  try {
    const model = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model" });
    assert.equal((await model.complete(request())).finish, "length");
    reply = chatReply("", { finish: "content_filter" });
    assert.equal((await model.complete(request())).finish, "refusal");
    reply = { json: { choices: [{ message: { role: "assistant", content: null, refusal: "Generated refusal." }, finish_reason: "stop" }] } };
    assert.equal((await model.complete(request())).finish, "refusal");
    reply = { json: { choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "generated-call" }] }, finish_reason: "stop" }] } };
    assert.equal((await model.complete(request())).finish, "other");
    reply = { json: { choices: [] } };
    await assert.rejects(() => model.complete(request()), { code: "decision_format" });
  } finally { await server.close(); }
});

test("the Responses route sends instructions, an output bound and store false, and reads only output text", async () => {
  let reply: unknown = { id: "generated-response", model: "generated-resolved-model", status: "completed", usage: { input_tokens: 90, output_tokens: 12, total_tokens: 102 },
    output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant", content: [{ type: "output_text", text: "Generated ", annotations: [] }, { type: "output_text", text: "answer." }] }] };
  const server = await mockServer(() => ({ json: reply }));
  try {
    const model = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model", api: "responses", apiKey: () => "generated-key", reasoningEffort: "low", extraBody: { store: true } });
    assert.deepEqual(await model.complete(request()), { text: "Generated answer.", model: "generated-resolved-model", usage: { inputTokens: 90, outputTokens: 12 }, finish: "stop" });
    assert.equal(server.requests[0]!.path, "/v1/responses");
    assert.deepEqual(server.requests[0]!.body, { store: false, model: "generated-small-model", instructions: "Generated instructions.", input: [{ role: "user", content: "Generated task." }],
      max_output_tokens: 64, reasoning: { effort: "low" } });
    reply = { status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [{ type: "message", content: [{ type: "output_text", text: "Generated par" }] }] };
    assert.equal((await model.complete(request())).finish, "length");
    reply = { status: "completed", output: [{ type: "message", content: [{ type: "refusal", refusal: "Generated refusal." }] }] };
    assert.equal((await model.complete(request())).finish, "refusal");
    reply = { status: "completed", output: [{ type: "function_call", name: "generated_tool" }] };
    assert.equal((await model.complete(request())).finish, "other");
  } finally { await server.close(); }
});

test("the Anthropic Messages adapter sends its version header and a bounded body without sampling parameters", async () => {
  let reply: unknown = { id: "generated-message", model: "generated-resolved-model", stop_reason: "end_turn", usage: { input_tokens: 70, output_tokens: 9, cache_read_input_tokens: 30 },
    content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Generated answer." }] };
  const server = await mockServer(() => ({ json: reply }));
  try {
    const model = anthropicMessagesModel({ model: "generated-haiku-model", apiKey: "generated-key", baseUrl: server.url, thinking: "disabled", effort: "low", extraBody: { max_tokens: 9999 } });
    assert.deepEqual([model.provider, model.api, model.endpoint], ["anthropic", "anthropic-messages", `${server.url}/v1/messages`]);
    assert.deepEqual(await model.complete(request()), { text: "Generated answer.", model: "generated-resolved-model", usage: { inputTokens: 100, outputTokens: 9 }, finish: "stop" });
    const sent = server.requests[0]!;
    assert.deepEqual([sent.path, sent.headers["x-api-key"], sent.headers["anthropic-version"], sent.headers.authorization], ["/v1/messages", "generated-key", ANTHROPIC_API_VERSION, undefined]);
    assert.deepEqual(sent.body, { max_tokens: 64, model: "generated-haiku-model", system: "Generated instructions.", messages: [{ role: "user", content: "Generated task." }],
      output_config: { effort: "low" }, thinking: { type: "disabled" } });
    for (const [stop, finish] of [["max_tokens", "length"], ["refusal", "refusal"], ["tool_use", "other"], ["pause_turn", "other"], ["model_context_window_exceeded", "length"]] as const) {
      reply = { stop_reason: stop, content: [{ type: "text", text: "Generated partial" }] };
      assert.equal((await model.complete(request())).finish, finish, stop);
    }
    const plain = anthropicMessagesModel({ model: "generated-haiku-model", authToken: "generated-token", baseUrl: server.url, version: "2023-06-01" });
    reply = { stop_reason: "end_turn", content: [{ type: "text", text: "Generated answer." }] };
    await plain.complete(request());
    const last = server.requests.at(-1)!;
    assert.deepEqual([last.headers.authorization, last.headers["x-api-key"], last.headers["anthropic-version"]], ["Bearer generated-token", undefined, "2023-06-01"]);
    assert.deepEqual(Object.keys(body(last.body)).sort(), ["max_tokens", "messages", "model", "system"], "no effort, thinking or sampling field is sent unless asked");
    assert.throws(() => anthropicMessagesModel({ model: "generated-haiku-model" }), { code: "decision_input" });
  } finally { await server.close(); }
});

test("HTTP errors, non-JSON, oversized replies and redirects fail closed without leaking the credential", async () => {
  const other = await mockServer(() => chatReply("Generated answer from a redirect target."));
  let reply: { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } = { status: 401, json: { error: { message: "Generated\nprovider diagnostic.", type: "generated_error" } } };
  const server = await mockServer(() => reply);
  try {
    const model = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model", apiKey: "generated-secret-key" });
    const http = await model.complete(request()).catch((error: unknown) => error);
    assert.ok(http instanceof DecisionError);
    assert.equal(http.code, "decision_http");
    assert.match(http.message, /HTTP 401\. The provider said: Generated provider diagnostic\./);
    assert.doesNotMatch(http.message, /generated-secret-key/);
    reply = { text: "Generated plain text." };
    await assert.rejects(() => model.complete(request()), { code: "decision_format" });
    reply = { text: "G".repeat(1024 * 1024 + 1) };
    await assert.rejects(() => model.complete(request()), { code: "decision_limit" });
    reply = { status: 307, headers: { location: `${other.url}/v1/chat/completions` } };
    await assert.rejects(() => model.complete(request()), { code: "decision_transport" });
    assert.equal(other.requests.length, 0, "a redirect never forwards the request or its credential");
  } finally { await server.close(); await other.close(); }
  const closed = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model" });
  await assert.rejects(() => closed.complete(request()), { code: "decision_transport" });
});

test("endpoints need HTTPS or loopback HTTP and never carry embedded credentials; only loopback is local", () => {
  const model = (baseUrl: string, extra: object = {}) => openAICompatibleModel({ baseUrl, model: "generated-small-model", ...extra });
  assert.deepEqual([model("https://generated-model.invalid/v1").location, model("https://generated-model.invalid/v1").boundary], ["hosted", "network"]);
  assert.deepEqual([model("http://localhost:11434/v1").location, model("http://[::1]:1234/v1").boundary], ["local", "loopback"]);
  assert.throws(() => model("http://generated-model.invalid/v1"), { code: "decision_input" });
  assert.throws(() => model("https://generated:private@generated-model.invalid/v1"), { code: "decision_input" });
  assert.throws(() => model("ftp://generated-model.invalid/v1"), { code: "decision_input" });
  assert.throws(() => model("generated nonsense"), { code: "decision_input" });
  const lan = model("http://generated-box.invalid:11434/v1", { allowInsecureHttp: true, location: "local" });
  assert.deepEqual([lan.location, lan.boundary], ["local", "network"], "a local label never becomes a loopback privacy boundary");
  assert.equal(model("https://generated-model.invalid/v1?api-version=generated").endpoint, "https://generated-model.invalid/v1/chat/completions", "the reported endpoint drops the query");
});

test("a credential function is resolved per call and an empty or malformed credential sends nothing", async () => {
  const server = await mockServer(() => chatReply("Generated answer."));
  try {
    let issued = 0;
    const model = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model", apiKey: async () => `generated-key-${++issued}` });
    await model.complete(request()); await model.complete(request());
    assert.deepEqual(server.requests.map((sent) => sent.headers.authorization), ["Bearer generated-key-1", "Bearer generated-key-2"]);
    const extra = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model", apiKey: "generated-key-own",
      headers: { Authorization: "Bearer generated-other", "Content-Type": "text/plain", "X-Generated-Route": "generated" } });
    await extra.complete(request());
    assert.deepEqual([server.requests[2]?.headers.authorization, server.requests[2]?.headers["content-type"], server.requests[2]?.headers["x-generated-route"]],
      ["Bearer generated-key-own", "application/json", "generated"], "extra headers never replace the adapter's credential or content type, whatever their case");
    const broken = openAICompatibleModel({ baseUrl: `${server.url}/v1`, model: "generated-small-model", apiKey: () => "generated key\n" });
    await assert.rejects(() => broken.complete(request()), { code: "decision_input" });
    assert.equal(server.requests.length, 3);
  } finally { await server.close(); }
});

test("any async function is a decision model; it is hosted and on the network unless the caller says otherwise", async () => {
  const model = customDecisionModel({ id: "generated-custom", provider: "generated", complete: async (input) => `Generated ${input.maxOutputTokens}` });
  assert.deepEqual([model.api, model.location, model.boundary, model.endpoint], ["custom", "hosted", "network", null]);
  assert.deepEqual(await model.complete(request()), { text: "Generated 64", model: null, usage: { inputTokens: null, outputTokens: null }, finish: "stop" });
  const full = customDecisionModel({ id: "generated-custom", provider: "generated", location: "local", boundary: "loopback",
    complete: async () => ({ text: "Generated", model: "generated-resolved", usage: { inputTokens: 1, outputTokens: 1 }, finish: "length" }) });
  assert.deepEqual([full.location, full.boundary, (await full.complete(request())).finish], ["local", "loopback", "length"]);
});
