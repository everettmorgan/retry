# Changelog

## 3.0.0

First-principles redesign of the async retry library. Dual ESM + CJS exports, zero runtime
dependencies, strict input validation, composed per-attempt `AbortSignal`s, and hard deadline
enforcement.

### Breaking changes

- `retry(fn, options)` now passes a single `AttemptContext` object:
  `{ attempt, retriesLeft, signal, elapsedMs, remainingMs, bail }`.
- `BackoffStrategy` now receives `BackoffContext`:
  `{ attempt, error, previousDelayMs, retriesLeft }`.
- `jitter` options changed from `boolean` to `"full" | "equal" | "decorrelated" | "none"`
  (`"decorrelated"` is available on `backoff.exponential()`).
- `shouldRetry` now receives `FailureContext` and `onRetry` now receives `RetryEvent` (including
  computed `delayMs`).
- Removed `AbortError`. External `AbortSignal` cancellations reject with `signal.reason` verbatim;
  `bail(value)` uses an internal sentinel and rethrows `value` verbatim.
- `TimeoutError` now requires metadata details (`kind`, `timeoutMs`, `attempt`, `elapsedMs`,
  optional `cause`).
- Requires Node.js >= 22.

### Added

- Composed per-attempt `AbortSignal` combining caller `signal`, per-attempt `timeout`, and
  `totalTimeout`.
- Hard `totalTimeout` enforcement using monotonic `performance.now()`: interrupts in-flight
  attempts directly and fails fast before sleeping if remaining budget cannot fit the backoff.
- `UnretriableError` for stopping retries from nested helpers without bypassing `bail()`.
- `backoff.retryAfter(fallback, options)` helper supporting HTTP `Retry-After` headers
  (`delay-seconds` and HTTP-date), `Date` objects, and numeric milliseconds.
- Decorrelated jitter mode, injected `random` for deterministic testing, and overflow-safe
  exponential calculation.
- Upfront `TypeError` / `RangeError` validation for all `retry()` and `backoff.*()` options and
  returned backoff delays.
- Dual ESM + CJS build via pure `tsc` with strict `exports` map and `.d.ts` verification.

### Fixed

- External `AbortSignal` now cancels in-flight attempts even when `timeout` is not set.
- Eliminated `UnhandledPromiseRejection` leaks from late rejections after timeout or abort.
- Applied `unref: true` to both per-attempt timeout timers and backoff sleep timers.
- Eliminated inconsistent `AbortError` unwrapping between attempt aborts and sleep aborts.

### Changed

- Migrated dev toolchain from Yarn/Mocha/nyc to `npm`, built-in `node:test` + native V8 coverage,
  ESLint 9, Prettier, and TypeScript 5.9 (`erasableSyntaxOnly`, `verbatimModuleSyntax`,
  `rewriteRelativeImportExtensions`).

## 2.0.0

Complete API redesign. The class-based `Retry` API is replaced by a single async `retry()`
function. Legacy consumers should stay on the `1.x` line (`npm install ejmorgan-retry@1`),
which remains maintained on the `1.x` branch.

### Breaking changes

- Removed the `Retry` class. Use `retry(fn, options)` instead.
- Added an `exports` map: deep imports (e.g. `ejmorgan-retry/dist/lib/retry`) are no longer
  supported.
- Requires Node.js >= 18.

### Added

- `retry<T>(fn, options)` with `retries`, `backoff`, `signal` (AbortSignal), per-attempt
  `timeout`, `totalTimeout`, `shouldRetry`, `onRetry`, and `unref` options.
- `bail(error)` callback to stop retrying immediately.
- Backoff strategies: `backoff.exponential()` (full jitter, default), `backoff.linear()`,
  `backoff.constant()`.
- `AbortError` and `TimeoutError` error classes.
- Zero runtime dependencies (dropped `uuid` and `dotenv`).

## 1.2.0

First-principles rebuild of the `1.x` `Retry` state machine on the `1.x` branch while preserving
full `1.0.6`/`1.1.0` API compatibility.

### Fixed

- Preserved `status === "scheduled"` and single-flight `schedule()` multiplexing across
  `resolve($this.reschedule(ms))` calls via a generation guard.
- Prevented double settlement and double `attempts` increments on duplicate `resolve()`/`reject()`.
- Caught synchronous throws and returned promise rejections inside `context`.
- Prevented late `resolve()`/`reject()` from overwriting `"stopped"` after `stop()`.
- Validated constructor `context` and `schedule()`/`reschedule()` delays upfront.

### Added

- Optional `new Retry(context, { unref })` option and generic `Retry<T = unknown>` typing.

### Changed

- Migrated `1.x` dev tooling to `npm`, built-in `node:test`, ESLint 9, Prettier, and TypeScript 5.9.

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
