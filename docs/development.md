# Development and releasing

## Setup

You need Node.js 26 (the exact version is in [`.node-version`](../.node-version);
`package.json` accepts `>=26.4.0 <27`).

```sh
npm ci
npm run build       # tsc to dist/
npm test            # node:test through tsx, no build needed
```

## Layout

```
src/                 package source (see docs/architecture.md)
  shared.ts          browser-safe entry: @moguri-dev/decision/shared
  index.ts           Node entry: @moguri-dev/decision
  adapters/          OpenAI-compatible and Anthropic Messages adapters
tests/               node:test suites
  fixtures/          generated models, generated prices, loopback mock server
scripts/build.mjs    clean build with tsc
scripts/verify-package.mjs   packs, installs into an empty consumer, runs one offline decision
```

## Checks

| Command | What it does |
| --- | --- |
| `npm run typecheck` | Strict TypeScript over `src/` and `tests/`. |
| `npm run build` | Emits `dist/` (ESM JavaScript and declarations). |
| `npm test` | Every suite in `tests/`. No network: adapters call a loopback mock server or an injected `fetch`. |
| `node --import tsx --test tests/<name>.test.ts` | One suite. |
| `npm run verify:package` | Packs the package, installs the tarball into an empty project, audits it, imports both entries and runs one offline decision. |
| `npm audit --audit-level=moderate` | Dependency advisories. |

CI ([`ci.yml`](../.github/workflows/ci.yml)) runs all of them on Ubuntu and
macOS for every pushed branch. Pull request events do not trigger it: the
branch push already verified the head.

### Tests ported from moguri-sdk

`tests/kupo-workflows.test.ts`, `tests/kupo-modes.test.ts`,
`tests/kupo-pool.test.ts`, `tests/lineage-labs.test.ts` and the first four
tests of `tests/typed-decisions.test.ts` are ports of moguri-sdk tests for
the extracted logic. Keep their assertions aligned with the SDK so both sides
prove the same behavior.

## Updating the model catalogue

1. Open the provider's official model page and confirm the exact model ID,
   the API it is served on and the base URL.
2. Edit `src/catalogue.ts`. Put the page in `source`.
3. Recheck every other entry the same way before changing
   `DECISION_MODEL_CATALOGUE_DATE`. The date means "all entries were checked
   on this day".
4. Update `tests/catalogue.test.ts` and the README table.

Do not add a model or endpoint you could not confirm. Users can reach it
through an adapter or a catalogue override in the meantime.

## Releasing

Maintainers only. Releases go to the GitHub Packages npm registry
(`https://npm.pkg.github.com`) and a GitHub release with the tarball and its
SHA-512. Nothing is published to npmjs.

> [!WARNING]
> The first publish creates the public package `@moguri-dev/decision`. A
> public package on GitHub Packages cannot be made private again.

1. Bump `version` in `package.json` and `package-lock.json`
   (`npm version <x.y.z> --no-git-tag-version`) in a pull request and merge it.
2. Tag the merge commit `v<version>` and push the tag.
3. [`release.yml`](../.github/workflows/release.yml) checks the tag against
   `package.json`, reruns the audit, typecheck and tests, packs, verifies the
   tarball in an empty consumer, publishes it with `NODE_AUTH_TOKEN` set to
   the workflow's `GITHUB_TOKEN`, and creates the GitHub release with the
   tarball and `SHA512SUMS`.

The workflow runs only for a pushed `v*` tag or a manual run that names an
existing tag. It never runs for pull requests or branch pushes. A prerelease
version such as `0.2.0-alpha.1` publishes under the dist-tag `alpha` and as a
GitHub prerelease; stable versions use `latest`. Rerunning a release for a
version that is already published skips the publish step.

Unlike moguri-sdk, a merge to `main` does not release by itself. Every
release is an explicit tag.
