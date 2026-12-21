import type { DecisionModelInfo } from "./models.ts";

/** A price a provider declares for one of its offered models, in USD per million tokens. */
export interface ModelPrice { inputUsdPerMillion: number; outputUsdPerMillion: number; basis: "provider-declared" | "published-api-equivalent" | "local-no-api-fee" }
export interface PriceCosts { inputUsdPerMillion: number; outputUsdPerMillion: number }
/** One published API price. `next` replaces it from `effectiveFrom` (a YYYY-MM-DD day, UTC). */
export interface PublishedPrice extends PriceCosts { modelId: string; next?: PriceCosts & { effectiveFrom: string } }
/**
 * A provider's published price list. The host owns the table, its freshness and its evidence; this package only reads
 * it to class models. Richer host catalogues are structurally compatible.
 */
export interface PublishedPriceCatalog { sourceUrl: string; prices: PublishedPrice[] }
export type PricedModelNames = Pick<DecisionModelInfo, "id" | "name"> & Pick<Partial<DecisionModelInfo>, "apiModelId">;

const dayStart = (date: string) => Date.parse(`${date}T00:00:00.000Z`);
/** A successor price: the model ID with the fields `next` lists. Other fields of the dated price do not carry over. */
export type SuccessorPrice<P extends PublishedPrice> = Pick<P, "modelId"> & Omit<NonNullable<P["next"]>, "effectiveFrom">;
/** The price in force at `now`: a dated price's published successor from its effective day, else the listed price. */
export function scheduledPrice<P extends PublishedPrice>(price: P, now: number): { price: P | SuccessorPrice<P>; effectiveFrom: string | null } {
  const next: NonNullable<P["next"]> | undefined = price.next;
  if (!next || now < dayStart(next.effectiveFrom)) return { price, effectiveFrom: null };
  const { effectiveFrom, ...costs } = next;
  return { price: { modelId: price.modelId, ...costs }, effectiveFrom };
}
const normalize = (value: string) => value.toLowerCase().trim().replace(/\s*\(latest\)\s*$/, "").replace(/^(?:(?:github-copilot|openrouter|anthropic|openai|google|xai|azure)\/)+/, "")
  .replace(/[._\s]+/g, "-");
const aliases = (value: string): string[] => {
  const full = normalize(value), date = full.startsWith("claude-") ? full.replace(/-\d{8}$/, "") : full;
  return [...new Set([full, date, ...date.startsWith("claude-") ? [date.slice("claude-".length)] : []])];
};
/** Every catalog entry whose ID matches one of the model's IDs or its name, after alias normalization. */
export const publishedPriceMatches = <C extends PublishedPriceCatalog>(model: PricedModelNames, catalogs: C[]): Array<{ catalog: C; price: C["prices"][number] }> => {
  const names = new Set([model.id, model.apiModelId ?? model.id, model.name].flatMap(aliases));
  return catalogs.flatMap((catalog) => catalog.prices.filter((price) => aliases(price.modelId).some((id) => names.has(id))).map((price) => ({ catalog, price })));
};
/** The exact, unambiguous published price entry for a model in force at `now`. Two matching entries are no match. */
export function publishedPrice<C extends PublishedPriceCatalog>(model: PricedModelNames, catalogs: C[], now = Date.now()): { catalog: C; price: C["prices"][number] | SuccessorPrice<C["prices"][number]> } | null {
  const matches = publishedPriceMatches(model, catalogs);
  return matches.length === 1 ? { catalog: matches[0]!.catalog, price: scheduledPrice(matches[0]!.price, now).price } : null;
}
