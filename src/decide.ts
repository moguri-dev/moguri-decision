import { Value } from "typebox/value";
import { DecisionError } from "./errors.ts";
import { checkTimeout, failure, runCall, type CallResult, type DecisionCallRecord, type DecisionFailure, type DecisionHooks, type DecisionWarning } from "./calls.ts";
import { AutomaticKupoSettingsSchema, SingleKupoSettingsSchema, kupoPlanModelIds, type AutomaticKupoSettings, type AutomaticRoutingPlan, type RoutingPlan, type RoutingSnapshot, type SingleKupoSettings } from "./contract.ts";
import type { DecisionMessage, DecisionModel } from "./decision-model.ts";
import { isLoopbackModel, type Bounded, type DecisionEnvironment, type DecisionModelInfo, type ThinkingEffort } from "./models.ts";
import { kupoCategoryRank, type ConcreteKupoMode, type KupoMode } from "./modes.ts";
import type { KupoConstraints } from "./policy.ts";
import { automaticPlan, automaticPool, AUTOMATIC_ROUTER_PROMPT, kupoCandidates, parseRouterOutput, ROUTER_PROMPT, routerInput, routerOutputTokens, soleModelPlan } from "./routing.ts";
import { decisionAdvice, decisionState } from "./typed.ts";
import { DecisionQuestionsSchema, defaultDecisionProviderSettings, type CheckedDecisionAdvice, type DecisionProviderSettings, type DecisionQuestions } from "./typed-contract.ts";
import type { TypedDecisionProvider } from "./typed-providers.ts";

/**
 * A deterministic Single plan chosen without the decision model, after it was unavailable or returned an invalid
 * plan. It names a model the same policy already qualified and carries the failure that caused it.
 */
export interface FallbackPlan {
  pattern: "single"; modelId: string; basis: "fallback"; complexity: null; confidence: null; reason: string;
  cause: DecisionFailure; efforts?: Record<string, ThinkingEffort | "provider">; mode?: ConcreteKupoMode;
}
export interface DecideRouteOptions<M extends DecisionModelInfo> {
  /** Kupo policy: automatic (`workflow: "auto"`) or legacy Single (`workflow: "single"`) settings. */
  settings: AutomaticKupoSettings | SingleKupoSettings;
  /** Every model the host could run. The policy filters them; the decision model only chooses among the survivors. */
  models: M[];
  /** The small fast model that classifies the task. It is never a solver and needs no entry in `models`. */
  decisionModel: DecisionModel;
  /** The task or its history, as untrusted data. The routing context is appended as the final user message. */
  task: string | DecisionMessage[];
  env?: DecisionEnvironment;
  /** Routing preference for automatic settings. Omit it only for the legacy mode-less behavior. */
  mode?: KupoMode;
  /** Estimated solver input in tokens, used to drop candidates the task does not fit. */
  estimatedTokens?: number;
  constraints?: Omit<KupoConstraints, "mode" | "externalClassifier">;
  /** Wall-clock limit for the decision call in milliseconds. Defaults to 15000. */
  timeoutMs?: number;
  /** Output bound in tokens. Defaults to 512 for automatic and 128 for Single plans. */
  maxOutputTokens?: number;
  /** Cancels the decision. A cancelled decision never falls back. */
  signal?: AbortSignal;
  /**
   * `refuse` (default) returns no plan when the decision model is unavailable or its plan is invalid. `fallback`
   * returns a deterministic `FallbackPlan` instead, visibly marked, without calling any other model.
   */
  onFailure?: "refuse" | "fallback";
  /** With `onFailure: "fallback"`, the exact candidate to fall back to. It is refused, not replaced, if the policy rejects it. */
  fallbackModelId?: string;
  /** Refuse a reply that reports no token usage. Defaults to true for network endpoints and false for loopback ones. */
  requireUsage?: boolean;
  /** Latency in milliseconds from which a `slow-decision` warning is added. Defaults to 5000. */
  slowAfterMs?: number;
  /** Largest task plus routing context sent to the decision model, in bytes. Defaults to 1 MiB. */
  maxInputBytes?: number;
  hooks?: DecisionHooks;
}
export interface RouteDecision<M extends DecisionModelInfo = DecisionModelInfo> {
  /**
   * `decided`: a validated plan from the decision model, or the sole eligible model without any call.
   * `fallback`: a deterministic plan after a failed decision. `refused`: no plan. `cancelled`: the caller aborted.
   */
  status: "decided" | "fallback" | "refused" | "cancelled";
  plan: RoutingPlan | FallbackPlan | null;
  /** The plan's models in role order, drafter or solver first, as the host's own objects. */
  models: Bounded<M>[];
  /** The eligibility the plan was validated against. Check it is still current before dispatching a solver. */
  snapshot: RoutingSnapshot | null;
  error: DecisionFailure | null;
  /** Measured wall-clock time of the decision call in milliseconds; 0 when no call was made. */
  latencyMs: number;
  warnings: DecisionWarning[];
  /** Every dispatched call with its cost and provenance. The host records these even when the decision failed. */
  calls: DecisionCallRecord[];
}
interface Prepared<M extends DecisionModelInfo> { candidates: Bounded<M>[]; snapshot: RoutingSnapshot; input: string; system: string }

