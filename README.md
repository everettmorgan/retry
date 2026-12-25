# ejmorgan-retry

Async retry for JavaScript and TypeScript. Zero dependencies, dual ESM and CJS builds, shared
`AbortSignal` cancellation, hard deadlines, and `Retry-After` support.

## Why `ejmorgan-retry`?

Many retry helpers work until something goes wrong in production. Then they leak timers, run past
deadlines during slow calls or long waits, or leave timed-out requests running. `ejmorgan-retry`
stays small and handles those failure cases cleanly:

- **One signal cancels everything** — Each attempt gets a `signal` that combines your `signal`, the
  attempt `timeout`, and `totalTimeout`. Pass it to `fetch()` or a database client so a timeout or
  cancel stops the call at once. Calling your `signal` stops a running attempt even without
  `timeout`. It ignores late rejections (no `UnhandledPromiseRejection`) and clears every timer and
  abort listener when done.
- **Hard deadlines** — A steady clock (`performance.now()`) bounds the whole run, including waits.
  `retry()` stops slow attempts when `totalTimeout` hits. If the next wait would pass the remaining
  time, it stops right away without waiting and puts the last error in `TimeoutError.cause`.
- **Flexible backoff and `Retry-After`** — Pick `"full"`, `"equal"`, `"decorrelated"`, or `"none"`
  jitter. Write backoff functions that see `{ attempt, error, previousDelayMs, retriesLeft }`. Use
  `backoff.retryAfter()` to follow HTTP `Retry-After` headers (seconds or date), `Date` objects,
  or millisecond numbers, capped by `maxDelay`.
- **Clear errors** — When your `signal` cancels a run, `retry()` rejects with `signal.reason`
  unchanged. `ctx.bail(value)` uses a private internal marker, so it never clashes with
  `DOMException("AbortError")`. Throw `UnretriableError` from any helper to stop retries without
  passing `bail` down. `TimeoutError` marks attempt timeouts as `kind: "attempt"` (retriable) and
  total timeouts as `kind: "total"` (final).
- **Zero dependencies, ESM + CJS, any JS runtime** — `src/` has no dependencies and no Node-only
  imports. It runs in Node.js >= 22, Deno, Bun, Cloudflare Workers, and browsers. With `unref: true`,
  it calls `unref?.()` on both attempt and wait timers. Ships both ESM and CJS builds with `.d.ts`
  types for each.

| Feature                  | `ejmorgan-retry` v3                                      | `p-retry` v9             | `async-retry` v1    | `cockatiel` v4             |
| ------------------------ | -------------------------------------------------------- | ------------------------ | ------------------- | -------------------------- |
| Runtime dependencies     | `0`                                                      | `1` (`is-network-error`) | `1` (`retry`)       | `0`                        |
| Module format            | Dual ESM + CJS                                           | ESM-only                 | CJS-only            | ESM-only                   |
| Per-attempt signal       | Yes                                                      | Caller signal only       | No                  | Via `wrap(retry, timeout)` |
| Attempt + total timeouts | Yes (stops before wait)                                  | `maxRetryTime` only      | No                  | Separate timeout policy    |
| Jitter + `Retry-After`   | `full`, `equal`, `decorrelated`, `none` + `retryAfter()` | `randomize` boolean      | `randomize` boolean | Decorrelated / custom      |
| Scope                    | Retry only                                               | Retry only               | Retry only          | Full fault-handling suite  |

Need circuit breakers, bulkheads, or hedging? Use `cockatiel`. Need only retries with real
cancellation, hard deadlines, `Retry-After`, and both ESM and CJS? Use `ejmorgan-retry`.

## Installation

```bash
npm install ejmorgan-retry
```

Works with both `import` (ESM) and `require` (CommonJS).

## Quick Start

```typescript
import { retry } from "ejmorgan-retry";

const data = await retry(async ({ signal }) => {
  const res = await fetch("https://api.example.com/data", { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
});
```

By default, `retry()` retries 3 times (up to 4 tries total) with exponential backoff and full
jitter. `signal` combines your `signal`, `timeout`, and `totalTimeout` to cancel running calls.

## Stopping Early: `bail()` and `UnretriableError`

Call `bail(error)` from the attempt context, or throw `UnretriableError` from anywhere inside `fn`:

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

Neither calls `shouldRetry` or `onRetry`. `retry()` rethrows the exact value passed to `bail()`,
and rethrows `UnretriableError` unchanged.

## Backoff Strategies

```typescript
import { retry, backoff } from "ejmorgan-retry";

// Exponential with "full", "equal", "decorrelated", or "none" jitter (default: "full")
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

// Follow HTTP Retry-After headers (seconds or date), Date objects, or ms numbers
await retry(fn, {
  backoff: backoff.retryAfter(backoff.exponential(), { maxDelay: 60_000 }),
});

// Custom strategy using the error and prior delay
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

Your `signal` stops both running attempts (even without `timeout`) and waits at once. `retry()`
rejects with `signal.reason` unchanged.

## Timeouts

```typescript
import { retry, TimeoutError } from "ejmorgan-retry";

