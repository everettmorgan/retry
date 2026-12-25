# ejmorgan-retry

Zero-dependency async retry with composed `AbortSignal`s, hard `totalTimeout` deadlines,
error-aware backoff strategies, jitter modes, HTTP `Retry-After` parsing, and dual ESM/CJS
exports.

## Why `ejmorgan-retry`?

Most retry helpers handle the happy path well enough, then quietly leak timers, ignore deadlines
during slow calls or long sleeps, or fail to cancel underlying I/O when an attempt times out.
`ejmorgan-retry` stays a small, focused primitive while getting the hard semantics right:

- **Composed end-to-end cancellation** — Every attempt receives a single `signal` combining the
  caller's `signal`, per-attempt `timeout`, and overall `totalTimeout`. Pass it straight into
  `fetch()` or DB drivers so timed-out or aborted calls stop immediately instead of leaking zombie
  I/O. External aborts interrupt running attempts even without `timeout`, late rejections are
  suppressed (zero `UnhandledPromiseRejection`), and every timer and abort listener is cleaned up.
- **Hard monotonic `totalTimeout` deadline** — Uses `performance.now()` to bound the entire retry
  sequence across attempts and sleeps. Slow attempts are interrupted on deadline, and if the next
  backoff delay would exceed the remaining budget, `retry()` fails fast before sleeping with the
  last attempt error attached as `TimeoutError.cause`.
- **Production backoff & `Retry-After` out of the box** — Named jitter modes (`"full"`, `"equal"`,
  `"decorrelated"`, `"none"`), error- and history-aware `BackoffStrategy`
  (`{ attempt, error, previousDelayMs, retriesLeft }`), and built-in `backoff.retryAfter()`
  supporting HTTP `Retry-After` (`delay-seconds` and HTTP-date), `Date`, or numeric ms with a
  `maxDelay` cap.
- **Collision-free error semantics** — External aborts reject with `signal.reason` verbatim.
  `ctx.bail(value)` uses an unexported internal sentinel (never collides with
  `DOMException("AbortError")`), `UnretriableError` stops retries from any call depth without
  threading `bail`, and `TimeoutError` separates retriable `kind: "attempt"` from terminal
  `kind: "total"`.
- **Zero dependencies, dual ESM + CJS, runtime-portable** — Zero runtime dependencies and no
  Node-only imports in `src/` (works in Node.js >= 22, Deno, Bun, Cloudflare Workers, and browsers,
  with safe `unref?.()` on both attempt and backoff timers), shipped as both ESM and CJS with `.d.ts`
  declarations for each.

| Feature                            | `ejmorgan-retry` v3                                      | `p-retry` v9             | `async-retry` v1        | `cockatiel` v4             |
| ---------------------------------- | -------------------------------------------------------- | ------------------------ | ----------------------- | -------------------------- |
| Runtime dependencies               | `0`                                                      | `1` (`is-network-error`) | `1` (`retry`)           | `0`                        |
| Module format                      | Dual ESM + CJS                                           | ESM-only                 | CJS-only                | ESM-only                   |
| Composed per-attempt `AbortSignal` | Yes                                                      | Caller signal only       | No                      | Via `wrap(retry, timeout)` |
| Per-attempt + hard `totalTimeout`  | Yes (fails fast before sleep)                            | `maxRetryTime` only      | No                      | Separate timeout policy    |
| Jitter modes + `Retry-After`       | `full`, `equal`, `decorrelated`, `none` + `retryAfter()` | `randomize` boolean      | `randomize` boolean     | Decorrelated / custom      |
| Scope                              | Focused retry primitive                                  | Focused retry primitive  | Focused retry primitive | Full resilience suite      |

Need circuit breakers, bulkheads, or hedging policies? Use `cockatiel`. Want a small,
zero-dependency retry primitive with composed cancellation, hard deadlines, `Retry-After`, and dual
ESM/CJS support? That's what `ejmorgan-retry` is built for.

## Installation

```bash
npm install ejmorgan-retry
```

Supports both ESM (`import`) and CommonJS (`require`).

