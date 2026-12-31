import { DecisionError } from "./errors.ts";
import type { DecisionModel, DecisionModelIdentity, DecisionModelResponse } from "./decision-model.ts";
import { endpoint, optionalText, requestJson, record, secretValue, tokenCount, type EndpointOptions, type Secret } from "./http.ts";
import { layaRequest } from "./laya.ts";
import { QUESTION_GUIDANCE, type LayaAdmission } from "./system-one.ts";
import { DECISION_PROMPT, type DecisionAnswer, type DecisionQuestion, type DecisionQuestions } from "./typed-contract.ts";

export interface TypedDecisionRequest {
  /** Lossless state text from `decisionState`. */
  state: string; questions: DecisionQuestions;
  /** Output bound in tokens. Providers without an output limit ignore it and declare `outputBounded: false`. */
  maxOutputTokens: number;
  signal: AbortSignal;
}
/** A provider that answers named typed questions. Its reply text is the advice JSON that `decisionAdvice` validates. */
export interface TypedDecisionProvider extends DecisionModelIdentity {
  /** False when the wire API has no output-token limit, so a host with a finite token budget cannot admit the call. */
  outputBounded: boolean;
  decide(request: TypedDecisionRequest): Promise<DecisionModelResponse>;
}
/** Ask any text decision model typed questions with the shared decision prompt. */
export function typedDecisionProvider(model: DecisionModel): TypedDecisionProvider {
  const { complete, ...identity } = model;
  return { ...identity, outputBounded: true,
    decide: (request) => complete.call(model, { system: DECISION_PROMPT, maxOutputTokens: request.maxOutputTokens, signal: request.signal,
      messages: [{ role: "user", content: JSON.stringify({ state: request.state, questions: request.questions }) }] }) };
}
function guided(question: DecisionQuestion): string {
  const instructions = `${QUESTION_GUIDANCE}\n${question.instructions}`;
  if (instructions.length > 4096) throw new DecisionError("decision_input", "A question's instructions leave no room for the fixed untrusted-data guidance. No request was sent.", 409);
  return instructions;
}
const guidedQuestions = (questions: DecisionQuestions) => Object.fromEntries(Object.entries(questions).map(([name, question]) => [name, { ...question, instructions: guided(question) }]));
const usageOf = (value: Record<string, unknown>) => {
  const usage = record(value.usage) ? value.usage : {};
  return { inputTokens: tokenCount(usage.input_tokens), outputTokens: tokenCount(usage.output_tokens) };
};

export interface SystemOneOptions extends EndpointOptions {
  /** Model ID. Pin a versioned ID in production, for example a `jev-<version>` ID or a Laya model name. */
  model: string;
  /** Provider label for records. Defaults to `system-one`. */
  provider?: string;
  /** Bearer credential. A self-hosted server without auth may omit it. */
  apiKey?: Secret;
  /** When set, a reply from any other resolved model is refused with `decision_model`. */
  expectModel?: string;
}
/**
 * A System One style decision endpoint (`POST {baseUrl}/v1/systemone`), the wire shape of TypeSafe AI's Jev and of the
 * open-source Laya server. The API has no output-token limit, so the provider declares `outputBounded: false`.
 */
export function systemOneProvider(options: SystemOneOptions): TypedDecisionProvider {
  if (!options.model.trim()) throw new DecisionError("decision_input", "Name the decision model to call.");
  const target = endpoint(options, "v1/systemone");
  return { id: options.model, provider: options.provider ?? "system-one", api: "system-one", location: target.location, boundary: target.boundary, endpoint: target.display, outputBounded: false,
    async decide(request) {
      const key = await secretValue(options.apiKey);
      const value = await requestJson({ endpoint: target, extraHeaders: options.headers, headers: key ? { authorization: `Bearer ${key}` } : {},
        body: { model: options.model, state: request.state, questions: guidedQuestions(request.questions) }, signal: request.signal, fetch: options.fetch });
      if (!record(value) || !record(value.answers)) throw new DecisionError("decision_format", "The decision endpoint returned no answers. No advice was applied.", 502);
      const model = optionalText(value.model);
      if (options.expectModel !== undefined && model !== options.expectModel) throw new DecisionError("decision_model", "The decision model did not match the pinned version. No advice was applied.", 409);
      return { text: JSON.stringify({ answers: value.answers }), model, usage: usageOf(value), finish: "stop" };
    } };
}

