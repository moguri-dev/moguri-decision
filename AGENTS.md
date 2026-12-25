# Repository State

- This repository is `moguri-dev/moguri-decision`: the `@moguri-dev/decision` package, the provider-agnostic decision engine behind Kupo, Moguri's synthetic model. It was extracted from `moguri-dev/moguri-sdk`, which depends on it for everything about Kupo mode. It is experimental and published only to GitHub Packages.
- The SDK is the host. It owns sessions, persistence, budget ledgers, approvals, credentials and dispatch. Desktop, TUI and mobile clients reach this package through the SDK, or import `@moguri-dev/decision/shared` for types and constants.

# Implementation Constraints

- Keep the package pure and provider-agnostic. No persistence, budget ledger, session, approval or credential store here. Host concerns arrive as function arguments or through the `admit` and `record` hooks.
- No runtime dependency on `@moguri-dev/sdk`, and no provider SDKs. TypeBox is the only runtime dependency; a new one needs a strong reason.
- `src/shared.ts` and everything it re-exports stay browser-safe: no Node built-ins, `Buffer` or `process`. `tests/shared-entry.test.ts` enforces it.
- Decision model output is untrusted advice. Validate it against the snapshot taken before the call, never repair or clamp it, and never let a failure pick a model the policy did not qualify. Fallback is opt-in and deterministic.
- Every model call has an output bound, a timeout and an `AbortSignal`, never retries, and returns a `DecisionCallRecord`. Unknown usage is not zero usage.
- Privacy follows the endpoint URL: only exact loopback hosts are local. A network decision model needs `allowHosted`.
- Exported names, error codes, error messages, prompts and validation rules that came from moguri-sdk must stay identical unless the SDK changes with them. Check `docs/adopting-in-moguri-sdk.md` before renaming or removing an export.
- Model names, IDs, endpoints and API fields in `src/catalogue.ts` and the adapters come from official provider documentation only. Cite the page in `source`. If a model or API cannot be confirmed, leave it out and keep it configurable.
- Never store, log or return credentials. Never follow redirects with credentials. HTTPS only, except HTTP on loopback or with `allowInsecureHttp`.

# Change Contract

- Setup: `npm ci`. Build: `npm run build`. Type checks: `npm run typecheck`. Tests: `npm test`. Packed-package check: `npm run verify:package`. Audit: `npm audit --audit-level=moderate`.
- Focused checks use `node --import tsx --test tests/<name>.test.ts`.
- Tests use generated fixtures and never call the network. Adapters run against `tests/fixtures/mock-server.ts` on a loopback port, or an injected `fetch`.
- Put durable documentation under `docs/` and keep the README, `docs/architecture.md` and `docs/adopting-in-moguri-sdk.md` current in the same change.
- CI runs on pushes to every branch (pull request events and tags do not trigger it). Changes that touch only Markdown run no CI and release nothing. Every other merge to `main` releases: `.github/workflows/auto-release.yml` bumps the patch version unless the pull request set a new one, tags it and has `release.yml` publish to GitHub Packages. See `docs/development.md`. Never publish to npmjs and never publish from a pull request.
- Contributor policy: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`.