function prepare<M extends DecisionModelInfo>(options: DecideRouteOptions<M>): Prepared<M> {
  const { settings, models, mode } = options, env = options.env ?? "Local";
  if (settings.workflow === "auto") {
    if (!Value.Check(AutomaticKupoSettingsSchema, settings)) throw new DecisionError("routing_policy", "The automatic Kupo settings are invalid. Nothing was run.", 409);
    const pool = automaticPool(settings, models, env, options.estimatedTokens ?? 0, { ...options.constraints, ...(mode ? { mode } : {}), externalClassifier: true });
    return { candidates: pool.candidates, input: routerInput(pool.candidates, { policy: settings, pool, mode }), system: AUTOMATIC_ROUTER_PROMPT,
      snapshot: { policy: structuredClone(settings), candidateModelIds: pool.candidates.map((model) => model.id), modelSnapshots: pool.candidates, capabilities: pool.capabilities,
        critiquePairs: pool.critiquePairs, cascadePairs: pool.cascadePairs, ...(mode ? { mode, council: pool.council, longTask: pool.longTask } : {}) } };
  }
  if (!Value.Check(SingleKupoSettingsSchema, settings)) throw new DecisionError("routing_policy", "The Single Kupo settings are invalid. Nothing was run.", 409);
  const candidates = kupoCandidates(settings, models, env, options.estimatedTokens ?? 0, options.constraints);
  return { candidates, input: routerInput(candidates), system: ROUTER_PROMPT, snapshot: { policy: structuredClone(settings), candidateModelIds: candidates.map((model) => model.id) } };
}
export const isFallbackPlan = (plan: RoutingPlan | FallbackPlan): plan is FallbackPlan => "basis" in plan && plan.basis === "fallback";
const planModels = <M extends DecisionModelInfo>(plan: RoutingPlan | FallbackPlan, candidates: Bounded<M>[]): Bounded<M>[] =>
  (isFallbackPlan(plan) ? [plan.modelId] : kupoPlanModelIds(plan)).flatMap((id) => candidates.filter((model) => model.id === id));
/**
 * The deterministic plan used when the decision model cannot decide: one visible Single run on a candidate the policy
 * already qualified. Automatic candidates are validated exactly like a classifier plan, so a fallback can never run a
 * model, effort or mode the classifier would have been refused. Throws `routing_fallback` when nothing qualifies.
 */
