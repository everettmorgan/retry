import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Retry } from "../src/index.ts";
import { Retry as DeepRetry } from "../src/lib/retry.ts";
import Logger from "../src/lib/logger.ts";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("Retry (legacy 1.x contract)", () => {
  it("runs the 1.0.6 README pattern unmodified: reschedule until 5 attempts, then reject", async () => {
    const retry = new Retry(function (resolve, reject, retry) {
      if (retry.attempts < 5) resolve(retry.reschedule(5));
      else reject("oof!");
    });

    let rejection: unknown;
    await retry
      .schedule()
      .then(() => assert.fail("should have rejected"))
      .catch((err: unknown) => {
        rejection = err;
      });

    assert.equal(rejection, "oof!");
    assert.equal(retry.attempts, 6);
    assert.equal(retry.status, "failed");
  });

  it("resolves with the value passed to resolve()", async () => {
    const retry = new Retry((resolve) => {
      resolve("ok");
    });
    const result = await retry.schedule();
    assert.equal(result, "ok");
    assert.equal(retry.status, "completed");
    assert.equal(retry.attempts, 1);
  });

  it("rejects with the value passed to reject() and reports failed status", async () => {
    const retry = new Retry((_resolve, reject) => {
      reject("nope");
    });
    let rejection: unknown;
    await retry.schedule().catch((err: unknown) => {
      rejection = err;
    });
    assert.equal(rejection, "nope");
    assert.equal(retry.status, "failed");
  });

  it("returns the same in-flight promise when schedule() is called while pending", () => {
    const retry = new Retry((resolve) => {
      resolve(undefined);
    });
    const first = retry.schedule(50);
    const second = retry.schedule(0);
    assert.equal(first, second);
    retry.stop();
  });

  it("creates a fresh run when schedule() is called after completion", async () => {
    let runs = 0;
    const retry = new Retry((resolve) => {
      resolve(++runs);
    });
    await retry.schedule();
    await retry.schedule();
    assert.equal(runs, 2);
    assert.equal(retry.attempts, 2);
  });

  it("stop() cancels a pending run without invoking the context", async () => {
    let invoked = false;
    const retry = new Retry((resolve) => {
      invoked = true;
      resolve(undefined);
    });
    void retry.schedule(20);
    retry.stop();
    await delay(40);
    assert.equal(invoked, false);
    assert.equal(retry.status, "stopped");
    assert.equal(retry.attempts, 0);
  });

  it("resolve(reschedule(ms)) chains the outer promise to the rescheduled run", async () => {
    const retry = new Retry((resolve, _reject, $this) => {
      if ($this.attempts === 0) resolve($this.reschedule(5));
      else resolve("second run");
    });
    const result = await retry.schedule();
    assert.equal(result, "second run");
    assert.equal(retry.attempts, 2);
  });

  it("exposes the 1.0.6 shape: created, uuid, attempts, max_attempts, status", () => {
    const before = Date.now();
    const retry = new Retry((resolve) => {
      resolve(undefined);
    });
    assert.match(retry.uuid, UUID_V4);
    assert.ok(retry.created >= before);
    assert.ok(retry.created <= Date.now());
    assert.equal(retry.attempts, 0);
    assert.equal(retry.max_attempts, undefined);
    assert.equal(retry.status, "idle");
  });

  it("transitions status idle -> scheduled while waiting", () => {
    const retry = new Retry((resolve) => {
      resolve(undefined);
    });
    assert.equal(retry.status, "idle");
    void retry.schedule(50);
    assert.equal(retry.status, "scheduled");
    retry.stop();
  });

  it("supports the public status setter with valid values", () => {
    const retry = new Retry((resolve) => {
      resolve(undefined);
    });
    retry.status = "failed";
    assert.equal(retry.status, "failed");
  });

  it("ignores unknown status values instead of corrupting state", () => {
    const retry = new Retry((resolve) => {
      resolve(undefined);
    });
    (retry as { status: string }).status = "bogus";
    assert.equal(retry.status, "idle");
  });

  it("passes the Retry instance itself as the third context argument", async () => {
    let received: unknown;
    const retry = new Retry((resolve, _reject, $this) => {
      received = $this;
      resolve(undefined);
    });
    await retry.schedule();
    assert.equal(received, retry);
  });
});

