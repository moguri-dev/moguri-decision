/**
 * A typed refusal. `code` is stable and machine-readable, `message` is safe to show a user and `status` is the
 * HTTP-style status a host may map to its own transport. Nothing was repaired, substituted or authorized.
 */
export class DecisionError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400) { super(message); }
}
