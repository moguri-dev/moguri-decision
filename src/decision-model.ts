import { DecisionError } from "./errors.ts";

export type DecisionModelApi = "chat-completions" | "responses" | "anthropic-messages" | "system-one" | "openai-decisions" | "custom";
/** Where the model runs. `local` models are reported with a typed warning that decisions will be slower. */
export type DecisionModelLocation = "local" | "hosted";
/** Where the request travels. Only `loopback` keeps task data on this machine; it is derived from the URL, never from a label. */
export type DecisionModelBoundary = "loopback" | "network";
export interface DecisionMessage { role: "user" | "assistant"; content: string }
export interface DecisionModelRequest {
  system: string; messages: DecisionMessage[];
  /** Hard output bound in tokens. Adapters send it on the wire; it is never raised or dropped. */
  maxOutputTokens: number;
  signal: AbortSignal;
}
/** Token counts the provider reported, or null when it reported none. Unreported usage is never treated as free. */
export interface DecisionModelUsage { inputTokens: number | null; outputTokens: number | null }
export interface DecisionModelResponse {
  text: string;
  /** The model the provider says answered, which may be a dated or versioned ID behind an alias. */
  model: string | null;
  usage: DecisionModelUsage;
  /** `stop` is the only finish a decision accepts: a cut-off, refused or tool-calling reply is never parsed. */
  finish: "stop" | "length" | "refusal" | "other";
}
export interface DecisionModelIdentity {
  /** The model ID sent on the wire. */
  id: string;
  /** A short provider label for records, such as `openai`, `anthropic` or `ollama`. */
  provider: string;
  api: DecisionModelApi; location: DecisionModelLocation; boundary: DecisionModelBoundary;
  /** Origin and path of the endpoint, without query or credentials; null for a custom function. */
  endpoint: string | null;
}
/** Any small fast model that can answer one bounded text request. Adapters and custom functions all implement this. */
export interface DecisionModel extends DecisionModelIdentity {
  complete(request: DecisionModelRequest): Promise<DecisionModelResponse>;
}
export interface CustomDecisionModelOptions {
  id: string; provider: string;
  /** Defaults to `hosted`: say `local` only for a model that runs on the user's own hardware. */
  location?: DecisionModelLocation;
  /** Defaults to `network`: say `loopback` only when no task data leaves this machine. */
  boundary?: DecisionModelBoundary;
  /** Return the reply text, or a full response when the caller can report the model, usage and finish reason. */
  complete(request: DecisionModelRequest): Promise<string | DecisionModelResponse>;
}
/** Wrap any async function as a decision model, for example an official provider SDK call or an in-process model. */
export function customDecisionModel(options: CustomDecisionModelOptions): DecisionModel {
  if (!options.id.trim() || !options.provider.trim()) throw new DecisionError("decision_input", "A custom decision model needs an id and a provider label.");
  return { id: options.id, provider: options.provider, api: "custom", location: options.location ?? "hosted", boundary: options.boundary ?? "network", endpoint: null,
    async complete(request) {
      const result = await options.complete(request);
      return typeof result === "string" ? { text: result, model: null, usage: { inputTokens: null, outputTokens: null }, finish: "stop" } : result;
    } };
}
/** Join consecutive turns from the same role so every provider sees strictly alternating messages. */
export function alternatingMessages(messages: DecisionMessage[]): DecisionMessage[] {
  const result: DecisionMessage[] = [];
  for (const message of messages) {
    const last = result.at(-1);
    if (last && last.role === message.role) last.content = `${last.content}\n\n${message.content}`;
    else result.push({ role: message.role, content: message.content });
  }
  return result;
}
