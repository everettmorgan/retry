import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TimeoutError, UnretriableError } from "../src/index.ts";

describe("errors", () => {
  it("constructs TimeoutError with metadata and optional cause", () => {
    const cause = new Error("socket hang up");
    const total = new TimeoutError("total exceeded", {
      kind: "total",
      timeoutMs: 1000,
      attempt: 3,
      elapsedMs: 1005,
      cause,
    });

    assert.ok(total instanceof Error);
    assert.ok(total instanceof TimeoutError);
    assert.equal(total.name, "TimeoutError");
    assert.equal(total.message, "total exceeded");
    assert.equal(total.kind, "total");
    assert.equal(total.timeoutMs, 1000);
    assert.equal(total.attempt, 3);
    assert.equal(total.elapsedMs, 1005);
    assert.equal(total.cause, cause);

    const attempt = new TimeoutError("attempt exceeded", {
      kind: "attempt",
      timeoutMs: 200,
      attempt: 1,
      elapsedMs: 200,
    });
    assert.equal(attempt.cause, undefined);
  });

  it("constructs UnretriableError with name, message, and optional cause", () => {
    const cause = new Error("HTTP 401");
    const err = new UnretriableError("unauthorized", { cause });

    assert.ok(err instanceof Error);
    assert.ok(err instanceof UnretriableError);
    assert.equal(err.name, "UnretriableError");
    assert.equal(err.message, "unauthorized");
    assert.equal(err.cause, cause);
  });
});
