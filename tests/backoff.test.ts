import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { backoff } from "../src/index.ts";
import type { BackoffContext } from "../src/types.ts";

function ctx(overrides: Partial<BackoffContext> = {}): BackoffContext {
  return {
    attempt: 1,
    error: new Error("fail"),
    previousDelayMs: undefined,
    retriesLeft: 3,
    ...overrides,
  };
}

describe("backoff", () => {
  describe("exponential", () => {
    it("computes defaults without jitter and caps at maxDelay", () => {
      const strategy = backoff.exponential({ jitter: "none" });
      assert.equal(strategy(ctx({ attempt: 1 })), 1000);
      assert.equal(strategy(ctx({ attempt: 2 })), 2000);
      assert.equal(strategy(ctx({ attempt: 3 })), 4000);
      assert.equal(strategy(ctx({ attempt: 4 })), 8000);
      assert.equal(strategy(ctx({ attempt: 5 })), 16000);
      assert.equal(strategy(ctx({ attempt: 6 })), 30000);
    });

    it("is overflow-safe for base 0 and very large attempt numbers", () => {
      const zero = backoff.exponential({ base: 0, factor: 2, maxDelay: 1000, jitter: "none" });
      assert.equal(zero(ctx({ attempt: 2000 })), 0);

      const huge = backoff.exponential({ base: 100, factor: 2, maxDelay: 5000, jitter: "none" });
      assert.equal(huge(ctx({ attempt: 2000 })), 5000);
    });

    it("supports full, equal, and decorrelated jitter deterministically", () => {
      const full = backoff.exponential({ base: 100, jitter: "full", random: () => 0.5 });
      assert.equal(full(ctx({ attempt: 1 })), 50);

      const fullZero = backoff.exponential({ base: 0, jitter: "full", random: () => 0.5 });
      assert.equal(fullZero(ctx({ attempt: 1 })), 0);

      const equal = backoff.exponential({ base: 100, jitter: "equal", random: () => 0 });
      assert.equal(equal(ctx({ attempt: 1 })), 50);

      const equalMax = backoff.exponential({ base: 100, jitter: "equal", random: () => 0.999999 });
      assert.equal(equalMax(ctx({ attempt: 1 })), 100);

      const decorrelated = backoff.exponential({
        base: 100,
        maxDelay: 1000,
        jitter: "decorrelated",
        random: () => 0.5,
      });
      assert.equal(decorrelated(ctx({ previousDelayMs: undefined })), 200);
      assert.equal(decorrelated(ctx({ previousDelayMs: 200 })), 350);

      const clamped = backoff.exponential({
        base: 500,
        maxDelay: 200,
        jitter: "decorrelated",
        random: () => 0.5,
      });
      assert.equal(clamped(ctx()), 200);
    });

    it("validates options upfront", () => {
      assert.throws(() => backoff.exponential({ base: -1 }), RangeError);
      assert.throws(() => backoff.exponential({ factor: 0.5 }), RangeError);
      assert.throws(() => backoff.exponential({ maxDelay: Number.NaN }), RangeError);
      assert.throws(() => backoff.exponential({ jitter: "bogus" as never }), RangeError);
      assert.throws(() => backoff.exponential({ random: "nope" as never }), TypeError);
    });
  });

  describe("linear", () => {
    it("computes linear increments, caps at maxDelay, and applies jitter", () => {
      const strategy = backoff.linear({ base: 500, increment: 500, maxDelay: 1500 });
      assert.equal(strategy(ctx({ attempt: 1 })), 500);
      assert.equal(strategy(ctx({ attempt: 2 })), 1000);
      assert.equal(strategy(ctx({ attempt: 3 })), 1500);
      assert.equal(strategy(ctx({ attempt: 10 })), 1500);

      const jittered = backoff.linear({
        base: 100,
        increment: 100,
        jitter: "full",
        random: () => 0.5,
      });
      assert.equal(jittered(ctx({ attempt: 2 })), 100);
    });

    it("validates options upfront", () => {
      assert.throws(() => backoff.linear({ base: -1 }), RangeError);
      assert.throws(() => backoff.linear({ increment: -1 }), RangeError);
      assert.throws(() => backoff.linear({ maxDelay: -1 }), RangeError);
      assert.throws(() => backoff.linear({ jitter: "decorrelated" as never }), RangeError);
    });
  });

  describe("constant", () => {
    it("returns constant delay, handles zero, and supports jitter", () => {
      assert.equal(backoff.constant(250)(ctx({ attempt: 5 })), 250);
      assert.equal(backoff.constant(0, { jitter: "equal" })(ctx()), 0);
      assert.equal(backoff.constant(100, { jitter: "full", random: () => 0.5 })(ctx()), 50);
      assert.throws(() => backoff.constant(-10), RangeError);
      assert.throws(() => backoff.constant(10, { jitter: "decorrelated" as never }), RangeError);
    });
  });

  describe("retryAfter", () => {
    const fallback = backoff.constant(999);
    const fixedNow = Date.parse("2026-12-25T00:00:00.000Z");

    it("reads numeric error.retryAfter, Headers, plain headers, and response.headers", () => {
      const strategy = backoff.retryAfter(fallback, { now: () => fixedNow });

      assert.equal(strategy(ctx({ error: { retryAfter: 1234 } })), 1234);
      assert.equal(
        strategy(ctx({ error: { headers: new Headers({ "Retry-After": "3" }) } })),
        3000,
      );
      assert.equal(strategy(ctx({ error: { headers: { "Retry-After": "4" } } })), 4000);
      assert.equal(
        strategy(ctx({ error: { response: { headers: { "retry-after": "2" } } } })),
        2000,
      );
    });

    it("parses HTTP-date strings and Date instances and clamps past dates to 0", () => {
      const strategy = backoff.retryAfter(fallback, { now: () => fixedNow });
      const futureIso = new Date(fixedNow + 5000).toUTCString();
      const pastIso = new Date(fixedNow - 5000).toUTCString();

      assert.equal(strategy(ctx({ error: { headers: { "Retry-After": futureIso } } })), 5000);
      assert.equal(strategy(ctx({ error: { headers: { "Retry-After": pastIso } } })), 0);
      assert.equal(strategy(ctx({ error: { retryAfter: new Date(fixedNow + 1500) } })), 1500);
    });

    it("caps extracted delays with maxDelay and supports custom extract", () => {
      const strategy = backoff.retryAfter(fallback, {
        maxDelay: 2500,
        extract: (err) => (err as { waitSec?: string }).waitSec,
      });
      assert.equal(strategy(ctx({ error: { waitSec: "10" } })), 2500);
      assert.equal(strategy(ctx({ error: { waitSec: "1" } })), 1000);
    });

    it("falls back when error has no valid Retry-After value", () => {
      const strategy = backoff.retryAfter(fallback, { now: () => fixedNow });
      assert.equal(strategy(ctx({ error: "not-an-object" })), 999);
      assert.equal(strategy(ctx({ error: null })), 999);
      assert.equal(strategy(ctx({ error: { retryAfter: -10 } })), 999);
      assert.equal(strategy(ctx({ error: { headers: { "Retry-After": "   " } } })), 999);
      assert.equal(strategy(ctx({ error: { headers: { "Retry-After": "invalid-date" } } })), 999);
      assert.equal(strategy(ctx({ error: { headers: { "X-Other": "1" } } })), 999);
      assert.equal(strategy(ctx({ error: { headers: new Headers() } })), 999);
      assert.equal(strategy(ctx({ error: { retryAfter: new Date(Number.NaN) } })), 999);
      assert.equal(strategy(ctx({ error: { response: "bad" } })), 999);
    });

    it("validates options upfront", () => {
      assert.throws(() => backoff.retryAfter("nope" as never), TypeError);
      assert.throws(() => backoff.retryAfter(fallback, { maxDelay: -1 }), RangeError);
      assert.throws(() => backoff.retryAfter(fallback, { extract: "nope" as never }), TypeError);
      assert.throws(() => backoff.retryAfter(fallback, { now: "nope" as never }), TypeError);
    });
  });
});
