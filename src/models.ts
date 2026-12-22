import { Type, type Static } from "typebox";
import { DecisionError } from "./errors.ts";

/** Where a turn runs. A model must declare an environment to be eligible for it; undeclared models are Local only. */
export type DecisionEnvironment = "Local" | "Sandbox" | "Remote";
export const ThinkingEffortSchema = Type.Union([
  Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"), Type.Literal("medium"),
  Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max"),
]);
export type ThinkingEffort = Static<typeof ThinkingEffortSchema>;
/**
 * What the policy needs to know about a model the host could run. It is a structural subset of a host's own model
 * record: pass richer objects and the generic functions hand the same objects back.
 */
export interface DecisionModelInfo {
  id: string; name: string; contextWindow: number; supportedContextWindows?: number[]; imageInput: boolean; toolInput?: boolean;
  thinkingLevels?: ThinkingEffort[]; kupoThinkingLevels?: ThinkingEffort[]; kupoThinkingMinimumOutput?: Partial<Record<ThinkingEffort, number>>;
  providerId?: string; source?: string; apiModelId?: string; maxTokens?: number; environments?: DecisionEnvironment[];
  synthetic?: boolean; endpointBoundary?: "loopback" | "network";
}
/** A model with a known positive output bound. */
export type Bounded<M extends DecisionModelInfo = DecisionModelInfo> = M & { maxTokens: number };

export const MIN_WORKING_CONTEXT = 8192;
export interface ModelWindowCapability { contextWindow: number; supportedContextWindows?: readonly number[] }
export interface ModelContextWindows { source: "maximum-and-half" | "provider"; values: number[] }
export function modelContextWindows(model: ModelWindowCapability): ModelContextWindows {
  if (!Number.isSafeInteger(model.contextWindow) || model.contextWindow < 1 || model.contextWindow > 10_000_000) throw new DecisionError("model_context", "The model's context window maximum is invalid.");
  const declared = model.supportedContextWindows;
  if (declared !== undefined && (!Array.isArray(declared) || !declared.length || declared.length > 32 ||
    declared.some((value) => !Number.isSafeInteger(value) || value < 1 || value > model.contextWindow))) {
    throw new DecisionError("model_context", "The provider-declared working windows are invalid. No extra window was inferred.");
  }
  const values = declared ?? [model.contextWindow, Math.floor(model.contextWindow / 2)];
  return { source: declared ? "provider" : "maximum-and-half", values: [...new Set(values)].filter((value) => value >= MIN_WORKING_CONTEXT).sort((a, b) => b - a) };
}
export function supportsModelContextWindow(model: ModelWindowCapability, value: number): boolean {
  const windows = modelContextWindows(model);
  return Number.isSafeInteger(value) && value >= MIN_WORKING_CONTEXT && value <= model.contextWindow &&
    (windows.source !== "provider" || windows.values.includes(value));
}
export const ModelOptionsSchema = Type.Object({
  contextWindow: Type.Optional(Type.Integer({ minimum: 8192, maximum: 10_000_000 })),
  thinkingEffort: Type.Optional(ThinkingEffortSchema),
}, { additionalProperties: false });
export type ModelOptions = Static<typeof ModelOptionsSchema>;
export function validateModelOptions(model: (ModelWindowCapability & Pick<DecisionModelInfo, "thinkingLevels">) | undefined, options: ModelOptions | undefined): void {
  if (!options) return;
  if (!model) throw new DecisionError("model_options", "Choose an available model before configuring its context or thinking.");
  if (options.contextWindow !== undefined && options.contextWindow > model.contextWindow) throw new DecisionError("model_context", "The working context cannot exceed the selected model's supported maximum.");
  if (options.contextWindow !== undefined && !supportsModelContextWindow(model, options.contextWindow)) throw new DecisionError("model_context", "This working window is not supported by the selected model. Use a whole-token ceiling within its allowed range or an actual provider-declared window; saved settings and history were preserved.", 409);
  if (options.thinkingEffort !== undefined && !model.thinkingLevels?.includes(options.thinkingEffort)) throw new DecisionError("model_thinking", "This thinking effort is not supported by the selected model's actual transport. No fallback was applied.");
}
/** External agent harnesses run their own model calls and tools, so they are never routing, classifier or helper models. */
export const AGENT_HARNESSES = ["claude-agent", "codex-agent", "antigravity-agent", "gemini-agent"] as const;
export type AgentHarness = typeof AGENT_HARNESSES[number];
export const agentHarnessOf = (modelId: string | null | undefined): AgentHarness | null =>
  AGENT_HARNESSES.find((harness) => modelId?.startsWith(`${harness}.`)) ?? null;
export const isAgentHarnessModel = (model: { id: string; source?: string } | null | undefined): boolean =>
  Boolean(model && ((AGENT_HARNESSES as readonly string[]).includes(model.source ?? "") || agentHarnessOf(model.id)));
/** A model on the execution host's own loopback endpoint: no API fee and no data leaves the machine. */
export const isLoopbackModel = (model: Pick<DecisionModelInfo, "source" | "endpointBoundary">): boolean =>
  model.source === "local" && model.endpointBoundary === "loopback";
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
/**
 * Whether a base URL stays on this machine. Only an exact loopback host counts: a provider label, a LAN address or a
 * `.local` name is still a network destination for privacy.
 */
export function endpointBoundary(value: string | URL): "loopback" | "network" {
  let url: URL;
  try { url = new URL(value); }
  catch (error) { if (!(error instanceof TypeError)) throw error; throw new DecisionError("decision_input", "Use a valid http or https endpoint URL."); }
  return loopbackHosts.has(url.hostname) ? "loopback" : "network";
}