export function fallbackRoute(snapshot: RoutingSnapshot, cause: DecisionFailure, fallbackModelId?: string): FallbackPlan {
  const capability = (id: string) => snapshot.capabilities?.find((entry) => entry.modelId === id);
  const local = (id: string) => { const model = snapshot.modelSnapshots?.find((entry) => entry.id === id); return model && isLoopbackModel(model) ? 0 : 1; };
  const rank = (id: string) => { const category = capability(id)?.modelClass?.category; return category ? kupoCategoryRank(category) : Number.MAX_SAFE_INTEGER; };
  const price = (id: string) => capability(id)?.modelClass?.outputUsdPerMillion ?? Number.MAX_SAFE_INTEGER;
  if (fallbackModelId !== undefined && !snapshot.candidateModelIds.includes(fallbackModelId)) throw new DecisionError("routing_fallback", "The configured fallback model is not eligible for this request. No other model was substituted.", 409);
  const order = fallbackModelId !== undefined ? [fallbackModelId] :
    [...snapshot.candidateModelIds].sort((a, b) => local(a) - local(b) || rank(a) - rank(b) || price(a) - price(b) || a.localeCompare(b));
  for (const modelId of order) {
    const reason = `The decision model could not decide (${cause.code}), so the policy's deterministic fallback runs this eligible model directly.`;
    if (snapshot.policy.workflow !== "auto") return { pattern: "single", modelId, basis: "fallback", complexity: null, confidence: null, reason, cause };
    let checked: AutomaticRoutingPlan;
    try { checked = automaticPlan({ pattern: "single", modelId, complexity: "moderate", taskKind: "substantive", confidence: 1, reason }, snapshot); }
    catch (error) { if (!(error instanceof DecisionError)) throw error; continue; }
    return { pattern: "single", modelId, basis: "fallback", complexity: null, confidence: null, reason, cause,
      ...(checked.efforts ? { efforts: checked.efforts } : {}), ...(checked.mode ? { mode: checked.mode } : {}) };
  }
  throw new DecisionError("routing_fallback", fallbackModelId !== undefined ? "The configured fallback model does not satisfy this request's policy. No other model was substituted." :
    "No eligible model satisfies this request's policy for a deterministic fallback. Nothing was run.", 409);
}
const ROUTE_CODES = { result: "routing_result", usage: "routing_usage", outputLimit: "routing_output_limit", cancelled: "routing_cancelled", timeout: "routing_timeout" };
const DECISION_CODES = { result: "decision_format", usage: "decision_usage", outputLimit: "decision_output_limit", cancelled: "decision_cancelled", timeout: "decision_timeout" };
const calls = (result: CallResult<unknown>) => result.record ? [result.record] : [];

/**
 * Choose how Kupo answers one request: build the eligible pool, let the caller's small fast model pick a workflow and
 * models, and validate its plan as untrusted advice. Policy, privacy and budget failures are returned, not thrown,
 * and a slow or failed decision is bounded by the timeout and the caller's signal.
 */
export async function decideRoute<M extends DecisionModelInfo>(options: DecideRouteOptions<M>): Promise<RouteDecision<M>> {
  const timeoutMs = options.timeoutMs ?? 15_000, model = options.decisionModel;
  checkTimeout(timeoutMs);
  const none = { plan: null, models: [], snapshot: null, latencyMs: 0, warnings: [], calls: [] };
  let prepared: Prepared<M>;
  try { prepared = prepare(options); }
  catch (error) { if (!(error instanceof DecisionError)) throw error; return { ...none, status: "refused", error: failure(error, "routing_policy") }; }
  const { candidates, snapshot } = prepared;
  if (candidates.length === 1) {
    const plan = soleModelPlan(candidates[0]!.id);
    return { ...none, status: "decided", plan, models: planModels(plan, candidates), snapshot, error: null };
  }
  const refused = (code: string, message: string): RouteDecision<M> => ({ ...none, snapshot, status: "refused", error: { code, message } });
  if (model.boundary !== "loopback" && !options.settings.allowHosted) return refused("routing_privacy", "The decision model is on a network endpoint and this policy does not allow hosted data. The task was not sent and no other model was tried.");
  const maxOutputTokens = options.maxOutputTokens ?? routerOutputTokens(options.settings.workflow);
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1) throw new DecisionError("decision_input", "The decision output bound must be a positive whole number of tokens.");
  const messages: DecisionMessage[] = [...typeof options.task === "string" ? [{ role: "user" as const, content: options.task }] : options.task, { role: "user", content: prepared.input }];
  const input = JSON.stringify({ system: prepared.system, messages });
  if (Buffer.byteLength(input) > (options.maxInputBytes ?? 1024 * 1024)) return refused("routing_context", "The task and routing context exceed the decision model's input bound. Compact the task; nothing was sent or truncated.");
  const result = await runCall({ identity: model, purpose: "route", input, maxOutputTokens, timeoutMs, signal: options.signal, hooks: options.hooks,
    requireUsage: options.requireUsage, slowAfterMs: options.slowAfterMs, codes: ROUTE_CODES,
    invoke: (signal) => model.complete({ system: prepared.system, messages, maxOutputTokens, signal }),
    check: (text) => parseRouterOutput(text, snapshot) });
  const base = { snapshot, latencyMs: result.record?.latencyMs ?? 0, warnings: result.warnings, calls: calls(result) };
  if (result.kind === "ok") return { ...base, status: "decided", plan: result.value, models: planModels(result.value, candidates), error: null };
  if (result.kind === "failed" && result.recoverable && options.onFailure === "fallback") {
    try {
      const plan = fallbackRoute(snapshot, result.error, options.fallbackModelId);
      return { ...base, status: "fallback", plan, models: planModels(plan, candidates), error: result.error };
    } catch (error) {
      if (!(error instanceof DecisionError)) throw error;
      return { ...base, status: "refused", plan: null, models: [], error: failure(error, "routing_fallback") };
    }
  }
  return { ...base, status: result.kind === "cancelled" ? "cancelled" : "refused", plan: null, models: [], error: result.error };
}