/** The declared answer fields only. Laya adds confidence variants and an action score that carry no permission. */
function layaAnswer(value: unknown, question: DecisionQuestion): unknown {
  if (!record(value)) return value;
  if (question.type === "noul") return { type: value.type, noul: value.noul };
  const shared = { type: value.type, confidence: value.confidence, probabilities: value.probabilities };
  if (question.type === "choice") return { ...shared, choice: value.choice };
  const legend = value.legend, names = question.criteria.map((_, index) => String(index));
  if (!record(legend) || Object.keys(legend).length !== names.length || names.some((name) => legend[name] !== name)) throw new DecisionError("decision_format", "Laya answered for another score scale. No advice was applied.", 409);
  return { ...shared, score: value.score, legend: Object.fromEntries(question.criteria.map((label, index) => [String(index), label])) };
}
export interface LayaServer extends Omit<EndpointOptions, "location" | "allowInsecureHttp"> {
  /** Bearer credential, when the server has `LAYA_API_KEY` set. */
  apiKey?: Secret;
}
export interface LayaOptions extends LayaServer, Pick<LayaAdmission, "checkpoint" | "revision" | "windowTokens"> {}
/** The checkpoints a Laya server has loaded and the revision of each, from its health page. Loads and starts nothing. */
export async function layaRevisions(options: LayaServer, signal: AbortSignal): Promise<Record<string, string | null>> {
  const key = await secretValue(options.apiKey);
  const value = await requestJson({ endpoint: endpoint(options, "health"), extraHeaders: options.headers, headers: key ? { authorization: `Bearer ${key}` } : {}, signal, fetch: options.fetch });
  if (!record(value) || !record(value.revisions)) throw new DecisionError("decision_model", "Laya did not report what it has loaded. Its key may be missing or wrong.", 409);
  return Object.fromEntries(Object.entries(value.revisions).map(([name, revision]) => [name, optionalText(revision)]));
}
/**
 * A user-run Laya server. Its `model` field is always the same text, so the reply must name the chosen checkpoint in
 * `routing` and the server's health page must report the chosen revision for it. The health read is a second request:
 * it shows what is loaded right after the answer, not a signature on the answer. Never installs, starts or stops Laya.
 */
export function layaProvider(options: LayaOptions): TypedDecisionProvider {
  const target = endpoint(options, "v1/systemone"), id = `laya/${options.checkpoint}`;
  return { id, provider: "laya", api: "system-one", location: target.location, boundary: target.boundary, endpoint: target.display, outputBounded: false,
    async decide(request) {
      const key = await secretValue(options.apiKey), sent = layaRequest(guidedQuestions(request.questions), options.windowTokens, request.state);
      const value = await requestJson({ endpoint: target, extraHeaders: options.headers, headers: key ? { authorization: `Bearer ${key}` } : {},
        body: { model: options.checkpoint, state: request.state, ...sent }, signal: request.signal, fetch: options.fetch });
      if (!record(value) || !record(value.answers)) throw new DecisionError("decision_format", "The decision endpoint returned no answers. No advice was applied.", 502);
      if (!record(value.routing) || value.routing.model !== options.checkpoint) throw new DecisionError("decision_model", "Laya did not confirm the chosen checkpoint. Turn off LAYA_JEV_STRICT on the server if it is set. No advice was applied.", 409);
      const usage = record(value.usage) ? value.usage : {};
      if (usage.truncated !== false || usage.state_tokens_dropped !== 0 || !Array.isArray(usage.truncated_questions) || usage.truncated_questions.length || usage.options !== undefined)
        throw new DecisionError("decision_truncated", "Laya shortened the input or did not confirm that it read all of it. Choose a larger window. No advice was applied.", 409);
      const answers = Object.fromEntries(Object.entries(value.answers).map(([name, answer]) => { const question = request.questions[name]; return [name, question ? layaAnswer(answer, question) : answer]; }));
      if ((await layaRevisions(options, request.signal))[options.checkpoint] !== options.revision) throw new DecisionError("decision_model", "Laya is not running the chosen revision of this checkpoint. No advice was applied.", 409);
      return { text: JSON.stringify({ answers }), model: `${id}@${options.revision}`, usage: usageOf(value), finish: "stop" };
    } };
}

