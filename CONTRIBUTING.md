# Contributing to Moguri Decision

Thanks for helping build Moguri. Bug reports, documentation fixes, tests and
code are all welcome. This guide explains how to propose a change and get it
merged.

## Before you start

- Follow the [Code of Conduct](CODE_OF_CONDUCT.md) in every project space.
- **Security issues:** do not open a public issue. Follow
  [SECURITY.md](SECURITY.md).
- Read the [AI policy](https://github.com/moguri-dev/moguri#ai-policy): you
  are responsible for everything you submit, however it was produced.
- **Coding agents:** read [AGENTS.md](AGENTS.md) before editing anything.

## Issues and proposals

- Search [existing issues](https://github.com/moguri-dev/moguri-decision/issues)
  first. Product-wide planning lives in the
  [Moguri desktop repository](https://github.com/moguri-dev/moguri/issues).
- **Bugs:** include the package version, your Node.js version, the decision
  model and API you used (never its key), what you expected, and the smallest
  steps that reproduce it. Use generated data; never paste credentials,
  tokens, prompts with private content or real provider replies.
- **Features and larger changes:** open an issue describing the problem and
  your proposed approach before writing a large patch.

## Development setup

You need Node.js 26 from [`.node-version`](.node-version).

```sh
npm ci
npm run build
npm test
```

The [development guide](docs/development.md) covers the layout, every check
and the release process, which only maintainers run.

## Making a change

1. Create a branch from `main` and keep the change focused on one problem.
2. Keep the boundary: this package holds pure, provider-agnostic decision
   logic. Persistence, budget ledgers, sessions, approvals and credentials
   belong to the host and reach the package through arguments and hooks. See
   the [architecture](docs/architecture.md).
3. Keep `@moguri-dev/decision/shared` browser-safe: no Node built-ins.
4. Add or update tests that would fail without your change. Use generated
   fixtures only. Tests never call the network: adapters are tested against
   the local mock server in `tests/fixtures/mock-server.ts`.
5. Update the README and `docs/` in the same change. A new or changed model
   in `src/catalogue.ts` needs its official source URL.
6. Run the checks locally before pushing. CI also runs on every pushed
   branch that changes more than Markdown, so a pull request's head is verified before merging:

   ```sh
   npm run typecheck
   npm run build
   node --import tsx --test tests/<affected>.test.ts   # focused suites first
   npm test                                            # full suite
   npm run verify:package                              # packed-package check
   npm audit --audit-level=moderate
   ```

7. Write commit messages as short imperative sentences that say what changed,
   for example `Add a Responses route to the OpenAI-compatible adapter`.

## Pull requests

- Describe what changed and why, link the issue, and list the checks you ran
  with their results.
- Call out changes to exported names, error codes, prompts or validation
  rules: moguri-sdk depends on them staying identical. New dependencies need
  a stated reason and license.
- A maintainer reviews every pull request. Address feedback with new commits,
  and reply to each review thread so reviewers can follow the discussion.

By contributing, you agree that your contribution is licensed under the
project's [MIT License](LICENSE.md).
