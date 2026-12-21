import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { DecisionError } from "./errors.ts";
import type { DecisionModelIdentity, DecisionModelResponse } from "./decision-model.ts";

export interface DecisionFailure { code: string; message: string }
/** User-presentable notices about a decision. They never change the outcome; show them next to the result. */
export type DecisionWarning =
  | { code: "local-decision-model-slow"; message: string; modelId: string; latencyMs: number | null }
  | { code: "slow-decision"; message: string; modelId: string; latencyMs: number; thresholdMs: number };
const seconds = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
/**
 * The warning every local decision model carries: decisions will be slower than with a hosted small model. Pass the
 * measured latency once a call has run; call it without one to warn in settings before the first decision.
 */
export function localDecisionModelWarning(model: Pick<DecisionModelIdentity, "id" | "location">, latencyMs: number | null = null): DecisionWarning | null {
  if (model.location !== "local") return null;
  return { code: "local-decision-model-slow", modelId: model.id, latencyMs,
    message: `Decisions run on the local model "${model.id}". Local decision models are usually slower than small hosted ones, so each routed turn may wait longer before it starts.${latencyMs === null ? "" : ` This decision took ${seconds(latencyMs)}.`}` };
}
/** What is about to be sent, offered to the host before any request so it can check budget, approval or policy. */
export interface PlannedDecisionCall {
  purpose: "route" | "questions";
  provider: string; api: DecisionModelIdentity["api"]; modelId: string; location: DecisionModelIdentity["location"]; boundary: DecisionModelIdentity["boundary"];
  endpoint: string | null;
  /** Output bound in tokens, or null when the wire API cannot enforce one. */
  maxOutputTokens: number | null;
  timeoutMs: number;
  /** SHA-256 of the exact instructions and input, and the input size in bytes. */
  inputDigest: string; inputBytes: number;
}
/**
 * Cost and provenance of one decision model call, for the host to record. `usage: "unreported"` means the cost is
 * unknown, not zero: a timed-out or cancelled request may still have been served and charged.
 */
export interface DecisionCallRecord extends PlannedDecisionCall {
  startedAt: string; latencyMs: number;
  /** The model the provider says answered. */
  resolvedModel: string | null;
  inputTokens: number | null; outputTokens: number | null; usage: "reported" | "unreported";
  outcome: "ok" | "invalid" | "failed" | "timeout" | "cancelled";
  errorCode: string | null; outputDigest: string | null;
}
export interface DecisionHooks {
  /** Runs before the request. Throw to refuse the call: nothing is sent, nothing falls back. */
  admit?(call: PlannedDecisionCall): void | Promise<void>;
  /** Runs after every dispatched call, successful or not. If it throws, the decision is refused because its cost was not recorded. */
  record?(call: DecisionCallRecord): void | Promise<void>;
}
export interface CallCodes { result: string; usage: string; outputLimit: string; cancelled: string; timeout: string }
export interface CallOptions<T> {
  identity: DecisionModelIdentity; purpose: PlannedDecisionCall["purpose"]; input: string; maxOutputTokens: number | null; timeoutMs: number;
  signal: AbortSignal | undefined; hooks: DecisionHooks | undefined; requireUsage: boolean | undefined; slowAfterMs: number | undefined; codes: CallCodes;
  invoke(signal: AbortSignal): Promise<DecisionModelResponse>;
  /** Validate the reply text. Throw a DecisionError to mark the reply invalid. */
  check(text: string): T;
}
export type CallResult<T> =
  | { kind: "ok"; value: T; record: DecisionCallRecord; warnings: DecisionWarning[] }
  /** `recoverable` failures are ones a deterministic fallback may replace: the model was unavailable or its reply invalid. */
  | { kind: "failed" | "refused" | "cancelled"; error: DecisionFailure; record: DecisionCallRecord | null; warnings: DecisionWarning[]; recoverable: boolean };

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export const failure = (error: unknown, code: string): DecisionFailure => error instanceof DecisionError ? { code: error.code, message: error.message } :
  { code, message: `The decision could not be completed (${error instanceof Error ? error.message : "unknown error"}).` };