export interface OpenAIDecisionsOptions extends Omit<EndpointOptions, "baseUrl"> {
  /** Model ID accepted by the Decisions API. */
  model: string;
  apiKey: Secret;
  /** Defaults to `https://api.openai.com/v1`. */
  baseUrl?: string;
  /** Extra body fields such as `prompt_cache_key` or `safety_identifier`. They cannot replace the model, input or questions. */
  extraBody?: Record<string, unknown>;
}
function decisionsQuestion(name: string, question: DecisionQuestion): Record<string, unknown> {
  const instructions = guided(question);
  if (question.type === "noul") return { type: "predicate", name, instructions: question.criteria ? `${instructions}\nTrue: ${question.criteria.true}\nFalse: ${question.criteria.false}` : instructions };
  if (question.type === "choice") {
    const choices = Object.entries(question.criteria).map(([value, description]) => ({ value, description }));
    if (choices.length < 2) throw new DecisionError("decision_input", "The Decisions API needs at least two choices per choice question. No request was sent.", 409);
    return { type: "choice", name, instructions, choices };
  }
  if (question.criteria.length < 2 || new Set(question.criteria).size !== question.criteria.length) throw new DecisionError("decision_input", "The Decisions API needs at least two distinct levels per score question. No request was sent.", 409);
  return { type: "score", name, instructions, levels: question.criteria.map((label) => ({ label })) };
}
function decisionsAnswer(value: unknown, question: DecisionQuestion): DecisionAnswer {
  const mismatch = () => new DecisionError("decision_format", "A Decisions API answer does not match its exact original question. No advice was applied.", 502);
  if (!record(value)) throw mismatch();
  if (value.type === "refusal") throw new DecisionError("decision_refusal", "The decision model declined to answer a question. No advice was applied and the human interaction remains pending.", 409);
  const number = (entry: unknown) => { if (typeof entry !== "number") throw mismatch(); return entry; };
  if (question.type === "noul" && value.type === "predicate") return { type: "noul", noul: number(value.probability) };
  if (!Array.isArray(value.probabilities)) throw mismatch();
  if (question.type === "choice" && value.type === "choice") {
    const probabilities: Record<string, number> = {};
    for (const entry of value.probabilities) {
      if (!record(entry) || Object.hasOwn(probabilities, String(entry.value))) throw mismatch();
      probabilities[String(entry.value)] = number(entry.probability);
    }
    return { type: "choice", choice: String(value.choice), confidence: number(value.confidence), probabilities };
  }
  if (question.type === "score" && value.type === "score") {
    const probabilities: Record<string, number> = {}, legend: Record<string, string> = {};
    for (const entry of value.probabilities) {
      // Levels are identified by their zero-based index; the label must still be the one that was sent for it.
      if (!record(entry) || !Number.isSafeInteger(entry.value) || typeof entry.label !== "string" || Object.hasOwn(probabilities, String(entry.value))) throw mismatch();
      probabilities[String(entry.value)] = number(entry.probability); legend[String(entry.value)] = entry.label;
    }
    return { type: "score", score: number(value.score), confidence: number(value.confidence), legend, probabilities };
  }
  throw mismatch();
}
/**
 * OpenAI's Decisions API (`POST {baseUrl}/decisions`). Typed questions map to its predicate, choice and score
 * questions and its answers map back to the shared advice shape, which `decisionAdvice` then validates strictly.
 * The API documents no output-token limit, so the provider declares `outputBounded: false`.
 */
export function openAIDecisionsProvider(options: OpenAIDecisionsOptions): TypedDecisionProvider {
  if (!options.model.trim()) throw new DecisionError("decision_input", "Name the decision model to call.");
  const target = endpoint({ ...options, baseUrl: options.baseUrl ?? "https://api.openai.com/v1" }, "decisions");
  return { id: options.model, provider: "openai", api: "openai-decisions", location: target.location, boundary: target.boundary, endpoint: target.display, outputBounded: false,
    async decide(request) {
      const names = Object.keys(request.questions);
      const body = { ...options.extraBody, model: options.model, input: request.state, questions: names.map((name) => decisionsQuestion(name, request.questions[name]!)) };
      const key = await secretValue(options.apiKey);
      const value = await requestJson({ endpoint: target, extraHeaders: options.headers, headers: { authorization: `Bearer ${key}` }, body, signal: request.signal, fetch: options.fetch });
      if (!record(value) || !Array.isArray(value.answers) || value.answers.length !== names.length) throw new DecisionError("decision_format", "The Decisions API did not answer every question. No advice was applied.", 502);
      const answers: Record<string, DecisionAnswer> = {};
      value.answers.forEach((answer, index) => {
        const name = names[index]!;
        if (record(answer) && answer.name !== undefined && answer.name !== null && answer.name !== name) throw new DecisionError("decision_format", "The Decisions API answered questions out of order. No advice was applied.", 502);
        answers[name] = decisionsAnswer(answer, request.questions[name]!);
      });
      return { text: JSON.stringify({ answers }), model: optionalText(value.model), usage: usageOf(value), finish: "stop" };
    } };
}