## Quick Start

```typescript
import { retry } from "ejmorgan-retry";

const data = await retry(async ({ signal }) => {
  const res = await fetch("https://api.example.com/data", { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
});
```

Retries 3 times (up to 4 total attempts) with exponential backoff and full jitter by default.
`signal` combines the caller's `signal`, per-attempt `timeout`, and overall `totalTimeout` so
in-flight I/O cancels cleanly.

## Stopping Early: `bail()` and `UnretriableError`

Use `bail(error)` from the attempt context, or throw `UnretriableError` from any call depth:

```typescript
import { retry, UnretriableError } from "ejmorgan-retry";

const data = await retry(
  async ({ bail, signal }) => {
    const res = await fetch(url, { signal });
    if (res.status === 403) bail(new Error("Forbidden"));
    if (res.status === 404) throw new UnretriableError("Not found");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
  { retries: 5 },
);
```

Both bypass `shouldRetry` and `onRetry`. `bail(value)` rethrows `value` verbatim; `UnretriableError`
rethrows the error instance as-is.

## Backoff Strategies

```typescript
import { retry, backoff } from "ejmorgan-retry";

// Exponential with full, equal, decorrelated, or none jitter (default: full)
await retry(fn, {
  backoff: backoff.exponential({ base: 1000, factor: 2, maxDelay: 30_000, jitter: "decorrelated" }),
});

// Linear
await retry(fn, {
  backoff: backoff.linear({ base: 500, increment: 500, maxDelay: 10_000, jitter: "equal" }),
});

// Constant
await retry(fn, {
  backoff: backoff.constant(2000, { jitter: "none" }),
});

// Respect HTTP Retry-After header (seconds, HTTP-date, Date, or numeric ms), with fallback
await retry(fn, {
  backoff: backoff.retryAfter(backoff.exponential(), { maxDelay: 60_000 }),
});

// Custom error-aware strategy
await retry(fn, {
  backoff: ({ attempt, previousDelayMs, error }) => {
    if (error instanceof RateLimitError) return error.waitMs;
    return previousDelayMs ?? attempt * 500;
  },
});
```

## Cancellation with `AbortSignal`

```typescript
const controller = new AbortController();
setTimeout(() => controller.abort(new Error("cancelled")), 30_000);

const data = await retry(
  async ({ signal }) => {
    const res = await fetch(url, { signal });
    return res.json();
  },
  { retries: 10, signal: controller.signal },
);
```

External aborts interrupt both in-flight attempts (even without `timeout`) and backoff sleeps
immediately, rejecting with `signal.reason` verbatim.

## Timeouts

```typescript
import { retry, TimeoutError } from "ejmorgan-retry";

try {
  await retry(fn, {
    timeout: 5_000, // per-attempt timeout (retriable; TimeoutError.kind === "attempt")
    totalTimeout: 60_000, // hard deadline across attempts + sleeps (terminal; kind === "total")
    retries: 10,
  });
} catch (error) {
  if (error instanceof TimeoutError) {
    console.error(error.kind, error.attempt, error.timeoutMs, error.elapsedMs);
  }
}
```

Uses a monotonic clock (`performance.now()`). If the next backoff delay would meet or exceed the
remaining `totalTimeout` budget, `retry()` fails fast before sleeping with the last attempt error
attached as `error.cause`.

## Hooks: `shouldRetry` and `onRetry`

```typescript
await retry(fn, {
  retries: 5,
  shouldRetry: ({ error, attempt, retriesLeft }) => {
    if (error instanceof TypeError) return false;
    return attempt <= 5 && retriesLeft > 0;
  },
  onRetry: ({ error, attempt, delayMs, remainingMs }) => {
    console.log(
      `Attempt ${attempt} failed (${String(error)}); retrying in ${delayMs}ms`,
      remainingMs,
    );
  },
});
```

## API

### `retry<T>(fn, options?): Promise<T>`

**`fn(context)`** receives `AttemptContext`:

