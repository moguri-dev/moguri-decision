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

Every merge to `main` that changes more than Markdown ships a release:

1. [`auto-release.yml`](../.github/workflows/auto-release.yml) runs
   [`scripts/auto-release.mjs`](../scripts/auto-release.mjs) on each such
   push to `main`. If `package.json`'s version has no tag yet, it tags that commit as
   it is. Otherwise it opens a `release: X.Y.Z` pull request that bumps the
   patch version, squash-merges it and tags the merge commit.
2. Tags made with the workflow token never trigger other workflows, so the
   script dispatches [`release.yml`](../.github/workflows/release.yml) for the
   tag. A tag you push yourself triggers it directly.
3. `release.yml` checks the tag against `package.json`, reruns the audit,
   typecheck and tests, packs, verifies the tarball in an empty consumer,
   publishes it with `NODE_AUTH_TOKEN` set to the workflow's `GITHUB_TOKEN`,
   and creates the GitHub release with the tarball and `SHA512SUMS`.

For a minor, major or exact version, run
`npm version <x.y.z> --no-git-tag-version` in your pull request. Its merge
releases that version. A prerelease such as `0.2.0-alpha.1` publishes under
the dist-tag `alpha` and as a GitHub prerelease; stable versions use `latest`.
The next merge without a version change releases it as stable.

Releases are serialized and never cancelled, so quick merges ship in order.
If a release fails after the tag exists, rerun it with
`gh workflow run release.yml -f tag=v<version>`. A version that is already
published is not published again. The workflow needs **Allow GitHub Actions to
create and approve pull requests** (repository Settings > Actions > General)
and a `main` ruleset that requires no approving reviews.
