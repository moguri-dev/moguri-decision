# Architecture

`@moguri-dev/decision` holds the pure, provider-agnostic part of Kupo, the
synthetic model of Moguri: the policy that decides which models and workflows
are eligible, the contract a decision model must answer in, and the bounded
call that asks a small fast model to choose.

It was extracted from [moguri-sdk](https://github.com/moguri-dev/moguri-sdk),
which stays the host: it owns sessions, persistence, budgets, approvals and
credentials, and reaches this package through plain function arguments and
two small hooks.

Source comments such as `(D56)` cite moguri-sdk's decision log
(`docs/architecture/decisions.md` there), where the Kupo rules were decided.

## Two entry points

| Entry | Runs in | Contains |
| --- | --- | --- |
| `@moguri-dev/decision/shared` | Browsers and Node.js | Types, TypeBox schemas, constants and pure helpers. No Node built-ins. |
| `@moguri-dev/decision` | Node.js 26 | Everything in `shared`, plus the policy engine, adapters, typed providers, catalogue and the decision calls. |

Clients that only render Kupo state (modes, workflow names, labs, plan types)
import `shared`. A test (`tests/shared-entry.test.ts`) walks the `shared`
module graph and fails if it reaches a Node built-in, `Buffer` or `process`.

## Modules

| Module | Entry | Responsibility |
| --- | --- | --- |
| `errors.ts` | shared | `DecisionError(code, message, status)`, the one error type. |
| `models.ts` | shared | `DecisionModelInfo`, the structural model record the policy reads; context windows; model options; agent harness and loopback checks. |
| `labs.ts` | shared | `MODEL_LABS`, `modelLab`: AI lab detection from model IDs and names. |
| `pricing.ts` | shared | Published price lookup by model ID alias, used only to class models. |
| `modes.ts` | shared | Routing preferences, workflows, price classes, effort rules, profiles. |
| `contract.ts` | shared | Kupo settings and plan schemas, the eligibility snapshot, pool helpers. |
| `typed-contract.ts` | shared | Typed question, answer and advice schemas; provider settings; the decision prompt. |
| `laya.ts` | shared | Laya checkpoints and the request form that keeps every option and instruction whole. |
| `system-one.ts` | shared | `systemOneAdmission`: what a host holds before a call to Jev or Laya, which have no output limit. |
| `lineage.ts` | root | Model binding digests for reviewed Critique pairs. |
| `policy.ts` | root | Price classes, reviewed profiles, binding readiness, model ordering. |
| `routing.ts` | root | Pool building, workflow availability, router input, plan validation, review parsing, prompts. |
| `reservations.ts` | root | How many roles a plan can still dispatch, for a host's budget reservations. |
| `typed.ts` | root | Lossless state serialization, advice validation, decision model capability. |
| `decision-model.ts` | root | The `DecisionModel` interface and `customDecisionModel`. |
| `http.ts` | root (internal) | Endpoint validation, bounded JSON POST, credential handling. |
| `adapters/` | root | `openAICompatibleModel`, `anthropicMessagesModel`. |
| `typed-providers.ts` | root | `typedDecisionProvider`, `systemOneProvider`, `layaProvider`, `openAIDecisionsProvider`. |
| `catalogue.ts` | root | The dated list of known small fast models and local runtimes. |
| `calls.ts` | root (internal) | One bounded, timed, cancellable, recorded call. |
| `decide.ts` | root | `decideRoute`, `fallbackRoute`, `decideQuestions`. |

## Typed APIs without an output limit

Jev and Laya have no output-token field, so a host cannot bound their output.
`systemOneAdmission` returns what to hold instead and sends nothing:

| | Jev | Laya |
| --- | --- | --- |
| Input held | The whole documented request limit (64 Ki tokens) | The chosen window, once per question |
| Output held | 1024 tokens, marked as an estimate | The same |
| Price | A current user price is needed and its output part must be zero | The host's own rule |
| Identity | A versioned ID such as `jev-1.16.0`, checked on the reply | A checkpoint and its revision, checked on the reply and the server's health page |
| Input too large | Refused before sending | Refused before sending, or when the server reports a cut |

Charge what the provider reports, even above the hold, and keep the whole hold
when usage is missing. The long-context header is never sent.

Laya cuts an option after 48 tokens and long instructions without reporting it.
`layaRequest` therefore moves the descriptions into the instructions, keeps
only names as options and sends token budgets that fit all of it.
`LAYA_JEV_STRICT` must stay off, since it removes the fields this check needs.
The health page is a second request, so it proves what is loaded right after
the answer, not which weights produced it.

## Decision flow

```mermaid
flowchart TD
  A[Host: settings, models, task, mode] --> B[Build the eligible pool<br/>policy.ts, routing.ts]
  B -->|one candidate| S[Sole model plan, no call]
  B -->|several candidates| C{Decision model on a network<br/>endpoint and hosted not allowed?}
  C -->|yes| R1[refused: routing_privacy]
  C -->|no| D[admit hook: host checks budget and approval]
  D -->|throws| R2[refused, nothing sent]
  D --> E[One bounded call<br/>output bound, timeout, AbortSignal]
  E --> F[record hook: host persists cost and provenance]
  F --> G{Reply valid against<br/>the eligibility snapshot?}
  G -->|yes| OK[decided: validated plan]
  G -->|no, or unavailable| H{onFailure}
  H -->|refuse, default| R3[refused with typed error]
  H -->|fallback| FB[fallback: deterministic Single plan<br/>on a policy-qualified model]
  E -->|caller aborted| X[cancelled, never falls back]
```

1. **Pool.** `automaticPool` (automatic settings) or `kupoCandidates` (legacy
   Single settings) filters the host's models by environment, hosted consent,
   context window, output bound, capability, price class and routing
   preference. It also computes Cascade pairs, Critique pairs and the Council.
   With `externalClassifier: true` no pool member has to serve as classifier.
2. **Snapshot.** The eligibility is frozen into a `RoutingSnapshot` before
   the decision model runs. The reply is validated against the snapshot, not
   against anything the reply says.
3. **Call.** `calls.ts` sends one request. It combines the caller's signal
   with `AbortSignal.timeout`, races the call against the abort so even a
   function that ignores the signal releases the turn, never retries, and
   measures latency with a monotonic clock.
4. **Validation.** The reply must be one complete tool-less answer of at most
   16 KiB of exact JSON matching a closed schema. `automaticPlan` and
   `routingPlan` then check models, pairs, labs, council membership, efforts,
   the routing preference and confidence. Nothing is repaired or clamped.
5. **Outcome.** `RouteDecision` reports the status, the plan, the host's own
   model objects in role order, the snapshot, measured latency, warnings and
   one `DecisionCallRecord` per dispatched call.

## Trust boundary

```mermaid
flowchart LR
  subgraph Host[Host application, for example moguri-sdk]
    P[Sessions, persistence, ledgers,<br/>approvals, credentials, dispatch]
  end
  subgraph Pkg[moguri-decision]
    Q[Policy and validation]
    A[Adapters]
  end
  M[(Decision model<br/>untrusted)]
  P -- settings, models, task --> Q
  Q -- admit / record hooks --> P
  Q --> A --> M
  M -- reply: untrusted advice --> Q
  Q -- validated plan, cost, warnings --> P
```

- The decision model's reply is **untrusted advice**. Task text is untrusted
  data too: the prompts say so and the reply is checked structurally, so a
  prompt injection can at worst pick a different eligible plan.
- A validated plan is still advice. The host authorizes and dispatches it,
  after rechecking that the snapshot is current.
- The package owns no persistence, budget ledger, session, approval or
  credential store. Credentials pass through adapter options as values or
  functions and are sent only to the configured endpoint.
- Privacy is decided from the endpoint URL. Only the exact hosts
  `127.0.0.1`, `localhost` and `[::1]` are loopback. A network decision model
  needs `allowHosted` in the policy.

## Failure behavior

| Situation | Result | Fallback possible |
| --- | --- | --- |
| Invalid settings, no eligible model | `refused` (`routing_policy`, policy codes) | No |
| Network decision model without hosted consent | `refused` (`routing_privacy`) | No |
| Input over `maxInputBytes` | `refused` (`routing_context`) | No |
| `admit` hook throws | `refused`, nothing sent | No |
| HTTP error, transport error, bad format | `refused` (`decision_http`, `decision_transport`, `decision_format`) | Yes |
| Timeout | `refused` (`routing_timeout`) | Yes |
| Cut-off reply, refusal, tool call | `refused` (`routing_result`) | Yes |
| No usage reported on a network endpoint | `refused` (`routing_usage`) | Yes |
| Plan fails validation | `refused` (`routing_plan`, `routing_model`, `routing_effort`, ...) | Yes |
| `record` hook throws | `refused` (`decision_record`) | No |
| Caller aborted | `cancelled` (`routing_cancelled`) | No |

The fallback is opt-in (`onFailure: "fallback"`). It picks a candidate in a
fixed order (loopback first, then lower price class, lower output price, ID)
and validates it through the same `automaticPlan` a classifier plan goes
through, so it can never run a model, effort or mode the policy would refuse.
With `fallbackModelId` it uses exactly that candidate or refuses.

Typed questions (`decideQuestions`) have no fallback at all: on any failure
the human interaction stays pending.

## Design decisions

- **Structural model type.** Functions are generic over
  `M extends DecisionModelInfo` and return the host's own objects, so the
  package needs no dependency on a host's model record.
- **Same error codes and messages as moguri-sdk.** Extracted functions keep
  their codes so the SDK's behavior and tests do not change when it switches.
- **Plain `fetch`, no provider SDKs.** One HTTP path is tested against local
  mock servers for every adapter. Hosts that prefer an official SDK wrap it
  with `customDecisionModel`.
- **No retries.** A retry is a second paid request the host did not admit.
  Hosts that want one call `decideRoute` again.
- **Refuse by default.** Matching the SDK, a failed decision authorizes
  nothing unless the caller opted into the deterministic fallback.
