import type { PublishedPriceCatalog } from "../../src/index.ts";

/** Generated price lists for routing mechanics. Not real provider prices. */
export const generatedPriceCatalogs = (): PublishedPriceCatalog[] => [
  { sourceUrl: "https://generated-prices.invalid/openai", prices: [
    { modelId: "gpt-5.4-nano", inputUsdPerMillion: 0.2, outputUsdPerMillion: 1.25 },
    { modelId: "gpt-6-astra", inputUsdPerMillion: 5, outputUsdPerMillion: 30 },
  ] },
  { sourceUrl: "https://generated-prices.invalid/anthropic", prices: [
    { modelId: "claude-sonnet-4.6", inputUsdPerMillion: 3, outputUsdPerMillion: 15 },
    { modelId: "claude-opus-4.6", inputUsdPerMillion: 5, outputUsdPerMillion: 25 },
  ] },
];
