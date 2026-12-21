import { createHash } from "node:crypto";
import { compoundModelBindingText, type CompoundLineageReview } from "./contract.ts";
import type { DecisionModelInfo } from "./models.ts";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
/** SHA-256 of the fields that identify one exact model binding. A lineage review names bindings by this digest. */
export const compoundModelBinding = (model: DecisionModelInfo): string => digest(compoundModelBindingText(model));
function currentLineageSource(review: CompoundLineageReview, now: number): boolean {
  const reviewed = Date.parse(review.reviewedAt), until = Date.parse(review.validUntil);
  if (!Number.isFinite(reviewed) || !Number.isFinite(until) || new Date(reviewed).toISOString() !== review.reviewedAt ||
    new Date(until).toISOString() !== review.validUntil || reviewed > now || until <= now || until <= reviewed) return false;
  let source: URL;
  try { source = new URL(review.sourceUrl); }
  catch (error) { if (error instanceof TypeError) return false; throw error; }
  return source.protocol === "https:" && !source.username && !source.password;
}
export function reviewedModelPair(review: CompoundLineageReview, draft: DecisionModelInfo, critic: DecisionModelInfo, now = Date.now()): boolean {
  return review.draftBindingDigest === compoundModelBinding(draft) && review.criticBindingDigest === compoundModelBinding(critic) &&
    review.draftLineage.trim().normalize("NFC").toLowerCase() !== review.criticLineage.trim().normalize("NFC").toLowerCase() &&
    Boolean(review.sourceText.trim()) && review.sourceText.isWellFormed() && digest(review.sourceText) === review.sourceDigest &&
    Boolean(review.limitations.trim()) && review.limitations.isWellFormed() && currentLineageSource(review, now);
}
