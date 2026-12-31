# Adopting in moguri-sdk

This guide switches [moguri-sdk](https://github.com/moguri-dev/moguri-sdk)
from its own copy of the Kupo decision logic to `@moguri-dev/decision`. It
lists every SDK file and symbol that an import from this package replaces.

The switch has two phases:

1. **Mechanical replacement.** Delete the moved code and re-export it from
   this package. No behavior, protocol or schema changes.
2. **Any decision model.** Let Kupo's classifier be any small fast model
   through `decideRoute`, with the local-speed warning.

Phase 1 was applied to a scratch copy of moguri-sdk at `644b285` (v0.35.1)
with a tarball of this package, on 2026-12-21. `npm run typecheck` passed and
the SDK's own Kupo, routing, decision, compound and pricing suites ran
against the package. Results are in the pull request that added this guide.
Line counts below are from that trial.

## Clients

The desktop app, the terminal UI and mobile clients import Kupo names from
`@moguri-dev/sdk`, which keeps re-exporting them, so they need no source
change: they use this package through the SDK as soon as the SDK depends on
it. A client that wants the types or constants without the SDK imports
`@moguri-dev/decision/shared`, which is browser-safe.

## Phase 1: mechanical replacement

### 1. Add the dependency

In `package.json`, under `dependencies` (the SDK pins exact versions):

```json
"@moguri-dev/decision": "0.1.0",
```

It must be a runtime dependency, not a dev dependency: the SDK's bundles are
built with `packages: "external"`, so the service and the browser entry load
it from `node_modules`. Both packages pin `typebox` `1.3.27`; keep them equal
so one copy is installed. The package comes from the same GitHub Packages
scope the SDK already uses, so `.npmrc` and CI registry settings do not
change. Add it to `docs/third-party.md` (MIT).

### 2. Make `MoguriError` an alias

`packages/protocol/src/core.ts`: replace the class with the package's
identical one, so the 370-odd `instanceof MoguriError` checks keep matching
errors thrown inside the package.

```ts
import { DecisionError as MoguriError } from "@moguri-dev/decision/shared";
export { MoguriError };
```

`DecisionError` has the same constructor `(code, message, status = 400)`, the
same fields and does not set `name`, exactly like `MoguriError`. Only
`error.constructor.name` differs.

### 3. Replace whole files with re-exports

Each of these files moved completely. Replace the body with a re-export of
the same names, so no importer changes. Use
`@moguri-dev/decision/shared` under `packages/` (browser-safe) and
`@moguri-dev/decision` under `apps/service/`.

| SDK file | Lines | Re-export from | Names |
| --- | --- | --- | --- |
| `packages/protocol/src/kupo-modes.ts` | 139 | `/shared` | all 39 exports: `KupoModeSchema`, `KupoMode`, `ConcreteKupoMode`, `concreteKupoModes`, `kupoRuleMode`, `kupoModes`, `kupoModeLabel`, `KUPO_ECONOMY_MAX_OUTPUT_USD`, `KUPO_FRONTIER_MIN_OUTPUT_USD`, `KupoModelCategory`, `kupoPriceCategory`, `KupoModelClass`, `kupoCategoryRank`, `KupoWorkflowId`, `kupoWorkflowIds`, `kupoWorkflowNames`, `KUPO_MODE_WORKFLOWS`, `KUPO_LONG_TASK_TOKENS`, `KupoScoresSchema`, `KupoModelProfileInputSchema`, `KupoModelProfileInput`, `KupoModelProfileSchema`, `KupoModelProfile`, `KupoModelCategorySchema`, `KupoWorkflowSettingsSchema`, `KupoWorkflowSettings`, `defaultKupoWorkflows`, `kupoWorkflowAllowed`, `KupoAutomaticLimitsSchema`, `KupoAutomaticLimits`, `defaultKupoAutomaticLimits`, `KupoCompactionSettingsSchema`, `defaultKupoCompaction`, `kupoModelBindingText`, `KupoWorkflowAvailability`, `KupoModeAvailability`, `KUPO_EFFORT_CEILING`, `kupoEfforts`, `kupoThinking` |
| `packages/protocol/src/model-labs.ts` | 53 | `/shared` | `ModelLab`, `MODEL_LABS`, `modelLab` |
| `apps/service/src/kupo-policy.ts` | 137 | root | `KupoConstraints`, `kupoModelOptions`, `kupoWorkingWindow`, `kupoBindingReady`, `validateKupoProfiles`, `kupoProfile`, `kupoClass`, `kupoModeModel`, `kupoCascadeClass`, `validateKupoWorkflows`, `kupoCascadePair`, `orderKupoModels` |
| `apps/service/src/kupo-reservations.ts` | 39 | root | `remainingKupoRoles` |
| `apps/service/src/decision-contracts.ts` | 40 | root | `decisionState`, `decisionAdvice` |

Example, the whole of `apps/service/src/kupo-reservations.ts` afterwards:

```ts
export { remainingKupoRoles } from "@moguri-dev/decision";
```

You may delete these files and point importers at the package instead. The
re-export files keep the diff small and reviewable.

### 4. Replace moved declarations in shared protocol files

Delete the listed declarations and add one import plus re-export. Everything
else in each file stays.

| SDK file | Delete and re-export from `/shared` |
| --- | --- |
| `packages/protocol/src/model.ts` | `MIN_WORKING_CONTEXT`, `ModelWindowCapability`, `ModelContextWindows`, `modelContextWindows`, `supportsModelContextWindow`, `ThinkingEffortSchema`, `ThinkingEffort`, `ModelOptionsSchema`, `ModelOptions` |
| `packages/protocol/src/agent-harness.ts` | `AGENT_HARNESSES`, `AgentHarness`, `agentHarnessOf`, `isAgentHarnessModel` |
| `packages/protocol/src/compound.ts` | `RoutingPoolSchema`, `RoutingPool`, `CompoundLineageReviewSchema`, `CompoundLineageReview`, `compoundModelBindingText` |
| `packages/protocol/src/routing.ts` | `KUPO_MODEL_ID`, `routingWorkingWindow`, `routingModelReady`, `DEFAULT_ROUTER_PROMPT`, `SingleKupoSettingsSchema`, `SingleKupoSettings`, `AutomaticKupoSettingsSchema`, `AutomaticKupoSettings`, `defaultSingleKupoSettings`, `defaultKupoSettings`, `SingleRoutingPlanSchema`, `SingleRoutingPlan`, `SoleModelPlan`, `AutomaticRouterPlanSchema`, `AutomaticRoutingPlan`, `RoutingPlan`, `kupoPlanModelIds`, `KupoResponsePhase`, `KupoCapability`, plus the private `automaticPlan` schema fragment that only `AutomaticRouterPlanSchema` used |
| `packages/protocol/src/decisions.ts` | `DecisionQuestionSchema`, `DecisionQuestionsSchema`, `DecisionQuestions`, `DecisionAnswerSchema`, `DecisionAnswersSchema`, `DecisionAdviceSchema`, `DecisionAdvice`, plus the private `text` and `distribution` schemas they used |
| `packages/protocol/src/providers.ts` | `ModelPrice` |

Example for `packages/protocol/src/agent-harness.ts`:

```ts
import { AGENT_HARNESSES, agentHarnessOf, isAgentHarnessModel, type AgentHarness } from "@moguri-dev/decision/shared";
export { AGENT_HARNESSES, agentHarnessOf, isAgentHarnessModel };
export type { AgentHarness };
```

These stay in the SDK because they are persistence or compound-workflow
contracts: `BoundedRoutingModel`, `KupoSettingsSchema` and `KupoSettings`
(the union with compound settings), `RoutingResponseReservationSchema`,
`KupoObservation`, `RoutingTurn`, `canonicalModelResponse`,
`ordinarySolverStep`, `DecisionSettingsSchema` (it adds the delegation
fields), every decision record, document and ledger type, and the rest of
`compound.ts`. `RoutingTurn` is structurally a `RoutingSnapshot`, so it is
passed to `automaticPlan`, `dynamicMode` and `parseRouterOutput` unchanged.

Then remove the imports that became unused (`tsc` lists them).

### 5. Replace service code

| SDK file | Change |
| --- | --- |
| `apps/service/src/routing.ts` | Re-export `automaticPlan`, `automaticPool`, `automaticReview`, `AUTOMATIC_COUNCIL_PROMPT`, `AUTOMATIC_CRITIC_PROMPT`, `AUTOMATIC_GATE_PROMPT`, `AUTOMATIC_ROUTER_PROMPT`, `councilPlanEligible`, `dynamicMode`, `kupoPool`, `routingModelReady`, `routingPlan`, `routingWorkingWindow`, `ROUTER_PROMPT` from the package. Keep `kupoAvailability` as a thin wrapper: it delegates automatic and Single settings to the package and keeps only the compound branch (below). 257 lines become 16. |
| `apps/service/src/compound-policy.ts` | Delete `compoundModelBinding`, `currentLineageSource` and `reviewedModelPair`; re-export `compoundModelBinding` and `reviewedModelPair` from the package. The `digest` import goes away. `compoundPool` and `compoundPlan` stay. |
| `apps/service/src/decision-policy.ts` | Delete `DECISION_PROMPT` and re-export it. In `decisionCapability`, replace the four checks from `decision_unavailable` to `decision_privacy` with `const model = decisionModelCapability(settings, models, env);`. The delegation check (`decision_policy`) and the return value stay. |
| `apps/service/src/provider-pricing.ts` | Delete `scheduledPrice`, `normalize`, `aliases`, `priceMatches` and `publishedPrice`; import `publishedPrice`, `publishedPriceMatches` and `scheduledPrice` and re-export the first and last. In `matchProviderRate` call `publishedPriceMatches`, and annotate the scheduled price: `const scheduled = scheduledPrice(matches[0]!.price, now), price: ProviderPrice = scheduled.price, { effectiveFrom } = scheduled;`. The reference table, refresh, parsing and rate matching stay. |
| `apps/service/src/model-controls.ts` | Delete `validateModelOptions` and re-export it. Everything that touches `pi-ai` stays. |
| `apps/service/src/controller.ts` | Delete the local `routedWorkflows` and `kupoWorkflowAvailability` and import them from the package. Change `pool: ReturnType<typeof automaticPool>` to `pool: AutomaticPool<ModelInfo>` (the function is generic now). Optional, same behavior: replace the inline router input JSON with `routerInput(...)`, the `512`/`128` output bounds with `routerOutputTokens(...)`, the 16 KiB, exact-JSON and plan checks with `parseRouterOutput(text, routing)`, and the sole-model plan literal with `soleModelPlan(modelId)`. |

`apps/service/src/routing.ts` after the change:

```ts
import { kupoAvailability as routedKupoAvailability, unavailableKupo } from "@moguri-dev/decision";
import { KUPO_MODEL_ID, MoguriError, routingWorkingWindow, type BoundedRoutingModel, type Controls, type KupoCapability, type KupoSettings, type ModelInfo } from "../../../packages/protocol/src/index.ts";
import { compoundPool } from "./compound-policy.ts";

export { automaticPlan, automaticPool, automaticReview, AUTOMATIC_COUNCIL_PROMPT, AUTOMATIC_CRITIC_PROMPT, AUTOMATIC_GATE_PROMPT, AUTOMATIC_ROUTER_PROMPT, councilPlanEligible, dynamicMode, kupoPool,
  routingModelReady, routingPlan, routingWorkingWindow, ROUTER_PROMPT } from "@moguri-dev/decision";
export type { BoundedRoutingModel };

export function kupoAvailability(settings: KupoSettings, models: ModelInfo[], hardBudget: boolean): { model: ModelInfo; diagnostics: string[]; capabilities: KupoCapability[] } {
  if (settings.workflow !== "compound") return routedKupoAvailability(settings, models, hardBudget);
  if (!settings.enabled) return unavailableKupo(["Kupo is disabled by this profile's routing policy."]);
  if (hardBudget) return unavailableKupo(["Finite Kupo budgets require qualified reserved wind-down and checkpoint capacity. Hard policy was not lifted."]);
  // The existing compound branch, unchanged, with `unavailable(...)` renamed to `unavailableKupo(...)`.
}
```

### 6. Tests

The SDK's suites keep running unchanged, now against the package:
`tests/kupo-workflows.test.ts`, `tests/kupo-modes.test.ts`,
`tests/kupo.test.ts`, `tests/kupo-options.test.ts`,
`tests/single-routing.test.ts`, `tests/model-windows.test.ts`,
`tests/decisions-contract.test.ts`, `tests/decisions-policy.test.ts`,
`tests/compound-policy.test.ts`, `tests/provider-pricing.test.ts` and the
service-backed Kupo and decision suites. Keep them: they now guard the
integration. This package carries ports of the pure ones.

### 7. Checks

```sh
npm ci
npm run typecheck
npm run build
node --import tsx --test tests/kupo-workflows.test.ts tests/kupo-modes.test.ts tests/kupo.test.ts tests/decisions-contract.test.ts tests/decisions-policy.test.ts tests/compound-policy.test.ts tests/provider-pricing.test.ts
npm test
npm run verify:sdk
npm audit --audit-level=moderate
```

Phase 1 changes no service API, event or durable schema, so
`PROTOCOL_VERSION` does not change.

## Testing against a local tarball before a release

No registry or token is needed.

```sh
# In moguri-decision, on the branch to test
npm ci
npm pack                          # builds, then writes moguri-dev-decision-0.1.0.tgz

# In moguri-sdk
npm install --save-exact /absolute/path/to/moguri-dev-decision-0.1.0.tgz
npm run typecheck && npm test
```

`npm install` writes a `file:` path into `package.json` and the lockfile. Do
not commit that: once the package is released, run
`npm install --save-exact @moguri-dev/decision@<version>` and commit the
registry entry instead. CI cannot resolve a `file:` path on your machine.

`node scripts/verify-package.mjs /absolute/path/to/the.tgz` in this
repository checks a tarball in an empty consumer first.

## Phase 2: any small fast decision model

Today the SDK picks the classifier from the Kupo pool (the first loopback
model, else the cheapest economy model) and runs it through its own worker.
To let the user choose any small fast model instead, including a local one:

1. **Settings.** Add a decision model choice to the Kupo settings: a
   catalogue ID from `DECISION_MODEL_CATALOGUE`, or a custom endpoint (base
   URL, model, API). Show `localDecisionModelWarning(model)` next to a local
   choice. Store only a reference to the credential in the SDK's secret
   backend.
2. **Model.** Build a `DecisionModel` when a turn needs routing:
   `catalogueDecisionModel(id, { apiKey })`, `openAICompatibleModel(...)`,
   `anthropicMessagesModel(...)`, or `customDecisionModel({ complete })`
   around the SDK's existing worker dispatch. The last one keeps today's
   transport and accounting and is the smallest step.
3. **Call.** In the controller's router phase, call `decideRoute` with the
   profile's Kupo settings, the provider's models, the session mode, the same
   constraints `automaticConstraints` builds today, the turn's `AbortSignal`
   and a timeout.
   - `hooks.admit` is where the budget reservation and `model.started` event
     go. Throw to refuse.
   - `hooks.record` is where the ledger reconciles `inputTokens`,
     `outputTokens`, `latencyMs` and the digests. If it throws, the decision
     is refused.
   - Map `decision.status`: `decided` continues to the solver with
     `decision.plan`; `refused` and `cancelled` end the turn with
     `decision.error` exactly as a `MoguriError` does today.
   - Surface `decision.warnings` to clients (a new field on the routing turn
     or an event). This is a protocol change, so it bumps `PROTOCOL_VERSION`.
4. **Clients.** Desktop, TUI and mobile render the warning and the measured
   `latencyMs` from the SDK. They do not call this package directly.

`decideRoute` passes `externalClassifier: true`, so no pool member has to
qualify as classifier and `routing.classifierModelId` becomes the decision
model's ID. Keep `onFailure` at its default (`refuse`) to match today's
behavior; turning on the deterministic fallback is a product decision.

For Autopilot's typed questions, `apps/service/src/decisions.ts` can ask
`decideQuestions` with `typedDecisionProvider(model)` the same way. Jev, Laya
and the OpenAI Decisions API have no output-token limit, so `decideQuestions`
refuses them unless `requireOutputBound: false`. For Jev and Laya the SDK
reserves what `systemOneAdmission` returns, then calls the provider.

## What stays in moguri-sdk

| SDK code | Why it stays |
| --- | --- |
| `apps/service/src/controller.ts` routing orchestration: reservations, events, worker dispatch, `RoutingTurn` persistence, `automaticConstraints`, `checkRoutingSnapshot`, compaction, Cascade, Critique and Council phase execution | Sessions, persistence, budget ledgers and dispatch are host concerns. |
| `apps/service/src/decisions.ts` | The decision service owns records, documents, retention and budgets. It calls the package's contract functions. |
| `apps/service/src/compound-policy.ts` `compoundPool`, `compoundPlan`; `packages/protocol/src/compound.ts` | The compound workflow is a separate, owned multi-stage contract with its own ledger. |
| `apps/service/src/model-controls.ts` `supportedThinking`, `qualifiedKupoThinking`, `kupoThinkingMinimumOutput`, `validateKupoThinking`, `modelRequest` | They read `pi-ai` transport capabilities. Their results reach the package as `kupoThinkingLevels` and `kupoThinkingMinimumOutput` on each model. |
| `apps/service/src/provider-pricing.ts` reference table, refresh, parsing, `matchProviderRate`, `estimateRateMicros` | Price evidence, freshness and billing estimates are budget concerns. The package only reads a catalogue to class models. |
| `apps/service/src/model-registry.ts` `modelEndpointBoundary` | It validates configured local endpoints. The package's `endpointBoundary` uses the same three loopback hosts. |
| `packages/protocol/src/decisions.ts` `DecisionSettingsSchema`, records, documents, queries | Durable protocol. |
| `packages/protocol/src/kupo-options.ts`, `RoutingResponseReservationSchema`, `RoutingTurn` | Client protocol and persistence. |

## Compatibility notes

- **Generic functions.** `automaticPool`, `kupoPool`, `kupoCandidates`,
  `orderKupoModels`, `routingModelReady` and `decisionModelCapability` are
  generic over the model type and return the SDK's own `ModelInfo` objects.
  `ReturnType<typeof automaticPool>` no longer names the SDK's pool; use
  `AutomaticPool<ModelInfo>`.
- **`kupoAvailability`** in the package covers automatic and Single settings.
  Its `model` is a `KupoSyntheticModel`, which is assignable to `ModelInfo`.
- **`scheduledPrice` and `publishedPrice`** are generic over the price type.
  A successor price carries only the fields `next` lists, so its type is a
  union; annotate with `ProviderPrice` where the SDK reads optional fields.
- **`automaticPool`** accepts `externalClassifier`. Without it, behavior is
  identical to the SDK's.
- **Error codes and messages** of the extracted functions are unchanged. New
  codes exist only on the new call paths: `routing_policy`,
  `routing_privacy`, `routing_timeout`, `routing_fallback`,
  `decision_admission`, `decision_record`, `decision_http`, `decision_limit`,
  `decision_failed`, `decision_refusal`, `decision_timeout`,
  `decision_cancelled` and `decision_usage`.