export interface DecideQuestionsOptions {
  provider: TypedDecisionProvider;
  /** The original decision state. It is serialized losslessly or refused; it is never truncated. */
  state: unknown;
  questions: DecisionQuestions;
  settings?: Partial<Pick<DecisionProviderSettings, "allowHosted" | "outputTokens" | "timeoutMs" | "minimumConfidence" | "minimumProbability">>;
  /** Refuse providers whose wire API cannot bound output tokens. Defaults to true; set false only without a finite token budget. */
  requireOutputBound?: boolean;
  requireUsage?: boolean; slowAfterMs?: number;
  signal?: AbortSignal; hooks?: DecisionHooks;
}
export interface QuestionsDecision {
  /** `advised`: validated advice, eligible or not. `refused`: no advice. `cancelled`: the caller aborted. There is no fallback. */
  status: "advised" | "refused" | "cancelled";
  advice: CheckedDecisionAdvice | null;
  error: DecisionFailure | null;
  latencyMs: number; warnings: DecisionWarning[]; calls: DecisionCallRecord[];
}
/**
 * Ask a decision provider named typed questions and validate its advice. Advice never answers for the user: on any
 * failure there is no fallback and the human interaction simply stays pending.
 */
export async function decideQuestions(options: DecideQuestionsOptions): Promise<QuestionsDecision> {
  const settings = { ...defaultDecisionProviderSettings(), ...options.settings }, { provider, questions } = options;
  checkTimeout(settings.timeoutMs);
  const refused = (error: DecisionFailure): QuestionsDecision => ({ status: "refused", advice: null, error, latencyMs: 0, warnings: [], calls: [] });
  let state: string;
  try {
    if (!Value.Check(DecisionQuestionsSchema, questions)) throw new DecisionError("decision_input", "The questions do not match the typed decision contract. No request was sent.", 409);
    state = decisionState(options.state);
  } catch (error) { if (!(error instanceof DecisionError)) throw error; return refused(failure(error, "decision_input")); }
  if (provider.boundary !== "loopback" && !settings.allowHosted) return refused({ code: "decision_privacy", message: "Hosted/network decision inputs need separate explicit approval. A local provider label is not a loopback boundary." });
  if (!provider.outputBounded && (options.requireOutputBound ?? true)) return refused({ code: "decision_output_limit", message: "This decision API has no enforceable output-token limit, so finite token admission is not qualified. Set requireOutputBound to false only without a finite token budget." });
  const result = await runCall({ identity: provider, purpose: "questions", input: JSON.stringify({ state, questions }), maxOutputTokens: provider.outputBounded ? settings.outputTokens : null,
    timeoutMs: settings.timeoutMs, signal: options.signal, hooks: options.hooks, requireUsage: options.requireUsage, slowAfterMs: options.slowAfterMs, codes: DECISION_CODES,
    invoke: (signal) => provider.decide({ state, questions, maxOutputTokens: settings.outputTokens, signal }),
    check: (text) => decisionAdvice(text, questions, settings.minimumConfidence, settings.minimumProbability) });
  const base = { latencyMs: result.record?.latencyMs ?? 0, warnings: result.warnings, calls: calls(result) };
  return result.kind === "ok" ? { ...base, status: "advised", advice: result.value, error: null } :
    { ...base, status: result.kind === "cancelled" ? "cancelled" : "refused", advice: null, error: result.error };
}
