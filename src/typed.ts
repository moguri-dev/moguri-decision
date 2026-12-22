import { Value } from "typebox/value";
import { DecisionError } from "./errors.ts";
import { modelContextWindows, type DecisionEnvironment, type DecisionModelInfo } from "./models.ts";
import { DecisionAdviceSchema, DecisionQuestionsSchema, type CheckedDecisionAdvice, type DecisionProviderSettings, type DecisionQuestions } from "./typed-contract.ts";

const sameKeys = (first: object, second: object) => Object.keys(first).length === Object.keys(second).length && Object.keys(first).every((key) => Object.hasOwn(second, key));
/** Serialize decision state losslessly within 64 KiB, or refuse: nothing is truncated, normalized or sent in part. */
export function decisionState(value: unknown): string {
  const text = JSON.stringify(value, (key: string, value: unknown) => {
    if (!key.isWellFormed() || typeof value === "string" && !value.isWellFormed()) throw new DecisionError("decision_input", "Original decision state/keys contain invalid Unicode. JSON escaping cannot disguise normalization or truncation; the human interaction remains pending.", 409);
    return value;
  });
  if (text === undefined || Buffer.byteLength(text) > 65536) throw new DecisionError("decision_input", "The complete original decision state exceeds lossless 64 KiB. No prefix, truncation or automatic answer was sent; the human interaction remains pending.", 409);
  return text;
}
/**
 * Validate a decision model's raw reply against the exact questions asked. The reply is untrusted: it must be bounded,
 * exact JSON, answer every question with its declared type, keep every original alternative and add no other field.
 */
export function decisionAdvice(text: string, questions: DecisionQuestions, minimumConfidence: number, minimumProbability: number): CheckedDecisionAdvice {
  if (!text.isWellFormed() || Buffer.byteLength(text) > 16384 || !Value.Check(DecisionQuestionsSchema, questions) ||
    ![minimumConfidence, minimumProbability].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) throw new DecisionError("decision_format", "Decision input/output exceeds the exact bounded typed contract. No approval or answer was supplied.", 409);
  let value: unknown;
  try { value = JSON.parse(text); } catch (error) { if (error instanceof SyntaxError) throw new DecisionError("decision_format", "Decision result is not the exact JSON contract. No repair, fallback or permission.", 409); throw error; }
  if (!Value.Check(DecisionAdviceSchema, value) || !sameKeys(value.answers, questions)) throw new DecisionError("decision_format", "Decision result violates the named answer schema/contract or adds authority fields. No approval or user answer.", 409);
  let eligible = true;
  for (const [name, question] of Object.entries(questions)) {
    const answer = value.answers[name];
    if (!answer || answer.type !== question.type) throw new DecisionError("decision_format", "Each original named question needs exactly its declared result type.", 409);
    if (question.type === "noul") { eligible = false; continue; }
    if (answer.type === "noul") throw new DecisionError("decision_format", "A predicate cannot replace a named choice or score.", 409);
    const expected = question.type === "choice" ? question.criteria : Object.fromEntries(question.criteria.map((label, index) => [String(index), label]));
    if (!sameKeys(answer.probabilities, expected) || Math.abs(Object.values(answer.probabilities).reduce((sum, value) => sum + value, 0) - 1) > 0.001) throw new DecisionError("decision_format", "Decision alternatives/probability distribution changed or does not sum to one.", 409);
    if (question.type === "choice" && answer.type === "choice") {
      const selected = answer.probabilities[answer.choice];
      if (selected === undefined || !Object.hasOwn(expected, answer.choice) || Object.values(answer.probabilities).some((value) => value > selected + 0.001)) throw new DecisionError("decision_format", "Decision selected a foreign/nonmatching original choice distribution.", 409);
      eligible &&= answer.confidence >= minimumConfidence && selected >= minimumProbability;
    } else if (question.type === "score" && answer.type === "score") {
      const mean = Object.entries(answer.probabilities).reduce((sum, [key, probability]) => sum + Number(key) * probability, 0);
      if (!sameKeys(answer.legend, expected) || question.criteria.some((label, index) => answer.legend[String(index)] !== label) ||
        answer.score > question.criteria.length - 1 || Math.abs(answer.score - mean) > 0.001) throw new DecisionError("decision_format", "Decision score/legend disagrees with the original zero-based weighted rubric.", 409);
      eligible = false;
    } else throw new DecisionError("decision_format", "Decision answer does not match its exact original question.", 409);
  }
  return { ...value, eligible, warning: "Values and confidence are untrusted model advice, not calibrated reliability, user facts, permission or source acceptance." };
}
/**
 * Qualify the exact configured decision model from the host's model list: concrete identity, the selected
 * environment, complete output and window bounds, and hosted-data consent. Nothing is substituted when it fails.
 */
export function decisionModelCapability<M extends DecisionModelInfo>(settings: Pick<DecisionProviderSettings, "enabled" | "provider" | "modelId" | "allowHosted" | "outputTokens">, models: M[], env: DecisionEnvironment): M & { maxTokens: number; providerId: string; apiModelId: string } {
  if (!settings.enabled || !settings.modelId) throw new DecisionError("decision_unavailable", "Explicitly configure a compatible bounded decision provider before Autopilot. No self-approval or model fallback.", 409);
  if (settings.provider === "jev") throw new DecisionError("decision_output_limit", "The documented Jev /v1/systemone request has no enforceable output-token-limit field. This owned all-role admission cannot invent max_tokens, lift finite policy or substitute a generative model. Jev stays unqualified.", 409);
  const model = models.find((model) => model.id === settings.modelId);
  if (!model || model.synthetic || !model.providerId || !model.apiModelId || !model.environments?.includes(env) ||
    !model.maxTokens || !Number.isSafeInteger(model.maxTokens) || model.maxTokens < settings.outputTokens ||
    !Number.isSafeInteger(model.contextWindow) || (modelContextWindows(model).values[0] ?? 0) < settings.outputTokens + 4096) throw new DecisionError("decision_model", "The exact configured decision model lacks concrete identity, selected-environment capability or complete positive output/window bounds. No replacement.", 409);
  if (!(model.source === "local" && model.endpointBoundary === "loopback") && !settings.allowHosted) throw new DecisionError("decision_privacy", "Hosted/network decision inputs need separate explicit approval. A local provider label is not a loopback boundary.", 403);
  return { ...model, maxTokens: model.maxTokens, providerId: model.providerId, apiModelId: model.apiModelId };
}