describe("Retry (1.2.0 state-machine and error-handling fixes)", () => {
  it("keeps status scheduled during a resolve(reschedule(ms)) backoff window", async () => {
    let statusAfterReschedule: string | undefined;
    const retry = new Retry<string>((resolve, _reject, $this) => {
      if ($this.attempts === 0) {
        resolve($this.reschedule(20));
        statusAfterReschedule = $this.status;
      } else {
        resolve("done");
      }
    });

    const result = await retry.schedule();
    assert.equal(statusAfterReschedule, "scheduled");
    assert.equal(result, "done");
    assert.equal(retry.status, "completed");
    assert.equal(retry.attempts, 2);
  });

  it("multiplexes schedule() calls made during a reschedule() backoff window", async () => {
    let executions = 0;
    let duringBackoff: Promise<string> | undefined;

    const retry = new Retry<string>((resolve, _reject, $this) => {
      executions += 1;
      if (executions === 1) {
        resolve($this.reschedule(25));
        duringBackoff = $this.schedule(0);
      } else {
        resolve("shared");
      }
    });

    const outerPromise = retry.schedule();
    await delay(10);
    const callerDuringBackoff = retry.schedule(0);
    const [outerResult, insideResult, outsideResult] = await Promise.all([
      outerPromise,
      duringBackoff,
      callerDuringBackoff,
    ]);

    assert.equal(duringBackoff, callerDuringBackoff);
    assert.equal(outerResult, "shared");
    assert.equal(insideResult, "shared");
    assert.equal(outsideResult, "shared");
    assert.equal(executions, 2);
  });

  it("rejects schedule() when context throws synchronously", async () => {
    const boom = new Error("sync boom");
    const retry = new Retry(() => {
      throw boom;
    });

    await assert.rejects(
      () => retry.schedule(),
      (err: unknown) => err === boom,
    );
    assert.equal(retry.status, "failed");
    assert.equal(retry.attempts, 1);
  });

  it("rejects schedule() when async context rejects without unhandledRejection", async () => {
    const boom = new Error("async boom");
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const retry = new Retry(async () => {
        await delay(5);
        throw boom;
      });
      await assert.rejects(
        () => retry.schedule(),
        (err: unknown) => err === boom,
      );
      await delay(15);
      assert.equal(retry.status, "failed");
      assert.equal(retry.attempts, 1);
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("settles only once and increments attempts once on duplicate resolve/reject calls", async () => {
    const retry = new Retry<string>((resolve, reject) => {
      resolve("first");
      resolve("second");
      reject(new Error("late reject"));
    });

    const result = await retry.schedule();
    assert.equal(result, "first");
    assert.equal(retry.attempts, 1);
    assert.equal(retry.status, "completed");
  });

  it("prevents late resolve/reject from overwriting stopped status while in flight", async () => {
    let finish!: (value: string) => void;
    const retry = new Retry<string>((resolve) => {
      finish = resolve;
    });

    const run = retry.schedule();
    await delay(10);
    assert.equal(retry.status, "retrying");

    retry.stop();
    assert.equal(retry.status, "stopped");

    finish("late");
    assert.equal(await run, "late");
    assert.equal(retry.status, "stopped");
    assert.equal(retry.attempts, 1);
  });

  it("starts a fresh run when schedule() is called after stop()", async () => {
    let runs = 0;
    const retry = new Retry<number>((resolve) => {
      runs += 1;
      resolve(runs);
    });

    void retry.schedule(50);
    retry.stop();
    assert.equal(retry.status, "stopped");

    const result = await retry.schedule(0);
    assert.equal(result, 1);
    assert.equal(runs, 1);
    assert.equal(retry.status, "completed");
  });

  it("validates constructor context and schedule/reschedule delays", () => {
    assert.throws(() => new Retry("nope" as never), TypeError);

    const retry = new Retry((resolve) => {
      resolve("ok");
    });
    for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => retry.schedule(invalid), RangeError);
    }

    const active = retry.schedule(40);
    assert.equal(retry.status, "scheduled");
    assert.throws(() => retry.reschedule(-5), RangeError);
    assert.equal(retry.status, "scheduled");
    retry.stop();
    void active;
  });

  it("supports unref: true option and cancels cleanly", async () => {
    let invoked = false;
    const retry = new Retry(
      (resolve) => {
        invoked = true;
        resolve("ok");
      },
      { unref: true },
    );
    const keepAlive = setTimeout(() => undefined, 50);
    try {
      const result = await retry.schedule(5);
      assert.equal(result, "ok");
      assert.equal(invoked, true);
    } finally {
      clearTimeout(keepAlive);
    }

    void retry.schedule(50);
    retry.stop();
    assert.equal(retry.status, "stopped");
  });

  it("preserves generic return type Promise<T>", async () => {
    const retry = new Retry<string>((resolve) => {
      resolve("typed");
    });
    const value: string = await retry.schedule();
    assert.equal(value, "typed");
  });
});

describe("legacy deep imports", () => {
  it("still resolves ejmorgan-retry/dist/lib/retry", () => {
    assert.equal(DeepRetry, Retry);
  });

  it("still resolves ejmorgan-retry/dist/lib/logger with the 1.0.x Logger shape", () => {
    const logger = new Logger();
    assert.match(logger.uuid, UUID_V4);
  });

  it("Logger.log emits the 1.0.x [timestamp] [name->prefix] format", () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]): void => {
      lines.push(args.join(" "));
    };
    try {
      const logger = new Logger("Retry", "abc123");
      logger.log("hello", "world");
      const anonymous = new Logger();
      anonymous.set.name("Named");
      anonymous.set.prefix("p1");
      anonymous.log("again");
    } finally {
      console.log = original;
    }
    assert.match(lines[0] ?? "", /^\[.+\] \[Retry->abc123\] hello world$/);
    assert.match(lines[1] ?? "", /^\[.+\] \[Named->p1\] again$/);
  });

  it("Logger falls back to its uuid when unnamed", () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]): void => {
      lines.push(args.join(" "));
    };
    try {
      const logger = new Logger();
      logger.log("x");
      assert.ok((lines[0] ?? "").includes(logger.uuid));
    } finally {
      console.log = original;
    }
  });
});