try {
  await retry(fn, {
    timeout: 5_000, // per-attempt limit (retriable; TimeoutError.kind === "attempt")
    totalTimeout: 60_000, // hard limit across attempts and waits (final; kind === "total")
    retries: 10,
  });
} catch (error) {
  if (error instanceof TimeoutError) {
    console.error(error.kind, error.attempt, error.timeoutMs, error.elapsedMs);
  }
}
```

Uses a steady clock (`performance.now()`). If the next wait would meet or pass the remaining
`totalTimeout`, `retry()` stops right away and puts the last attempt error in `error.cause`.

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

| Property      | Type                        | Description                                                    |
| ------------- | --------------------------- | -------------------------------------------------------------- |
| `attempt`     | `number`                    | Current attempt number (starts at 1).                          |
| `retriesLeft` | `number`                    | Retries left after this attempt (`Infinity` if unlimited).     |
| `signal`      | `AbortSignal`               | Signal combining your `signal`, `timeout`, and `totalTimeout`. |
| `elapsedMs`   | `number`                    | Steady-clock ms since `retry()` started.                       |
| `remainingMs` | `number \| undefined`       | Remaining `totalTimeout` budget in ms, if set.                 |
| `bail(error)` | `(error: unknown) => never` | Stops retrying at once and rethrows `error` unchanged.         |

**`options`** (`RetryOptions`):

| Option         | Type                                                   | Default         | Description                             |
| -------------- | ------------------------------------------------------ | --------------- | --------------------------------------- |
| `retries`      | `number`                                               | `3`             | Non-negative integer or `Infinity`.     |
| `backoff`      | `BackoffStrategy`                                      | `exponential()` | Function that returns the next wait ms. |
| `signal`       | `AbortSignal`                                          | —               | Your cancellation signal.               |
| `timeout`      | `number`                                               | —               | Per-attempt limit in ms (finite > 0).   |
| `totalTimeout` | `number`                                               | —               | Hard total limit in ms (finite > 0).    |
| `shouldRetry`  | `(ctx: FailureContext) => boolean \| Promise<boolean>` | —               | Return `false` to stop retrying.        |
| `onRetry`      | `(event: RetryEvent) => void \| Promise<void>`         | —               | Runs before each wait with `delayMs`.   |
| `unref`        | `boolean`                                              | `false`         | Calls `unref?.()` on all timers.        |

### Backoff Helpers (`backoff.*`)

- `backoff.exponential({ base = 1000, factor = 2, maxDelay = 30000, jitter = "full", random = Math.random })`
  — `jitter`: `"full" | "equal" | "decorrelated" | "none"`.
- `backoff.linear({ base = 1000, increment = 1000, maxDelay = 30000, jitter = "none", random = Math.random })`
  — `jitter`: `"full" | "equal" | "none"`.
- `backoff.constant(delayMs, { jitter = "none", random = Math.random })`
  — `jitter`: `"full" | "equal" | "none"`.
- `backoff.retryAfter(fallback, { extract?, maxDelay?, now = Date.now })`
  — Reads `error.retryAfter`, `error.headers`, or `error.response.headers`.

### Error Classes

- `TimeoutError` — `kind: "attempt" | "total"`, `timeoutMs`, `attempt`, `elapsedMs`, optional `cause`.
- `UnretriableError` — `Error` subclass that stops retries at once.

## Migrating from v2.0.0 to v3.0.0

- **`fn(bail, attempt)` -> `fn({ bail, attempt, retriesLeft, signal, elapsedMs, remainingMs })`**
  — Pass `signal` to `fetch` or other abortable APIs.
- **`backoff(attempt)` -> `backoff({ attempt, error, previousDelayMs, retriesLeft })`**
  — `jitter` takes `"full" | "equal" | "decorrelated" | "none"` instead of a boolean.
- **`shouldRetry(error)` -> `shouldRetry({ error, attempt, retriesLeft, elapsedMs, remainingMs, signal })`**.
- **`onRetry(error, attempt)` -> `onRetry({ error, attempt, retriesLeft, elapsedMs, remainingMs, signal, delayMs })`**.
- **Removed `AbortError`** — Cancels reject with `signal.reason` unchanged. `bail(err)` uses a
  private marker and rethrows `err` unchanged. Use `UnretriableError` when throwing a permanent error.
- **Requires Node.js >= 22** and ships both ESM and CJS builds.

## Legacy 1.x (`Retry` class)

The `1.x` branch keeps the class-based `Retry` API (`ejmorgan-retry@legacy`):

```bash
npm install ejmorgan-retry@legacy
# or
npm install ejmorgan-retry@1
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the release history, including `v3.0.0` and `v1.2.0`.

## Requirements

Node.js >= 22.

## License

MIT
