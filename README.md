# Moguri Decision

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE.md)
![Status: experimental](https://img.shields.io/badge/status-experimental-orange.svg)
![Node.js 26](https://img.shields.io/badge/node-26-green.svg)

`@moguri-dev/decision` is the decision engine behind **Kupo**, the synthetic
model of [Moguri](https://github.com/moguri-dev). Kupo does not answer a
request itself. It decides how the request should be answered: which workflow
(Single, Cascade, Critique or Council), which of your models, and at what
effort, under a routing preference (Balanced, Savings, Performance or Dynamic).

A small fast model of your choice does the classifying. This package builds
the eligible pool from your policy, asks that model, and treats its answer as
untrusted advice that must pass strict validation before anything runs.

- **Provider-agnostic.** Use Claude Haiku, GPT-6 Luna, Gemini Flash-Lite, a
  local model in Ollama, LM Studio or llama.cpp, a typed decision API such as
  Jev, Laya or the OpenAI Decisions API, or any async function.
- **Bounded.** Every call has an output bound, a timeout and an `AbortSignal`.
  A slow or failed decision never blocks a turn and never silently picks a
  model the policy did not allow.
- **Accountable.** Every call returns its cost and provenance for the host to
  record: model, endpoint, tokens, latency and digests.
- **Small.** One runtime dependency ([TypeBox](https://github.com/sinclairzx81/typebox)),
  plain `fetch`, no provider SDKs.

> [!NOTE]
> This package is **experimental** and no release has been published yet. The
> API can change before `1.0`. It needs Node.js 26.

## Install

Releases go to the GitHub Packages npm registry, which needs a classic token
with `read:packages` even for public packages:

```sh
echo "@moguri-dev:registry=https://npm.pkg.github.com" >> .npmrc
npm install --save-exact @moguri-dev/decision
```

Put the token in your user `~/.npmrc` (`//npm.pkg.github.com/:_authToken=...`)
or in `NODE_AUTH_TOKEN`, never in a committed file. Until the first release,
build a tarball from source: see [development](docs/development.md).

## Quick start

```ts
import { catalogueDecisionModel, decideRoute, defaultKupoSettings, type DecisionModelInfo } from "@moguri-dev/decision";

// Every model your application could run. The policy filters them.
const models: DecisionModelInfo[] = [
  { id: "claude-sonnet-4.6", name: "Claude Sonnet 4.6", providerId: "anthropic", source: "hosted", endpointBoundary: "network",
    contextWindow: 200_000, maxTokens: 16_384, imageInput: true, environments: ["Local"] },
  { id: "qwen-coder-local", name: "Qwen Coder (local)", providerId: "ollama", source: "local", endpointBoundary: "loopback",
    contextWindow: 32_768, maxTokens: 4096, imageInput: false, environments: ["Local"] },
];

const decision = await decideRoute({
  settings: defaultKupoSettings(),
  mode: "balanced",
  models,
  // Prices class hosted models as economy, standard or frontier. Missing prices are never treated as free.
  constraints: { declaredPrices: { "claude-sonnet-4.6": { inputUsdPerMillion: 3, outputUsdPerMillion: 15, basis: "provider-declared" } } },
  decisionModel: catalogueDecisionModel("claude-haiku-5-5", { apiKey: () => process.env.ANTHROPIC_API_KEY ?? "" }),
  task: "Rename the config loader and update its tests.",
  timeoutMs: 10_000,
});

if (decision.status === "decided") {
  console.log(decision.plan);    // { pattern: "single", modelId: "...", complexity, confidence, reason, ... }
  console.log(decision.models);  // your own model objects, drafter or solver first
} else {
  console.error(decision.status, decision.error); // refused, cancelled or fallback: nothing ran
}
for (const call of decision.calls) recordCost(call);        // tokens, latency, endpoint, digests
for (const warning of decision.warnings) show(warning.message);
```

`decideRoute` never throws for a failed decision. It returns `refused` with a
typed error, `cancelled` when your signal aborted, or, only if you opt in with
`onFailure: "fallback"`, a visibly marked deterministic `fallback` plan on a
model the same policy already qualified.

## Decision models

Any small fast model works through one interface, `DecisionModel`:

| You have | Use |
| --- | --- |
| An OpenAI-compatible endpoint (OpenAI, Gemini, Ollama, LM Studio, llama.cpp, vLLM, a gateway) | `openAICompatibleModel({ baseUrl, model, apiKey?, api? })` |
| The Anthropic Messages API | `anthropicMessagesModel({ model, apiKey })` |
| Anything else: a provider SDK, an in-process model, a queue | `customDecisionModel({ id, provider, complete })` |
| A typed decision API (Jev, Laya, OpenAI Decisions) | `systemOneProvider(...)`, `openAIDecisionsProvider(...)` with `decideQuestions` |

```ts
import { anthropicMessagesModel, customDecisionModel, openAICompatibleModel } from "@moguri-dev/decision";

const luna = openAICompatibleModel({ baseUrl: "https://api.openai.com/v1", model: "gpt-6-luna", api: "responses", apiKey: process.env.OPENAI_API_KEY });
const haiku = anthropicMessagesModel({ model: "claude-haiku-5-5", apiKey: process.env.ANTHROPIC_API_KEY, thinking: "disabled" });
const local = openAICompatibleModel({ baseUrl: "http://localhost:11434/v1", model: "qwen3:4b" }); // Ollama, no key
const mine = customDecisionModel({ id: "my-router", provider: "in-house", complete: async ({ system, messages, maxOutputTokens, signal }) => callMyModel(system, messages, maxOutputTokens, signal) });
```

A custom function may return just the reply text. Return
`{ text, model, usage: { inputTokens, outputTokens }, finish }` instead when
you can: a network decision model that reports no token usage is refused
(`routing_usage`), because unknown cost is not treated as free. Pass
`requireUsage: false` only if you account for that cost elsewhere.

### Catalogue of known small fast models

`DECISION_MODEL_CATALOGUE` is a short convenience list, checked against each
provider's official documentation on `DECISION_MODEL_CATALOGUE_DATE`
(currently 2026-12-21). It is not a limit: any model ID works with the
adapters directly.

| ID | Lab | Reached through | Confirmed against |
| --- | --- | --- | --- |
| `claude-haiku-5-5` | Anthropic | Messages API | [models overview](https://platform.claude.com/docs/en/models/overview) |
| `claude-haiku-4-5` | Anthropic | Messages API | [Haiku 4.5](https://platform.claude.com/docs/en/models/haiku-4-5/overview) |
| `gpt-6-luna` | OpenAI | Responses, Chat Completions, Decisions API | [models](https://developers.openai.com/api/docs/models) |
| `gemini-3.5-flash-lite` | Google | OpenAI-compatible Chat Completions | [models](https://aistudio.google.com/docs/models) |
| `jev-1.16.0`, `jev-1.14.0` | TypeSafe AI | System One (typed questions only) | [models](https://docs.typesafe.ai/models) |

`DECISION_RUNTIMES` lists local and self-hosted runtimes (Ollama, LM Studio,
llama.cpp, Laya) with the default base URL their documentation states. They
serve whichever model you loaded, so no model IDs are listed for them.

### Adding or replacing a model

Model lists go stale. Override the catalogue without waiting for a release:

```ts
import { catalogueDecisionModel, decisionModelCatalogue } from "@moguri-dev/decision";

const catalogue = decisionModelCatalogue(
  [{ id: "my-small-model", name: "My small model", lab: "my-lab", hosting: "self-hosted", apis: ["chat-completions"],
     baseUrl: "https://models.internal.example/v1", source: "https://models.internal.example/docs" }],
  ["claude-haiku-4-5"], // IDs to drop
);
const model = catalogueDecisionModel("my-small-model", { apiKey: process.env.MY_MODEL_KEY ?? "", catalogue });
```

To add a model to the bundled list, open a pull request that edits
`src/catalogue.ts`, cites the provider's official page in `source`, and bumps
`DECISION_MODEL_CATALOGUE_DATE` only if every entry was rechecked.

### Local models are slower

A decision model on a loopback URL (or one you label `location: "local"`)
works like any other, with one difference: every result carries a typed
warning you can show the user, with the measured latency.

```ts
import { localDecisionModelWarning } from "@moguri-dev/decision";

localDecisionModelWarning(local);
// { code: "local-decision-model-slow", modelId: "qwen3:4b", latencyMs: null,
//   message: 'Decisions run on the local model "qwen3:4b". Local decision models are usually slower than small hosted ones, ...' }

const decision = await decideRoute({ /* ... */ decisionModel: local, timeoutMs: 20_000 });
decision.latencyMs;   // measured wall-clock time of this decision
decision.warnings;    // local-decision-model-slow (with latencyMs), plus slow-decision past slowAfterMs (default 5000)
```

Local models often report no token usage. That is accepted on loopback
endpoints and refused on network endpoints, where unknown cost is not treated
as free. Set a `timeoutMs` that suits your hardware: when it passes, the turn
is released with `routing_timeout`.

## Typed questions

Besides routing, a decision model can answer named yes/no (`noul`), `choice`
and `score` questions about a state you supply, in the System One shape:

```ts
import { decideQuestions, openAIDecisionsProvider, systemOneProvider, typedDecisionProvider } from "@moguri-dev/decision";

const provider = typedDecisionProvider(haiku);  // any text model, output bounded
// systemOneProvider({ baseUrl: "https://api.typesafe.ai", model: "jev-1.16.0", apiKey })    Jev
// systemOneProvider({ baseUrl: "http://localhost:8000", model: "typed-decisions" })         Laya
// openAIDecisionsProvider({ model: "gpt-6-luna", apiKey })                                  OpenAI Decisions API

const result = await decideQuestions({
  provider,
  state: { command: "rm -rf build", cwd: "/work/app" },
  questions: { action: { type: "choice", instructions: "Is this command inside the delegated cleanup policy?",
    criteria: { allow: "Only deletes build output inside the project.", deny: "Anything else." } } },
  settings: { allowHosted: true },
});
result.advice?.eligible; // true only for a choice that clears both confidence and probability thresholds
```

Jev, Laya and the OpenAI Decisions API have no output-token limit on the
wire, so `decideQuestions` refuses them unless you pass
`requireOutputBound: false`, which you should do only without a finite token
budget.

## Safety rules

1. **Advice is untrusted until validated and authorized by the host.** A plan
   or answer is parsed as exact JSON against a closed schema and checked
   against the eligibility snapshot taken before the model ran. A foreign
   model, an unsupported effort, an ineligible workflow, an extra field, a
   cut-off reply, a refusal or a tool call is refused. Nothing is repaired or
   clamped. A valid plan is still only advice: your application decides
   whether to run it.
2. **Advice never grants permission.** Typed answers cannot approve an action
   or answer for the user. Only a qualifying `choice` is even marked
   `eligible`, and applying it stays the host's decision.
3. **Record every call.** `calls` lists each dispatched request with its
   provider, endpoint, token usage, latency and digests, including failed and
   timed-out ones, whose charges are unknown rather than zero. Use the
   `admit` hook to check budget or approval before a request is sent and the
   `record` hook to persist its cost. If `record` throws, the decision is
   refused.
4. **Privacy follows the URL.** A decision model on a network endpoint is
   used only when the policy sets `allowHosted`. Only an exact loopback host
   counts as local. A label never changes that.
5. **No silent substitution.** There are no retries, no provider failover and
   no repair. A fallback happens only when you ask for one, only on a model
   the same policy qualified, and is marked `basis: "fallback"` with its
   cause.
6. **Credentials stay with you.** Pass keys as values or functions. The
   package does not store, log or return them, refuses redirects, and
   requires HTTPS except on loopback.

## Documentation

- [Architecture](docs/architecture.md): modules, the decision flow and the trust boundary
- [Adopting in moguri-sdk](docs/adopting-in-moguri-sdk.md): file by file switch plan
- [Development and releasing](docs/development.md)

## Contributing, security and license

See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). MIT licensed ([LICENSE.md](LICENSE.md)).
