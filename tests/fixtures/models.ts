import type { DecisionModelInfo } from "../../src/index.ts";

/** Generated model records for routing mechanics. The IDs only need to match the generated price lists. */
export const all = ["low", "medium", "high", "xhigh", "max"] as const;
export const hosted = (id: string, providerId: string, extra: Partial<DecisionModelInfo> = {}): DecisionModelInfo => ({ id, name: `Generated ${id}`, providerId, apiModelId: id, source: "hosted",
  endpointBoundary: "network", contextWindow: 65536, maxTokens: 4096, imageInput: false, environments: ["Local"], thinkingLevels: [...all], kupoThinkingLevels: [...all], ...extra });
export const local = hosted("generated-local-model", "local.generated", { name: "Generated local", source: "local", endpointBoundary: "loopback", apiModelId: "generated-local-api", thinkingLevels: [], kupoThinkingLevels: [] });
export const nano = hosted("gpt-5.4-nano", "hosted.openai"), sonnet = hosted("claude-sonnet-4.6", "hosted.anthropic"), astra = hosted("gpt-6-astra", "hosted.openai");
export const opus = hosted("claude-opus-4.6", "hosted.anthropic"), unpriced = hosted("generated-unpriced-model", "hosted.generated");
export const models = [local, nano, sonnet, astra, opus, unpriced];
