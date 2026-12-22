import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compoundModelBinding, modelLab, reviewedModelPair, type CompoundLineageReview, type DecisionModelInfo } from "../src/index.ts";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const models: DecisionModelInfo[] = ["draft", "critic"].map((id) => ({ id: `generated-${id}`, name: `Generated ${id}`, providerId: "generated-provider",
  apiModelId: `generated-api-${id}`, source: "copilot", contextWindow: 131072, maxTokens: 8192, imageInput: false, environments: ["Local"] }));
const draft = models[0]!, critic = models[1]!;
function review(changes: Partial<CompoundLineageReview> = {}): CompoundLineageReview {
  const sourceText = "Generated external lineage source: synthetic roots alpha and beta. This fixture is not real-model independence or quality evidence.";
  return { version: 1, id: "generated-review", actor: "user", draftBindingDigest: compoundModelBinding(draft), criticBindingDigest: compoundModelBinding(critic),
    draftLineage: "generated-alpha", criticLineage: "generated-beta", sourceKind: "reviewed-training-report",
    sourceUrl: "https://generated.example.invalid/training-report", sourceText, sourceDigest: digest(sourceText),
    reviewedAt: new Date(Date.now() - 1000).toISOString(), validUntil: new Date(Date.now() + 86400_000).toISOString(),
    limitations: "Generated policy fixture only; actual training remains unobservable and no code quality is established.", ...changes };
}

test("a reviewed lineage assertion binds exact model bindings and exact source bytes", () => {
  assert.equal(reviewedModelPair(review(), draft, critic), true);
  assert.equal(reviewedModelPair(review(), critic, draft), false, "the pair is directional");
  assert.equal(reviewedModelPair(review(), { ...draft, maxTokens: 4096 }, critic), false, "a changed binding is a different model");
  assert.equal(reviewedModelPair(review({ sourceText: `${review().sourceText} Generated changed source bytes.` }), draft, critic), false);
  assert.equal(reviewedModelPair(review({ criticLineage: " Generated-ALPHA " }), draft, critic), false, "the same lineage is never independent");
});

test("expired, future-reviewed or unsafe-source lineage claims never enable a critic", () => {
  for (const changes of [
    { validUntil: new Date(Date.now() - 1000).toISOString() },
    { reviewedAt: new Date(Date.now() + 60_000).toISOString() },
    { validUntil: "Generated invalid timestamp" },
    { sourceUrl: "http://127.0.0.1/generated-source" },
    { sourceUrl: "https://generated:private@example.invalid/model-card" },
  ]) assert.equal(reviewedModelPair(review(changes), draft, critic), false);
});

test("AI labs come from harness sources, vendor slugs, Bedrock IDs and model names, never from a local provider label", () => {
  const lab = (apiModelId: string, providerId: string) => modelLab({ id: `hosted.${providerId}.x`, name: apiModelId, apiModelId, providerId, source: "hosted" }).id;
  assert.deepEqual([modelLab({ id: "antigravity-agent.claude", name: "Antigravity Agent / Claude Sonnet", source: "antigravity-agent" }).id,
    modelLab({ id: "antigravity-agent.x", name: "Antigravity Agent / Generated", source: "antigravity-agent" }).id], ["anthropic", "google"]);
  assert.equal(lab("us.anthropic.claude-generated-v1:0", "bedrock"), "anthropic");
  assert.equal(lab("meta-llama/generated-model", "openrouter"), "meta");
  assert.equal(lab("generated-gpt-model", "generated"), "openai");
  assert.equal(modelLab({ id: "generated-local-model", name: "Generated local", source: "local" }).id, "local");
  assert.deepEqual(modelLab({ id: "generated-unlisted-model", name: "Generated unlisted", source: "hosted" }), { id: "unknown", name: "Other", known: false });
});
