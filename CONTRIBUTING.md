# Contributing

Thank you for contributing to `ejmorgan-retry`. Keep changes small, focused, and zero-dependency at
runtime.

## Branches

- **`main`** — Active `3.x` line (Node.js >= 22, dual ESM and CJS).
- **`1.x`** — Legacy `Retry` class line (Node.js >= 14.17 build output, CommonJS).

Branch from the track you intend to change. Do not push directly to `main` or `1.x`.

## Local Checks

Install dependencies with Node.js >= 22:

```bash
npm ci
```

Run the checks before opening a pull request:

```bash
npm run format:check
npm run lint
npm run typecheck
npm run coverage
npm run build
npm run test:exports # use npm run test:smoke on 1.x
```

## Pull Request Process

1. Create a short-lived branch from `main` or `1.x`.
2. Keep each PR focused on one change and add or update tests.
3. Fill out `.github/pull_request_template.md`.
4. Keep your branch up to date with the base branch until all required checks pass:
   - `quality`
   - `test (22.x)`
   - `test (24.x)`
   - `Analyze (javascript-typescript)`
5. Resolve all review threads.
6. Squash-merge the PR. GitHub deletes the head branch automatically.

## Releases and Publishing

1. Open a PR that bumps `version` in `package.json` and updates `CHANGELOG.md`.
2. Merge the PR after checks pass.
3. Publish a GitHub Release tagged `vX.Y.Z` targeting `main` or `1.x`.
   - Mark `1.x` releases as not-Latest.
4. `.github/workflows/publish.yml` runs the checks and calls `npm stage publish` via OIDC Trusted
   Publishing with automatic provenance:
   - `1.x` releases stage for the `legacy` dist-tag.
   - `3.x` releases stage for the `latest` dist-tag.
5. Approve the staged release with 2FA on npmjs.com or with `npm stage approve <id>`.

Release tags (`v*`) are protected against deletion and force-pushes.
