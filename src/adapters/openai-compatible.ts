import { DecisionError } from "../errors.ts";
import { alternatingMessages, type DecisionModel, type DecisionModelRequest, type DecisionModelResponse } from "../decision-model.ts";
import { endpoint, optionalText, requestJson, record, secretValue, tokenCount, type EndpointOptions, type Secret } from "../http.ts";

export interface OpenAICompatibleOptions extends EndpointOptions {
  /** Model ID as the server knows it, for example `gpt-6-luna` or a model pulled into Ollama. */
  model: string;
  /** Provider label for records. Defaults to `openai-compatible`. */
  provider?: string;
  /** Bearer credential. Local servers usually ignore it, so it may be omitted. */
  apiKey?: Secret;
  /** `chat-completions` (default) posts to `/chat/completions`; `responses` posts to `/responses`. */
  api?: "chat-completions" | "responses";
  /** Chat Completions only. `max_completion_tokens` is current; older servers may need `max_tokens`. */
  maxTokensField?: "max_completion_tokens" | "max_tokens";
  /** Chat Completions only. Role of the instruction message; some reasoning models expect `developer`. */
  systemRole?: "system" | "developer";
  /** Sent as `reasoning_effort` (Chat Completions) or `reasoning.effort` (Responses) when set. */
  reasoningEffort?: string;
  /** Extra body fields for one server's own options. They cannot replace the model, messages or output bound. */
  extraBody?: Record<string, unknown>;
}
function chatResponse(value: unknown): DecisionModelResponse {
  const choice = record(value) && Array.isArray(value.choices) ? value.choices[0] : undefined;
  const message = record(choice) ? choice.message : undefined;
  if (!record(value) || !record(choice) || !record(message)) throw new DecisionError("decision_format", "The chat completion had no first choice message. No advice was applied.", 502);
  const usage = record(value.usage) ? value.usage : {};
  const refused = typeof message.refusal === "string" && message.refusal.length > 0 || choice.finish_reason === "content_filter";
  const tools = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
  return { text: typeof message.content === "string" ? message.content : "", model: optionalText(value.model),
    usage: { inputTokens: tokenCount(usage.prompt_tokens), outputTokens: tokenCount(usage.completion_tokens) },
    finish: refused ? "refusal" : choice.finish_reason === "length" ? "length" : choice.finish_reason === "stop" && !tools ? "stop" : "other" };
}
function responsesResponse(value: unknown): DecisionModelResponse {
  if (!record(value) || !Array.isArray(value.output)) throw new DecisionError("decision_format", "The response had no output list. No advice was applied.", 502);
  let text = "", refused = false, other = false;
  for (const item of value.output) {
    if (!record(item)) continue;
    if (item.type === "reasoning") continue;
    if (item.type !== "message" || !Array.isArray(item.content)) { other = true; continue; }
    for (const part of item.content) {
      if (record(part) && part.type === "output_text" && typeof part.text === "string") text += part.text;
      else if (record(part) && part.type === "refusal") refused = true;
    }
  }
  const usage = record(value.usage) ? value.usage : {}, incomplete = record(value.incomplete_details) ? value.incomplete_details.reason : undefined;
  return { text, model: optionalText(value.model), usage: { inputTokens: tokenCount(usage.input_tokens), outputTokens: tokenCount(usage.output_tokens) },
    finish: refused ? "refusal" : value.status === "incomplete" ? incomplete === "max_output_tokens" ? "length" : "other" : value.status === "completed" && !other ? "stop" : "other" };
}
/**
 * A decision model behind any OpenAI-compatible endpoint: OpenAI itself, Gemini's compatibility endpoint, or a local
 * server such as Ollama, LM Studio or llama.cpp. A loopback URL is reported as a local model.
 */
export function openAICompatibleModel(options: OpenAICompatibleOptions): DecisionModel {
  if (!options.model.trim()) throw new DecisionError("decision_input", "Name the decision model to call.");
  const api = options.api ?? "chat-completions", target = endpoint(options, api === "responses" ? "responses" : "chat/completions");
  return { id: options.model, provider: options.provider ?? "openai-compatible", api, location: target.location, boundary: target.boundary, endpoint: target.display,
    async complete(request: DecisionModelRequest) {
      const key = await secretValue(options.apiKey), messages = alternatingMessages(request.messages);
      const body = api === "responses" ? { ...options.extraBody, model: options.model, instructions: request.system, input: messages,
        max_output_tokens: request.maxOutputTokens, store: false, ...(options.reasoningEffort ? { reasoning: { effort: options.reasoningEffort } } : {}) } :
        { ...options.extraBody, model: options.model, messages: [{ role: options.systemRole ?? "system", content: request.system }, ...messages],
          [options.maxTokensField ?? "max_completion_tokens"]: request.maxOutputTokens, ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}) };
      const value = await requestJson({ endpoint: target, extraHeaders: options.headers, headers: key ? { authorization: `Bearer ${key}` } : {}, body, signal: request.signal, fetch: options.fetch });
      return api === "responses" ? responsesResponse(value) : chatResponse(value);
    } };
}
