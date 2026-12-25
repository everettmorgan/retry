import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, it } from "node:test";
import { retry, backoff, TimeoutError, UnretriableError } from "../src/index.ts";
import { runRetry } from "../src/retry.ts";
import type { BackoffContext, FailureContext, RetryEvent } from "../src/types.ts";
import { FakeClock, flushMicrotasks } from "./helpers/fake-clock.ts";

describe("retry (FakeClock deterministic suite)", () => {
  it("succeeds on the first attempt and populates AttemptContext", async () => {
    const clock = new FakeClock();
    let seenAttempt = 0;
    let seenRetriesLeft = -1;
    let seenElapsed = -1;
    let seenRemaining: number | undefined = 999;

    const result = await runRetry(
      (ctx) => {
        seenAttempt = ctx.attempt;
        seenRetriesLeft = ctx.retriesLeft;
        seenElapsed = ctx.elapsedMs;
        seenRemaining = ctx.remainingMs;
        assert.equal(ctx.signal.aborted, false);
        return "ok";
      },
      {},
      clock,
    );

    assert.equal(result, "ok");
    assert.equal(seenAttempt, 1);
    assert.equal(seenRetriesLeft, 3);
    assert.equal(seenElapsed, 0);
    assert.equal(seenRemaining, undefined);
    assert.equal(clock.pendingCount, 0);
  });

  it("retries the exact configured number of times before throwing the last error", async () => {
    const clock = new FakeClock();
    const seen: { attempt: number; retriesLeft: number }[] = [];
    const lastErr = new Error("final boom");

    const promise = runRetry(
      (ctx) => {
        seen.push({ attempt: ctx.attempt, retriesLeft: ctx.retriesLeft });
        throw ctx.attempt === 4 ? lastErr : new Error(`fail-${ctx.attempt}`);
      },
      { retries: 3, backoff: backoff.constant(100) },
      clock,
    );
    const assertion = assert.rejects(
      () => promise,
      (err: unknown) => err === lastErr,
    );
    await clock.advance(300);
    await assertion;

    assert.deepEqual(seen, [
      { attempt: 1, retriesLeft: 3 },
      { attempt: 2, retriesLeft: 2 },
      { attempt: 3, retriesLeft: 1 },
      { attempt: 4, retriesLeft: 0 },
    ]);
    assert.equal(clock.pendingCount, 0);
  });

  it("does not retry when retries is 0", async () => {
    const clock = new FakeClock();
    let attempts = 0;
    await assert.rejects(
      () =>
        runRetry(
          () => {
            attempts += 1;
            throw new Error("once");
          },
          { retries: 0 },
          clock,
        ),
      /once/,
    );
    assert.equal(attempts, 1);
  });

  it("supports retries: Infinity until success", async () => {
    const clock = new FakeClock();
    let attempts = 0;
    const promise = runRetry(
      (ctx) => {
        attempts += 1;
        assert.equal(ctx.retriesLeft, Number.POSITIVE_INFINITY);
        if (attempts < 6) {
          throw new Error("not yet");
        }
        return "recovered";
      },
      { retries: Number.POSITIVE_INFINITY, backoff: backoff.constant(10) },
      clock,
    );
    await clock.advance(50);
    assert.equal(await promise, "recovered");
    assert.equal(attempts, 6);
  });

  it("passes previousDelayMs into backoff on subsequent retries", async () => {
    const clock = new FakeClock();
    const contexts: BackoffContext[] = [];
    const strategy = (ctx: BackoffContext): number => {
      contexts.push(ctx);
      return ctx.attempt * 25;
    };

    const promise = runRetry(
      (ctx) => {
        throw new Error(`e${ctx.attempt}`);
      },
      { retries: 3, backoff: strategy },
      clock,
    );
    const assertion = assert.rejects(() => promise, /e4/);
    await clock.advance(150);
    await assertion;

    assert.deepEqual(
      contexts.map((c) => ({ attempt: c.attempt, prev: c.previousDelayMs, left: c.retriesLeft })),
      [
        { attempt: 1, prev: undefined, left: 3 },
        { attempt: 2, prev: 25, left: 2 },
        { attempt: 3, prev: 50, left: 1 },
      ],
    );
  });

  it("handles pre-aborted signals with Error, custom string, and default DOMException", async () => {
    const clock = new FakeClock();
    for (const reason of [new Error("cancelled"), "custom-reason", { code: "STOP" }, undefined]) {
      const controller = new AbortController();
      if (reason === undefined) {
        controller.abort();
      } else {
        controller.abort(reason);
      }
      let called = false;
      await assert.rejects(
        () =>
          runRetry(
            () => {
              called = true;
              return "no";
            },
            { signal: controller.signal },
            clock,
          ),
        (err: unknown) => err === controller.signal.reason,
      );
      assert.equal(called, false);
    }
  });

  it("aborts mid-attempt immediately WITHOUT timeout and aborts ctx.signal", async () => {
    const clock = new FakeClock();
    const controller = new AbortController();
    const reason = new Error("abort-no-timeout");
    let attemptSignal: AbortSignal | undefined;

    const promise = runRetry(
      (ctx) => {
        attemptSignal = ctx.signal;
        return new Promise<string>(() => undefined);
      },
      { signal: controller.signal },
      clock,
    );

    await flushMicrotasks();
    assert.equal(attemptSignal?.aborted, false);
    assert.equal(getEventListeners(controller.signal, "abort").length, 1);

    controller.abort(reason);
    await assert.rejects(
      () => promise,
      (err: unknown) => err === reason,
    );
    assert.equal(attemptSignal.aborted, true);
    assert.equal(attemptSignal.reason, reason);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  it("aborts mid-attempt WITH timeout, returning signal.reason verbatim and clearing timer", async () => {
    const clock = new FakeClock();
    const controller = new AbortController();
    const reason = "string-abort-reason";
    let attemptSignal: AbortSignal | undefined;

    const promise = runRetry(
      (ctx) => {
        attemptSignal = ctx.signal;
        return new Promise<string>(() => undefined);
      },
      { timeout: 500, signal: controller.signal },
      clock,
    );

    await flushMicrotasks();
    assert.equal(clock.pendingCount, 1);
    controller.abort(reason);

    await assert.rejects(
      () => promise,
      (err: unknown) => err === reason,
    );
    assert.equal(attemptSignal?.aborted, true);
    assert.equal(clock.pendingCount, 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  it("aborts during backoff sleep immediately with signal.reason verbatim", async () => {
    const clock = new FakeClock();
    const controller = new AbortController();
    const promise = runRetry(
      () => {
        throw new Error("transient");
      },
      { retries: 5, backoff: backoff.constant(10_000), signal: controller.signal },
      clock,
    );

    await flushMicrotasks();
    assert.equal(clock.pendingCount, 1);
    assert.equal(getEventListeners(controller.signal, "abort").length, 1);

    controller.abort("sleep-stop");
    await assert.rejects(
      () => promise,
      (err: unknown) => err === "sleep-stop",
    );
    assert.equal(clock.pendingCount, 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });

  it("stops with signal.reason if aborted during async shouldRetry or onRetry", async () => {
    const clock = new FakeClock();
    const c1 = new AbortController();
    await assert.rejects(
      () =>
        runRetry(
          () => {
            throw new Error("fail");
          },
          {
            signal: c1.signal,
            shouldRetry: async () => {
              c1.abort("in-should-retry");
              return true;
            },
          },
          clock,
        ),
      (err: unknown) => err === "in-should-retry",
    );

    const c2 = new AbortController();
    await assert.rejects(
      () =>
        runRetry(
          () => {
            throw new Error("fail");
          },
          {
            signal: c2.signal,
            onRetry: async () => {
              c2.abort("in-on-retry");
            },
          },
          clock,
        ),
      (err: unknown) => err === "in-on-retry",
    );
  });

  it("swallows late rejections from timed-out or aborted attempts with zero unhandledRejection", async () => {
    const clock = new FakeClock();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      let rejectLate!: (err: unknown) => void;
      const promise = runRetry(
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectLate = reject;
          }),
        { retries: 0, timeout: 50 },
        clock,
      );
      const assertion = assert.rejects(() => promise, TimeoutError);
      await clock.advance(50);
      await assertion;

      rejectLate(new Error("late failure"));
      await flushMicrotasks();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("enforces per-attempt timeout, aborts ctx.signal, and retries", async () => {
    const clock = new FakeClock();
    const signals: AbortSignal[] = [];
    const errors: unknown[] = [];

    const promise = runRetry(
      (ctx) => {
        signals.push(ctx.signal);
        if (ctx.attempt === 1) {
          return new Promise<string>(() => undefined);
        }
        return "second-ok";
      },
      {
        retries: 2,
        timeout: 100,
        backoff: backoff.constant(50),
        onRetry: (event) => {
          errors.push(event.error);
        },
      },
      clock,
    );

    await clock.advance(100);
    assert.equal(signals[0]?.aborted, true);
    assert.ok(errors[0] instanceof TimeoutError);
    assert.equal(errors[0].kind, "attempt");
    assert.equal(errors[0].timeoutMs, 100);
    assert.equal(errors[0].attempt, 1);
    assert.equal(errors[0].elapsedMs, 100);

    await clock.advance(50);
    assert.equal(await promise, "second-ok");
    assert.equal(signals[1]?.aborted, false);
    assert.equal(clock.pendingCount, 0);
  });

  it("interrupts a slow attempt on totalTimeout without per-attempt timeout and does not retry", async () => {
    const clock = new FakeClock();
    let attempts = 0;
    let attemptSignal: AbortSignal | undefined;

    const promise = runRetry(
      (ctx) => {
        attempts += 1;
        attemptSignal = ctx.signal;
        return new Promise<string>(() => undefined);
      },
      { retries: 5, totalTimeout: 120 },
      clock,
    );

    const assertion = assert.rejects(
      () => promise,
      (err: unknown) => {
        assert.ok(err instanceof TimeoutError);
        assert.equal(err.kind, "total");
        assert.equal(err.timeoutMs, 120);
        assert.equal(err.attempt, 1);
        assert.equal(err.elapsedMs, 120);
        return true;
      },
    );

    await clock.advance(120);
    await assertion;
    assert.equal(attempts, 1);
    assert.equal(attemptSignal?.aborted, true);
    assert.equal(clock.pendingCount, 0);
  });

  it("fails fast before sleeping when backoff delay exceeds remaining totalTimeout budget", async () => {
    const clock = new FakeClock();
    const attemptErr = new Error("upstream 503");
    let onRetryCalled = false;

    await assert.rejects(
      () =>
        runRetry(
          () => {
            throw attemptErr;
          },
          {
            retries: 5,
            totalTimeout: 100,
            backoff: backoff.constant(200),
            onRetry: () => {
              onRetryCalled = true;
            },
          },
          clock,
        ),
      (err: unknown) => {
        assert.ok(err instanceof TimeoutError);
        assert.equal(err.kind, "total");
        assert.equal(err.cause, attemptErr);
        return true;
      },
    );

    assert.equal(onRetryCalled, false);
    assert.equal(clock.pendingCount, 0);
  });

  it("distinguishes attempt timeout from total timeout when both are configured", async () => {
    const clock = new FakeClock();
    const seenRemaining: (number | undefined)[] = [];
    const onRetryKinds: string[] = [];

    const promise = runRetry(
      (ctx) => {
        seenRemaining.push(ctx.remainingMs);
        return new Promise<string>(() => undefined);
      },
      {
        retries: 5,
        timeout: 80,
        totalTimeout: 150,
        backoff: backoff.constant(20),
        onRetry: (event) => {
          assert.ok(event.error instanceof TimeoutError);
          onRetryKinds.push(event.error.kind);
        },
      },
      clock,
    );

    const assertion = assert.rejects(
      () => promise,
      (err: unknown) => {
        assert.ok(err instanceof TimeoutError);
        assert.equal(err.kind, "total");
        assert.equal(err.attempt, 2);
        return true;
      },
    );

    await clock.advance(150);
    await assertion;

    assert.deepEqual(onRetryKinds, ["attempt"]);
    assert.deepEqual(seenRemaining, [150, 50]);
    assert.equal(clock.pendingCount, 0);
  });

  it("applies unref: true to both attempt timeout timers and backoff sleep timers", async () => {
    const clock = new FakeClock();
    const promise = runRetry(
      (ctx) => {
        if (ctx.attempt === 1) {
          return new Promise<string>(() => undefined);
        }
        return "done";
      },
      { retries: 1, timeout: 50, backoff: backoff.constant(30), unref: true },
      clock,
    );

    await clock.advance(80);
    assert.equal(await promise, "done");
    assert.equal(clock.unrefCount, 3);
  });

  it("stops immediately on ctx.bail() and rethrows exact value without calling hooks", async () => {
    const clock = new FakeClock();
    let shouldRetryCalled = false;
    let onRetryCalled = false;
    const payload = { code: "FORBIDDEN" };

    await assert.rejects(
      () =>
        runRetry(
          (ctx) => {
            ctx.bail(payload);
          },
          {
            retries: 5,
            shouldRetry: () => {
              shouldRetryCalled = true;
              return true;
            },
            onRetry: () => {
              onRetryCalled = true;
            },
          },
          clock,
        ),
      (err: unknown) => err === payload,
    );

    assert.equal(shouldRetryCalled, false);
    assert.equal(onRetryCalled, false);
  });

  it("stops immediately on UnretriableError thrown at any depth without calling hooks", async () => {
    const clock = new FakeClock();
    let shouldRetryCalled = false;
    let onRetryCalled = false;
    const cause = new Error("bad credentials");
    const fatal = new UnretriableError("stop now", { cause });

    function helper(): never {
      throw fatal;
    }

    await assert.rejects(
      () =>
        runRetry(
          () => helper(),
          {
            retries: 5,
            shouldRetry: () => {
              shouldRetryCalled = true;
              return true;
            },
            onRetry: () => {
              onRetryCalled = true;
            },
          },
          clock,
        ),
      (err: unknown) => err === fatal && (err as UnretriableError).cause === cause,
    );

    assert.equal(shouldRetryCalled, false);
    assert.equal(onRetryCalled, false);
  });

  it("passes full FailureContext and RetryEvent to shouldRetry and onRetry hooks", async () => {
    const clock = new FakeClock();
    const failureContexts: FailureContext[] = [];
    const retryEvents: RetryEvent[] = [];

    const promise = runRetry(
      (ctx) => {
        if (ctx.attempt === 2) {
          throw new TypeError("stop here");
        }
        throw new RangeError("retry me");
      },
      {
        retries: 4,
        backoff: backoff.constant(40),
        shouldRetry: async (ctx) => {
          failureContexts.push(ctx);
          return ctx.error instanceof RangeError;
        },
        onRetry: async (event) => {
          retryEvents.push(event);
        },
      },
      clock,
    );

    const assertion = assert.rejects(() => promise, TypeError);
    await clock.advance(40);
    await assertion;

    assert.equal(failureContexts.length, 2);
    assert.equal(failureContexts[0]?.attempt, 1);
    assert.equal(failureContexts[0].retriesLeft, 4);
    assert.equal(retryEvents.length, 1);
    assert.equal(retryEvents[0]?.delayMs, 40);
    assert.equal(retryEvents[0].attempt, 1);
  });

  it("re-checks totalTimeout after async onRetry delays past the deadline", async () => {
    const clock = new FakeClock();
    await assert.rejects(
      () =>
        runRetry(
          () => {
            throw new Error("boom");
          },
          {
            retries: 3,
            totalTimeout: 100,
            backoff: backoff.constant(50),
            onRetry: async () => {
              await clock.advance(60);
            },
          },
          clock,
        ),
      (err: unknown) => err instanceof TimeoutError && err.kind === "total",
    );
  });

  it("validates options upfront and rejects invalid custom backoff delays", async () => {
    const clock = new FakeClock();
    await assert.rejects(() => runRetry("nope" as never, {}, clock), TypeError);
    await assert.rejects(() => runRetry(() => 1, { retries: -1 }, clock), RangeError);
    await assert.rejects(() => runRetry(() => 1, { retries: 1.5 }, clock), RangeError);
    await assert.rejects(() => runRetry(() => 1, { retries: Number.NaN }, clock), RangeError);
    await assert.rejects(() => runRetry(() => 1, { timeout: 0 }, clock), RangeError);
    await assert.rejects(() => runRetry(() => 1, { timeout: -5 }, clock), RangeError);
    await assert.rejects(
      () => runRetry(() => 1, { timeout: Number.POSITIVE_INFINITY }, clock),
      RangeError,
    );
    await assert.rejects(() => runRetry(() => 1, { totalTimeout: 0 }, clock), RangeError);
    await assert.rejects(() => runRetry(() => 1, { backoff: "bad" as never }, clock), TypeError);
    await assert.rejects(
      () => runRetry(() => 1, { shouldRetry: "bad" as never }, clock),
      TypeError,
    );
    await assert.rejects(() => runRetry(() => 1, { onRetry: "bad" as never }, clock), TypeError);

    await assert.rejects(
      () =>
        runRetry(
          () => {
            throw new Error("fail");
          },
          { backoff: () => -10 },
          clock,
        ),
      RangeError,
    );
    await assert.rejects(
      () =>
        runRetry(
          () => {
            throw new Error("fail");
          },
          { backoff: () => Number.NaN },
          clock,
        ),
      RangeError,
    );
  });
});

describe("retry (real SYSTEM_CLOCK integration)", () => {
  it("retries with real timers and reports monotonic elapsedMs", async () => {
    let attempts = 0;
    const elapsed: number[] = [];
    const result = await retry(
      (ctx) => {
        attempts += 1;
        elapsed.push(ctx.elapsedMs);
        if (attempts < 3) {
          throw new Error("transient");
        }
        return "live-ok";
      },
      { retries: 3, backoff: backoff.constant(10) },
    );

    assert.equal(result, "live-ok");
    assert.equal(attempts, 3);
    assert.ok((elapsed[2] ?? 0) >= (elapsed[0] ?? 0));
  });

  it("supports real unref: true while event loop is kept alive", async () => {
    const keepAlive = setTimeout(() => undefined, 60);
    try {
      let attempts = 0;
      const result = await retry(
        () => {
          attempts += 1;
          if (attempts < 2) {
            throw new Error("once");
          }
          return "unreffed-ok";
        },
        { retries: 2, timeout: 100, backoff: backoff.constant(10), unref: true },
      );
      assert.equal(result, "unreffed-ok");
    } finally {
      clearTimeout(keepAlive);
    }
  });

  it("cancels real sleep cleanly with zero lingering abort listeners", async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new Error("real-cancel"));
    }, 15);
    try {
      await assert.rejects(
        () =>
          retry(
            () => {
              throw new Error("transient");
            },
            {
              retries: 5,
              backoff: backoff.constant(5_000),
              signal: controller.signal,
              unref: true,
            },
          ),
        /real-cancel/,
      );
      assert.equal(getEventListeners(controller.signal, "abort").length, 0);
    } finally {
      clearTimeout(timer);
    }
  });
});
