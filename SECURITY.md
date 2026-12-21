# Security policy

## Supported versions

Only the latest published release of `@moguri-dev/decision` receives security
fixes. The package is experimental: fixes ship in a new release rather than as
patches to older versions. Builds from `main` or a feature branch are
development builds and are not supported releases.

| Version | Supported |
| --- | --- |
| Latest published release | Yes |
| Any earlier release | No |
| Unreleased development builds | No |

## Reporting a vulnerability

Do not open a public issue, pull request or discussion for a suspected
vulnerability.

Email [security@mb-consulting.dev](mailto:security@mb-consulting.dev) with:

- the affected package version and your Node.js version;
- the affected part, such as plan validation, an adapter, the typed decision
  contract or credential handling;
- the impact you observed or expect, such as a decision model reply that
  passes validation but selects a model, effort or workflow the policy does
  not allow, a credential sent to the wrong host, or task data sent to a
  network endpoint without hosted consent;
- the smallest set of steps or a proof of concept that reproduces it.

Use generated data in reports. Do not send real credentials, tokens, private
prompts or other people's personal data. If a reproduction needs a secret,
describe where it is used instead of including it.

## What to expect

- We acknowledge every report within **7 days**.
- We confirm or rule out the issue, then share a fix plan and keep you updated
  until it is resolved.
- We follow **90-day coordinated disclosure**: please keep the details private
  for 90 days after your report, or until a fixed release is published,
  whichever comes first. We may agree on a different date with you when a fix
  needs more time or is already public.
- With your permission, we credit you in the release notes for the fix.

There is no bug bounty.

## Scope

In scope: the code in this repository and the release artifacts published on
its GitHub Releases page and GitHub Packages.

Out of scope: the model providers and local runtimes the adapters call, such
as Anthropic, OpenAI, Google, TypeSafe AI, Ollama, LM Studio, llama.cpp and
Laya. Report those to their maintainers.

By design, a decision model's reply is untrusted advice. A model that returns
a poor but valid plan among the eligible options is a quality problem, not a
vulnerability. A reply that makes the package accept something the policy
excludes is one.