export function checkTimeout(timeoutMs: number): void {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw new DecisionError("decision_input", "The decision timeout must be a whole number of milliseconds between 1 and 600000.");
}
const count = (value: unknown): value is number | null => value === null || typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
/** A hand-written decision model is caller code, but its reply still crosses the trust boundary: refuse a malformed one. */
function checkedResponse(value: DecisionModelResponse): DecisionModelResponse {
  const reply: unknown = value;
  if (typeof reply !== "object" || reply === null || !("text" in reply) || typeof reply.text !== "string" || !("model" in reply) || reply.model !== null && typeof reply.model !== "string" ||
    !("finish" in reply) || !["stop", "length", "refusal", "other"].includes(reply.finish as string) || !("usage" in reply) || typeof reply.usage !== "object" || reply.usage === null ||
    !("inputTokens" in reply.usage) || !count(reply.usage.inputTokens) || !("outputTokens" in reply.usage) || !count(reply.usage.outputTokens)) {
    throw new DecisionError("decision_format", "The decision model returned a malformed response object. No advice was applied.", 502);
  }
  return value;
}
/** Dispatch one bounded, timed, cancellable decision call and account for it. Never retries and never throws for a failed call. */
export async function runCall<T>(options: CallOptions<T>): Promise<CallResult<T>> {
  const { identity, codes, timeoutMs, signal: parent } = options;
  const cancelled: DecisionFailure = { code: codes.cancelled, message: "The decision was cancelled. Provider completion and charges remain unconfirmed." };
  if (parent?.aborted) return { kind: "cancelled", error: { ...cancelled, message: "The decision was cancelled before any request was sent." }, record: null, warnings: [], recoverable: false };
  const planned: PlannedDecisionCall = { purpose: options.purpose, provider: identity.provider, api: identity.api, modelId: identity.id, location: identity.location,
    boundary: identity.boundary, endpoint: identity.endpoint, maxOutputTokens: options.maxOutputTokens, timeoutMs, inputDigest: digest(options.input), inputBytes: Buffer.byteLength(options.input) };
  try { await options.hooks?.admit?.(planned); }
  catch (error) { return { kind: "refused", error: failure(error, "decision_admission"), record: null, warnings: [], recoverable: false }; }
  if (parent?.aborted) return { kind: "cancelled", error: { ...cancelled, message: "The decision was cancelled before any request was sent." }, record: null, warnings: [], recoverable: false };

  const timeout = AbortSignal.timeout(timeoutMs), signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
  const startedAt = new Date().toISOString(), started = performance.now();
  let response: DecisionModelResponse | null = null, thrown: unknown = null;
  let stop!: () => void;
  const aborted = new Promise<never>((_, reject) => { stop = () => reject(signal.reason); if (signal.aborted) stop(); else signal.addEventListener("abort", stop, { once: true }); });
  // A custom function may ignore the signal, so the race, not the callee, guarantees the turn is released.
  const pending = Promise.resolve().then(() => options.invoke(signal));
  pending.catch(() => undefined);
  try { response = checkedResponse(await Promise.race([pending, aborted])); }
  catch (error) { thrown = error ?? new Error("The decision model call failed."); }
  finally { signal.removeEventListener("abort", stop); }
  const latencyMs = Math.round(performance.now() - started);

  let value: T | undefined, error: DecisionFailure | null = null, outcome: DecisionCallRecord["outcome"] = "ok", recoverable = true;
  const reported = response !== null && response.usage.inputTokens !== null && response.usage.outputTokens !== null;
  if (parent?.aborted) { outcome = "cancelled"; error = cancelled; recoverable = false; }
  else if (response === null && timeout.aborted) { outcome = "timeout"; error = { code: codes.timeout, message: `The decision model did not answer within ${timeoutMs} ms. Provider completion and charges remain unconfirmed.` }; }
  else if (response === null) { outcome = "failed"; error = failure(thrown, "decision_failed"); }
  else {
    try {
      if (response.finish !== "stop") throw new DecisionError(codes.result, `The decision model's reply was ${response.finish === "length" ? "cut off at its output bound" : response.finish === "refusal" ? "a refusal" : "not one complete tool-less answer"}. Nothing was authorized.`, 409);
      if ((options.requireUsage ?? identity.boundary === "network") && !reported) throw new DecisionError(codes.usage, "The decision model reported no token usage, so its cost is unknown. Nothing was authorized and no free usage was inferred.", 409);
      if (options.maxOutputTokens !== null && response.usage.outputTokens !== null && response.usage.outputTokens > options.maxOutputTokens) throw new DecisionError(codes.outputLimit, "The decision model exceeded its output bound. Reported usage was retained; nothing was authorized.", 409);
      value = options.check(response.text);
    } catch (invalid) {
      if (!(invalid instanceof DecisionError)) throw invalid;
      outcome = "invalid"; error = failure(invalid, codes.result);
    }
  }
  const record: DecisionCallRecord = { ...planned, startedAt, latencyMs, resolvedModel: response?.model ?? null,
    inputTokens: response?.usage.inputTokens ?? null, outputTokens: response?.usage.outputTokens ?? null, usage: reported ? "reported" : "unreported",
    outcome, errorCode: error?.code ?? null, outputDigest: response ? digest(response.text) : null };
  const warnings: DecisionWarning[] = [];
  const local = localDecisionModelWarning(identity, latencyMs);
  if (local) warnings.push(local);
  const thresholdMs = options.slowAfterMs ?? 5000;
  if (latencyMs >= thresholdMs) warnings.push({ code: "slow-decision", modelId: identity.id, latencyMs, thresholdMs, message: `This decision took ${seconds(latencyMs)}, longer than the ${seconds(thresholdMs)} expected of a small fast model.` });
  try { await options.hooks?.record?.(record); }
  catch (unrecorded) {
    return { kind: "refused", record, warnings, recoverable: false, error: { code: "decision_record",
      message: `The decision call could not be recorded, so its cost is unaccounted and nothing was authorized. Cause: ${failure(unrecorded, "decision_record").message}` } };
  }
  if (error) return { kind: outcome === "cancelled" ? "cancelled" : "failed", error, record, warnings, recoverable };
  return { kind: "ok", value: value as T, record, warnings };
}
