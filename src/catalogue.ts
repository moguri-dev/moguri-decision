import { DecisionError } from "./errors.ts";
import { anthropicMessagesModel, type AnthropicMessagesOptions } from "./adapters/anthropic.ts";
import { openAICompatibleModel, type OpenAICompatibleOptions } from "./adapters/openai-compatible.ts";
import type { DecisionModel, DecisionModelApi } from "./decision-model.ts";
import type { Secret } from "./http.ts";

/** The day every catalogue entry was last checked against its `source`. Entries go stale; override them freely. */
export const DECISION_MODEL_CATALOGUE_DATE = "2026-12-21";
export interface DecisionModelCatalogueEntry {
  /** Model ID exactly as the provider documents it. */
  id: string; name: string;
  /** AI lab ID, matching `MODEL_LABS` where the lab is listed there. */
  lab: string;
  hosting: "hosted" | "self-hosted";
  /** Wire APIs this package can reach the model through, preferred first. */
  apis: DecisionModelApi[];
  baseUrl: string;
  /** Official page the ID and endpoint were confirmed against. */
  source: string;
  /** Request settings that suit a small bounded decision call on this model. */
  request?: { thinking?: AnthropicMessagesOptions["thinking"]; effort?: AnthropicMessagesOptions["effort"] };
  note?: string;
}
/**
 * Known small fast models, confirmed against official provider pages on `DECISION_MODEL_CATALOGUE_DATE`. It is a
 * convenience list, not a limit: any model ID works with the adapters directly.
 */
export const DECISION_MODEL_CATALOGUE: readonly DecisionModelCatalogueEntry[] = [
  { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", lab: "anthropic", hosting: "hosted", apis: ["anthropic-messages"], baseUrl: "https://api.anthropic.com",
    source: "https://platform.claude.com/docs/en/models/overview", request: { thinking: "disabled" },
    note: "Thinking is on by default and spends output tokens, so the catalogue turns it off for small decision bounds." },
  { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", lab: "anthropic", hosting: "hosted", apis: ["anthropic-messages"], baseUrl: "https://api.anthropic.com",
    source: "https://platform.claude.com/docs/en/models/haiku-4-5/overview", note: "Legacy model. It rejects the effort field, so none is sent." },
  { id: "gpt-6-luna", name: "GPT-6 Luna", lab: "openai", hosting: "hosted", apis: ["responses", "chat-completions", "openai-decisions"], baseUrl: "https://api.openai.com/v1",
    source: "https://developers.openai.com/api/docs/models", note: "Also the only model the OpenAI Decisions API accepts; use openAIDecisionsProvider for typed questions." },
  { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash-Lite", lab: "google", hosting: "hosted", apis: ["chat-completions"], baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    source: "https://aistudio.google.com/docs/models", note: "Reached through Gemini's OpenAI-compatible endpoint (https://aistudio.google.com/docs/openai)." },
  { id: "jev-1.16.0", name: "Jev 1.16.0", lab: "typesafe", hosting: "hosted", apis: ["system-one"], baseUrl: "https://api.typesafe.ai",
    source: "https://docs.typesafe.ai/models", note: "Typed questions only, through systemOneProvider. The API has no output-token limit." },
  { id: "jev-1.14.0", name: "Jev 1.14.0", lab: "typesafe", hosting: "hosted", apis: ["system-one"], baseUrl: "https://api.typesafe.ai",
    source: "https://docs.typesafe.ai/models", note: "Typed questions only, through systemOneProvider. The API has no output-token limit." },
];
export interface DecisionRuntime {
  id: string; name: string;
  apis: DecisionModelApi[];
  /** Default base URL from the runtime's own documentation, or null when the documentation read did not state one. */
  baseUrl: string | null;
  source: string; note: string;
}
/**
 * Local and self-hosted runtimes that serve whichever model the user loaded. No model IDs are listed for them: pass
 * the ID the runtime reports. A model on a loopback URL is always reported with the local-speed warning.
 */
export const DECISION_RUNTIMES: readonly DecisionRuntime[] = [
  { id: "ollama", name: "Ollama", apis: ["chat-completions", "responses"], baseUrl: "http://localhost:11434/v1", source: "https://docs.ollama.com/api/openai-compatibility",
    note: "No API key is needed locally. The Responses route is stateless only." },
  { id: "lm-studio", name: "LM Studio", apis: ["chat-completions", "responses"], baseUrl: "http://localhost:1234/v1", source: "https://lmstudio.ai/docs/developer/openai-compat",
    note: "Start the local server in LM Studio first." },
  { id: "llama-cpp", name: "llama.cpp server", apis: ["chat-completions", "responses"], baseUrl: null, source: "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md",
    note: "Listens on 127.0.0.1:9931 by default and documents OpenAI-compatible chat completions and responses routes. Set baseUrl to the route prefix your build serves." },
  { id: "laya", name: "Laya", apis: ["system-one"], baseUrl: null, source: "https://github.com/NandhaKishorM/laya",
    note: "Open-source System One compatible server for typed questions. Models are named english, multilingual and typed-decisions; laya-serve listens on port 8000." },
];
/** The bundled catalogue with the caller's entries replacing or extending it by ID, and any `remove` IDs dropped. */
export function decisionModelCatalogue(overrides: readonly DecisionModelCatalogueEntry[] = [], remove: readonly string[] = []): DecisionModelCatalogueEntry[] {
  const entries = new Map(DECISION_MODEL_CATALOGUE.map((entry) => [entry.id, entry]));
  for (const entry of overrides) entries.set(entry.id, entry);
  for (const id of remove) entries.delete(id);
  return [...entries.values()].map((entry) => structuredClone(entry));
}
export interface CatalogueModelOptions {
  apiKey: Secret;
  /** Pick one of the entry's text APIs. Defaults to its first text API. */
  api?: "anthropic-messages" | "responses" | "chat-completions";
  /** Search this catalogue instead of the bundled one, for example the result of `decisionModelCatalogue(overrides)`. */
  catalogue?: readonly DecisionModelCatalogueEntry[];
  fetch?: typeof fetch;
}
/** Build a text decision model for a catalogue ID. Typed-only entries need `systemOneProvider` or `openAIDecisionsProvider`. */
export function catalogueDecisionModel(id: string, options: CatalogueModelOptions): DecisionModel {
  const entry = (options.catalogue ?? DECISION_MODEL_CATALOGUE).find((candidate) => candidate.id === id);
  if (!entry) throw new DecisionError("decision_model", `"${id}" is not in the decision model catalogue. Call an adapter directly with its base URL, or add a catalogue entry.`, 404);
  const text = (api: DecisionModelApi): api is NonNullable<CatalogueModelOptions["api"]> => api === "anthropic-messages" || api === "responses" || api === "chat-completions";
  const api = options.api ?? entry.apis.find(text);
  if (!api || !entry.apis.includes(api)) throw new DecisionError("decision_model", `"${id}" is not reachable through ${options.api ?? "a text API"} in this catalogue. No other API was substituted.`, 409);
  if (api === "anthropic-messages") return anthropicMessagesModel({ model: entry.id, apiKey: options.apiKey, baseUrl: entry.baseUrl, fetch: options.fetch, ...entry.request });
  const compatible: OpenAICompatibleOptions = { model: entry.id, apiKey: options.apiKey, baseUrl: entry.baseUrl, api, provider: entry.lab, fetch: options.fetch };
  return openAICompatibleModel(compatible);
}
