import type { Clock, TimerHandle } from "./clock.ts";
import { BailSignal, TimeoutError } from "./errors.ts";
import type { AttemptContext, RetryableFunction, TimeoutKind } from "./types.ts";

export interface AttemptExecutionConfig {
  readonly attempt: number;
  readonly retriesLeft: number;
  readonly startTime: number;
  readonly timeoutMs: number | undefined;
  readonly totalTimeoutMs: number | undefined;
  readonly deadline: number | undefined;
  readonly signal: AbortSignal | undefined;
  readonly unref: boolean;
  readonly clock: Clock;
}

interface EffectiveTimer {
  readonly delayMs: number;
  readonly kind: TimeoutKind;
  readonly timeoutMs: number;
}

interface AttemptSettlement<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
  readonly abortAndReject: (reason: unknown) => void;
  readonly setTimer: (handle: TimerHandle) => void;
  readonly setAbortListener: (listener: () => void) => void;
}

interface SettlementTarget<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
  readonly controller: AbortController;
  readonly clock: Clock;
  readonly signal: AbortSignal | undefined;
}

export function executeAttempt<T>(
  fn: RetryableFunction<T>,
  config: AttemptExecutionConfig,
): Promise<T> {
  const { clock, startTime, deadline, signal } = config;
  const elapsedMs = Math.max(0, clock.now() - startTime);
  const remainingMs = deadline !== undefined ? Math.max(0, deadline - clock.now()) : undefined;
  const effectiveTimer = resolveEffectiveTimer(config, remainingMs);
  const controller = new AbortController();

  return new Promise<T>((resolve, reject) => {
    const settlement = createSettlement({ resolve, reject, controller, clock, signal });
    if (signal?.aborted) {
      settlement.abortAndReject(signal.reason);
      return;
    }
    attachAbortAndTimer(settlement, config, effectiveTimer);
    invokeAttempt(fn, config, { elapsedMs, remainingMs, signal: controller.signal }, settlement);
  });
}

function createSettlement<T>(target: SettlementTarget<T>): AttemptSettlement<T> {
  const { resolve, reject, controller, clock, signal } = target;
  let settled = false;
  let timer: TimerHandle | undefined;
  let onAbort: (() => void) | undefined;

  const finish = (cb: () => void): void => {
    if (settled) return;
    settled = true;
    if (timer !== undefined) {
      clock.clearTimeout(timer);
      timer = undefined;
    }
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
      onAbort = undefined;
    }
    cb();
  };

  return {
    resolve: (value: T): void => {
      finish(() => {
        resolve(value);
      });
    },
    reject: (reason: unknown): void => {
      finish(() => {
        reject(reason);
      });
    },
    abortAndReject: (reason: unknown): void => {
      finish(() => {
        reject(reason);
        controller.abort(reason);
      });
    },
    setTimer: (handle: TimerHandle): void => {
      timer = handle;
    },
    setAbortListener: (listener: () => void): void => {
      onAbort = listener;
    },
  };
}

function attachAbortAndTimer<T>(
  settlement: AttemptSettlement<T>,
  config: AttemptExecutionConfig,
  effectiveTimer: EffectiveTimer | undefined,
): void {
  const { signal, clock, startTime, attempt, unref } = config;
  if (signal) {
    const onAbort = (): void => {
      settlement.abortAndReject(signal.reason);
    };
    settlement.setAbortListener(onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
  }
  if (effectiveTimer !== undefined) {
    const handle = clock.setTimeout(() => {
      const elapsed = Math.max(0, clock.now() - startTime);
      settlement.abortAndReject(createTimeoutError(effectiveTimer, attempt, elapsed));
    }, effectiveTimer.delayMs);
    if (unref) {
      handle.unref?.();
    }
    settlement.setTimer(handle);
  }
}

function invokeAttempt<T>(
  fn: RetryableFunction<T>,
  config: AttemptExecutionConfig,
  meta: Pick<AttemptContext, "elapsedMs" | "remainingMs" | "signal">,
  settlement: AttemptSettlement<T>,
): void {
  const context: AttemptContext = {
    attempt: config.attempt,
    retriesLeft: config.retriesLeft,
    signal: meta.signal,
    elapsedMs: meta.elapsedMs,
    remainingMs: meta.remainingMs,
    bail: (error: unknown): never => {
      throw new BailSignal(error);
    },
  };
  try {
    Promise.resolve(fn(context)).then(settlement.resolve, settlement.reject);
  } catch (syncError) {
    settlement.reject(syncError);
  }
}

function resolveEffectiveTimer(
  config: AttemptExecutionConfig,
  remainingMs: number | undefined,
): EffectiveTimer | undefined {
  const { timeoutMs, totalTimeoutMs } = config;
  if (
    remainingMs !== undefined &&
    totalTimeoutMs !== undefined &&
    (timeoutMs === undefined || remainingMs <= timeoutMs)
  ) {
    return { delayMs: remainingMs, kind: "total", timeoutMs: totalTimeoutMs };
  }
  return timeoutMs !== undefined ? { delayMs: timeoutMs, kind: "attempt", timeoutMs } : undefined;
}

function createTimeoutError(
  timer: EffectiveTimer,
  attempt: number,
  elapsedMs: number,
): TimeoutError {
  const message =
    timer.kind === "total"
      ? `Total timeout of ${timer.timeoutMs}ms exceeded`
      : `Attempt ${attempt} timed out after ${timer.timeoutMs}ms`;
  return new TimeoutError(message, {
    kind: timer.kind,
    timeoutMs: timer.timeoutMs,
    attempt,
    elapsedMs,
  });
}
