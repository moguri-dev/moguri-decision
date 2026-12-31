import { DecisionError } from "../errors.ts";
import { alternatingMessages, type DecisionModel, type DecisionModelRequest, type DecisionModelResponse } from "../decision-model.ts";
import { endpoint, optionalText, requestJson, record, secretValue, tokenCount, type EndpointOptions, type Secret } from "../http.ts";

/** The `anthropic-version` header this adapter sends unless the caller pins another one. */
export const ANTHROPIC_API_VERSION = "2026-10-21";
export interface AnthropicMessagesOptions extends Omit<EndpointOptions, "baseUrl"> {
  /** Model ID, for example `claude-haiku-5-5`. */
  model: string;
  /** API key sent as `x-api-key`. Give this or `authToken`. */
  apiKey?: Secret;
  /** OAuth or gateway token sent as `Authorization: Bearer`. */
  authToken?: Secret;
  /** Defaults to `https://api.anthropic.com`. Point it at a gateway that speaks the Messages API. */
  baseUrl?: string;
  /** `anthropic-version` header. Defaults to `ANTHROPIC_API_VERSION`. */
  version?: string;
  /** Sent as `output_config.effort` when set. Leave it unset for models that reject the field. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** Sent as `thinking.type` when set. Thinking spends output tokens, so a small decision bound may need `disabled`. */
  thinking?: "adaptive" | "disabled";
  /** Extra body fields. They cannot replace the model, messages, system prompt or output bound. */
  extraBody?: Record<string, unknown>;
}
function messagesResponse(value: unknown): DecisionModelResponse {
  if (!record(value) || !Array.isArray(value.content)) throw new DecisionError("decision_format", "The message had no content list. No advice was applied.", 502);
  let text = "", tools = false;
  for (const block of value.content) {
    if (record(block) && block.type === "text" && typeof block.text === "string") text += block.text;
    else if (record(block) && typeof block.type === "string" && block.type.endsWith("tool_use")) tools = true;
  }
  const usage = record(value.usage) ? value.usage : {}, input = tokenCount(usage.input_tokens), reason = value.stop_reason;
  return { text, model: optionalText(value.model),
    usage: { inputTokens: input === null ? null : input + (tokenCount(usage.cache_creation_input_tokens) ?? 0) + (tokenCount(usage.cache_read_input_tokens) ?? 0), outputTokens: tokenCount(usage.output_tokens) },
    finish: reason === "refusal" ? "refusal" : reason === "max_tokens" || reason === "model_context_window_exceeded" ? "length" :
      (reason === "end_turn" || reason === "stop_sequence") && !tools ? "stop" : "other" };
}
/** A Claude decision model through the Anthropic Messages API, sent with plain fetch and no sampling parameters. */
export function anthropicMessagesModel(options: AnthropicMessagesOptions): DecisionModel {
  if (!options.model.trim()) throw new DecisionError("decision_input", "Name the decision model to call.");
  if (options.apiKey === undefined && options.authToken === undefined) throw new DecisionError("decision_input", "The Anthropic Messages adapter needs an apiKey or an authToken.");
  const target = endpoint({ ...options, baseUrl: options.baseUrl ?? "https://api.anthropic.com" }, "v1/messages");
  return { id: options.model, provider: "anthropic", api: "anthropic-messages", location: target.location, boundary: target.boundary, endpoint: target.display,
    async complete(request: DecisionModelRequest) {
      const key = await secretValue(options.apiKey), token = key === null ? await secretValue(options.authToken) : null;
      const body = { ...options.extraBody, model: options.model, max_tokens: request.maxOutputTokens, system: request.system, messages: alternatingMessages(request.messages),
        ...(options.effort ? { output_config: { effort: options.effort } } : {}), ...(options.thinking ? { thinking: { type: options.thinking } } : {}) };
      const value = await requestJson({ endpoint: target, extraHeaders: options.headers, body, signal: request.signal, fetch: options.fetch,
        headers: { ...(key ? { "x-api-key": key } : { authorization: `Bearer ${token}` }), "anthropic-version": options.version ?? ANTHROPIC_API_VERSION } });
      return messagesResponse(value);
    } };
}