| Property      | Type                        | Description                                                      |
| ------------- | --------------------------- | ---------------------------------------------------------------- |
| `attempt`     | `number`                    | Current attempt number (1-indexed).                              |
| `retriesLeft` | `number`                    | Retries remaining after this attempt (`Infinity` if unbounded).  |
| `signal`      | `AbortSignal`               | Composed signal combining caller `signal`, `timeout`, total cap. |
| `elapsedMs`   | `number`                    | Monotonic ms elapsed since `retry()` began.                      |
| `remainingMs` | `number \| undefined`       | Remaining `totalTimeout` budget in ms, if configured.            |
| `bail(error)` | `(error: unknown) => never` | Immediately abort retries and rethrow `error` verbatim.          |

**`options`** (`RetryOptions`):

| Option         | Type                                                   | Default         | Description                             |
| -------------- | ------------------------------------------------------ | --------------- | --------------------------------------- |
| `retries`      | `number`                                               | `3`             | Non-negative integer or `Infinity`.     |
| `backoff`      | `BackoffStrategy`                                      | `exponential()` | Error-aware delay strategy function.    |
| `signal`       | `AbortSignal`                                          | —               | Caller cancellation signal.             |
| `timeout`      | `number`                                               | —               | Per-attempt timeout in ms (finite > 0). |
| `totalTimeout` | `number`                                               | —               | Hard total deadline in ms (finite > 0). |
| `shouldRetry`  | `(ctx: FailureContext) => boolean \| Promise<boolean>` | —               | Return `false` to stop retrying.        |
| `onRetry`      | `(event: RetryEvent) => void \| Promise<void>`         | —               | Called before sleeping with `delayMs`.  |
| `unref`        | `boolean`                                              | `false`         | Unref attempt and backoff timers.       |

### Backoff Helpers (`backoff.*`)

- `backoff.exponential({ base = 1000, factor = 2, maxDelay = 30000, jitter = "full", random = Math.random })`
  — `jitter`: `"full" | "equal" | "decorrelated" | "none"`.
- `backoff.linear({ base = 1000, increment = 1000, maxDelay = 30000, jitter = "none", random = Math.random })`
  — `jitter`: `"full" | "equal" | "none"`.
- `backoff.constant(delayMs, { jitter = "none", random = Math.random })`
  — `jitter`: `"full" | "equal" | "none"`.
- `backoff.retryAfter(fallback, { extract?, maxDelay?, now = Date.now })`
  — Parses `error.retryAfter`, `error.headers`, or `error.response.headers`.

### Error Classes

- `TimeoutError` — `kind: "attempt" | "total"`, `timeoutMs`, `attempt`, `elapsedMs`, optional `cause`.
- `UnretriableError` — Standard `Error` subclass that terminates retries immediately.

## Migrating from v2.0.0 to v3.0.0

- **`fn(bail, attempt)` -> `fn({ bail, attempt, retriesLeft, signal, elapsedMs, remainingMs })`**
  — Pass `signal` directly to `fetch` or abortable APIs.
- **`backoff(attempt)` -> `backoff({ attempt, error, previousDelayMs, retriesLeft })`**
  — `jitter` changed from `boolean` to `"full" | "equal" | "decorrelated" | "none"`.
- **`shouldRetry(error)` -> `shouldRetry({ error, attempt, retriesLeft, elapsedMs, remainingMs, signal })`**.
- **`onRetry(error, attempt)` -> `onRetry({ error, attempt, retriesLeft, elapsedMs, remainingMs, signal, delayMs })`**.
- **Removed `AbortError`** — External aborts reject with `signal.reason` verbatim; `bail(err)` uses
  an internal sentinel and rethrows `err` verbatim; use `UnretriableError` for thrown permanent errors.
- **Requires Node.js >= 22** and ships dual ESM + CJS exports.

## Legacy 1.x (`Retry` class)

The class-based `Retry` API remains maintained on the `1.x` branch (`ejmorgan-retry@legacy`):

```bash
npm install ejmorgan-retry@legacy
# or
npm install ejmorgan-retry@1
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the full release history, including `v3.0.0` and `v1.2.0`.

## Requirements

Node.js >= 22.

## License

MIT
