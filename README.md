# ejmorgan-retry (1.x legacy line)

> [!NOTE]
> This is the legacy `1.x` line (`ejmorgan-retry@legacy`), preserving backward compatibility with
> `1.0.6` and `1.1.0`. The redesigned `v3.0.0` async API lives on the `main` branch.

A simple and lightweight package to retry various execution contexts. Zero runtime dependencies.

## Installation

```bash
npm install ejmorgan-retry@legacy
# or
npm install ejmorgan-retry@1
```

## Usage

### Basic

```javascript
const { Retry } = require("ejmorgan-retry");

const retry = new Retry(function (resolve, reject, retry) {
  if (retry.attempts < 5) resolve(retry.reschedule(2000));
  else reject("oof!");
});

retry
  .schedule()
  .then((ok) => console.log(ok))
  .catch((err) => console.error(err));
```

### Optional `unref` timer option (1.2.0+)

```javascript
const retry = new Retry(context, { unref: true });
```

## API

### `new Retry<T = unknown>(context, options?)`

- `context(resolve, reject, $this)` — Synchronous or async function executed on each attempt. Sync
  throws and returned promise rejections are caught and reject the active run cleanly.
- `options.unref` — Optional boolean. When `true`, internal timers call `.unref?.()` so they do not
  keep the Node.js event loop alive.

| Member            | Type                                                                          | Notes                                                                   |
| ----------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `schedule(time?)` | `(time?: number) => Promise<T>`                                               | Schedules execution in `time` ms; returns in-flight promise if pending. |
| `reschedule(ms)`  | `(newTime: number) => Promise<T>`                                             | Validates delay, cancels pending run, and schedules a new run.          |
| `stop()`          | `() => void`                                                                  | Cancels the scheduled run and invalidates late state transitions.       |
| `status`          | `"idle" \| "scheduled" \| "retrying" \| "completed" \| "failed" \| "stopped"` | Current lifecycle status (setter ignores unknown values).               |
| `attempts`        | `number` (read-only)                                                          | Number of settled attempts.                                             |
| `created`         | `number` (read-only)                                                          | Timestamp (ms) when the instance was created.                           |
| `uuid`            | `string` (read-only)                                                          | Unique id (UUID v4).                                                    |
| `max_attempts`    | `number \| undefined`                                                         | Not enforced internally; kept for 1.0.x compatibility.                  |

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the `v1.2.0` state-machine, error-handling, validation, and
tooling fixes while keeping `1.0.6`/`1.1.0` compatibility.

## Requirements

Node.js >= 14.17 (CommonJS build output). Development and tests require Node.js >= 22.

## License

MIT
