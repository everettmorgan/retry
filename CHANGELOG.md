# Changelog

## 1.2.0

First-principles rebuild of the `1.x` `Retry` state machine while preserving full `1.0.6`/`1.1.0`
API compatibility, string `status` values, CommonJS output, and legacy deep imports.

### Fixed

- Preserved `status === "scheduled"` and single-flight `schedule()` multiplexing across
  `resolve($this.reschedule(ms))` calls via a generation guard (`activeRunId`).
- Prevented double settlement and double `attempts` increments when `resolve()` or `reject()` is
  called more than once within an attempt.
- Caught synchronous throws and returned promise rejections inside `context`, settling the active
  run as `"failed"` instead of leaking unhandled rejections.
- Prevented in-flight `resolve()`/`reject()` calls from overwriting `"stopped"` after `stop()`.
- Validated constructor `context` (`TypeError`) and `schedule()`/`reschedule()` delays
  (`RangeError`) upfront — invalid `reschedule()` delays no longer stop an active run.

### Added

- Optional `new Retry(context, { unref })` option to unref internal timers.
- Generic `Retry<T = unknown>` typing.

### Changed

- Migrated dev tooling from Yarn/Mocha/nyc to `npm`, built-in `node:test` + native V8 coverage,
  ESLint 9, Prettier, and TypeScript 5.9 (`erasableSyntaxOnly`, `rewriteRelativeImportExtensions`).

## 1.1.0

Internal modernization of the `Retry` class. No API changes — code written against 1.0.6
continues to work unmodified.

### Changed

- Internals refactored into small single-responsibility collaborators; behavior preserved
  (idempotent `schedule()`, `resolve(retry.reschedule(ms))` chaining, status lifecycle).
- Zero runtime dependencies: dropped `uuid` (uses `node:crypto` `randomUUID`) and the unused
  `dotenv`.
- Improved TypeScript types: `any` widened to `unknown` / string unions. Runtime behavior is
  identical.

### Removed

- Internal console logging ("retrying...attempt #N" with an md5 checksum prefix). The output
  was unconditional and not part of the public API.

## 1.0.6

Last release of the original implementation.
