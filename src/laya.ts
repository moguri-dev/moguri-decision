import { DecisionError } from "./errors.ts";
import type { DecisionQuestion, DecisionQuestions } from "./typed-contract.ts";

/** The checkpoints a Laya server ships by name (https://github.com/NandhaKishorM/laya, checked 2026-12-31). */
export const LAYA_CHECKPOINTS = ["english", "multilingual", "typed-decisions"] as const;
export type LayaCheckpoint = typeof LAYA_CHECKPOINTS[number];
export const LAYA_MIN_WINDOW = 512, LAYA_MAX_WINDOW = 8192;
/** Laya keeps at most this many tokens of an option, and does not report the cut. */
const OPTION_TOKENS = 48, STATE_ROOM = 64;

/** Both tokenizer families Laya ships fall back to single bytes, so a text never has more tokens than bytes, plus one leading space. */
const tokens = (text: string) => Math.max(...[text, text.normalize("NFKC")].map((value) => new TextEncoder().encode(value).byteLength)) + 1;
const options = (question: DecisionQuestion): Array<[string, string]> => question.type === "noul" ? question.criteria ? [["true", question.criteria.true], ["false", question.criteria.false]] : [] :
  question.type === "choice" ? Object.entries(question.criteria) : question.criteria.map((label, index) => [String(index), label]);

export interface LayaRequest { questions: DecisionQuestions; max_len: number; head_max_len: number }
/**
 * Laya shortens long options and instructions without saying so. Every description therefore moves into the
 * instructions, options keep only their names, and both budgets are sent large enough to hold all of it, or the
 * request is refused. A shortened state is reported by the server and checked on the reply.
 */
export function layaRequest(original: DecisionQuestions, windowTokens: number, state = ""): LayaRequest {
  if (!Number.isSafeInteger(windowTokens) || windowTokens < LAYA_MIN_WINDOW || windowTokens > LAYA_MAX_WINDOW) throw new DecisionError("decision_input", `Choose a Laya window from ${LAYA_MIN_WINDOW} to ${LAYA_MAX_WINDOW} tokens.`);
  if (/\[MASK\]|<mask>/i.test(state + JSON.stringify(original))) throw new DecisionError("decision_input", "The decision input contains Laya's own marker text, which it would remove. Nothing was sent.", 409);
  let head = 0;
  const questions = Object.fromEntries(Object.entries(original).map(([name, question]): [string, DecisionQuestion] => {
    const described = options(question), instructions = [question.instructions, ...described.map(([key, text]) => `${key}: ${text}`)].join("\n");
    const rendered = question.type === "noul" ? ["false: no, the statement does not hold", "true: yes, the statement holds"] :
      described.map(([key]) => question.type === "choice" ? `${key}: ${key}` : `level ${key}: ${key}`);
    if (rendered.some((text) => tokens(text) > OPTION_TOKENS)) throw new DecisionError("decision_context", "An option name is too long for Laya to read in full. Nothing was shortened or sent.", 409);
    head = Math.max(head, rendered.reduce((sum, text) => sum + tokens(text) + 1, 0) + Math.max(16, tokens(`${question.type} question: ${instructions}`)));
    if (question.type === "noul") return [name, { type: "noul", instructions }];
    if (question.type === "choice") return [name, { type: "choice", instructions, criteria: Object.fromEntries(described.map(([key]) => [key, key])) }];
    return [name, { type: "score", instructions, criteria: described.map(([key]) => key) }];
  }));
  // Three separators and a minimum of room for the state.
  if (head + 3 + STATE_ROOM > windowTokens) throw new DecisionError("decision_context", "The complete questions do not fit this Laya window. Choose a larger window; nothing was shortened or sent.", 409);
  return { questions, max_len: windowTokens, head_max_len: head };
}
