import { executeAttempt } from "./attempt.ts";
import { exponential } from "./backoff.ts";
import { SYSTEM_CLOCK, sleep } from "./clock.ts";
import type { Clock } from "./clock.ts";
import { BailSignal, TimeoutError, UnretriableError } from "./errors.ts";
import type { BackoffStrategy, FailureContext, RetryOptions, RetryableFunction } from "./types.ts";

const DEFAULT_RETRIES = 3;

interface ResolvedConfig {
  readonly retries: number;
  readonly backoff: BackoffStrategy;
  readonly signal: AbortSignal | undefined;
  readonly timeout: number | undefined;
  readonly totalTimeout: number | undefined;
  readonly shouldRetry: RetryOptions["shouldRetry"];
  readonly onRetry: RetryOptions["onRetry"];
  readonly unref: boolean;
}

interface LoopState {
  readonly config: ResolvedConfig;
  readonly clock: Clock;
  readonly startTime: number;
  readonly deadline: number | undefined;
  previousDelayMs: number | undefined;
}

export async function retry<T>(fn: RetryableFunction<T>, options: RetryOptions = {}): Promise<T> {
  return runRetry(fn, options, SYSTEM_CLOCK);
}

export async function runRetry<T>(
  fn: RetryableFunction<T>,
  options: RetryOptions,
  clock: Clock,
): Promise<T> {
  const config = validateOptions(fn, options);
  const startTime = clock.now();
  const state: LoopState = {
    config,
    clock,
    startTime,
    deadline: config.totalTimeout !== undefined ? startTime + config.totalTimeout : undefined,
    previousDelayMs: undefined,
  };

  for (let attempt = 1; ; attempt += 1) {
    const retriesLeft = config.retries === Infinity ? Infinity : config.retries - (attempt - 1);
    throwIfAborted(config.signal);
    throwIfDeadlineExceeded(state, attempt);
    try {
      return await executeAttempt(fn, {
        attempt,
        retriesLeft,
        startTime,
        timeoutMs: config.timeout,
        totalTimeoutMs: config.totalTimeout,
        deadline: state.deadline,
        signal: config.signal,
        unref: config.unref,
        clock,
      });
    } catch (error) {
      await handleFailure(error, attempt, retriesLeft, state);
    }
  }
}

async function handleFailure(
  error: unknown,
  attempt: number,
  retriesLeft: number,
  state: LoopState,
): Promise<void> {
  const { config, clock, startTime, deadline } = state;
  rethrowIfTerminal(error, retriesLeft, config.signal);
  throwIfDeadlineExceeded(state, attempt, error);
  const failureCtx: FailureContext = {
    error,
    attempt,
    retriesLeft,
    elapsedMs: Math.max(0, clock.now() - startTime),
    remainingMs: remainingBudget(deadline, clock),
    signal: config.signal,
  };
  await checkShouldRetry(failureCtx, state);
  const delayMs = computeNextDelay(error, attempt, retriesLeft, state);
  await notifyAndSleep(failureCtx, delayMs, state);
}

function rethrowIfTerminal(
  error: unknown,
  retriesLeft: number,
  signal: AbortSignal | undefined,
): void {
  if (error instanceof BailSignal) throw error.error;
  if (error instanceof UnretriableError) throw error;
  throwIfAborted(signal);
  if (error instanceof TimeoutError && error.kind === "total") throw error;
  if (retriesLeft <= 0) throw error;
}

async function checkShouldRetry(failureCtx: FailureContext, state: LoopState): Promise<void> {
  const { shouldRetry, signal } = state.config;
  if (shouldRetry === undefined) return;
  const allowed = await shouldRetry(failureCtx);
  throwIfAborted(signal);
  if (!allowed) throw failureCtx.error;
  throwIfDeadlineExceeded(state, failureCtx.attempt, failureCtx.error);
}

function computeNextDelay(
  error: unknown,
  attempt: number,
  retriesLeft: number,
  state: LoopState,
): number {
  const delayMs = state.config.backoff({
    attempt,
    error,
    previousDelayMs: state.previousDelayMs,
    retriesLeft,
  });
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new RangeError("Backoff strategy must return a non-negative finite number");
  }
  state.previousDelayMs = delayMs;
  const remaining = remainingBudget(state.deadline, state.clock);
  if (remaining !== undefined && delayMs >= remaining) {
    throw createTotalTimeoutError(state, attempt, error);
  }
  return delayMs;
}

async function notifyAndSleep(
  failureCtx: FailureContext,
  delayMs: number,
  state: LoopState,
): Promise<void> {
  const { config, clock, startTime, deadline } = state;
  if (config.onRetry !== undefined) {
    await config.onRetry({
      ...failureCtx,
      elapsedMs: Math.max(0, clock.now() - startTime),
      remainingMs: remainingBudget(deadline, clock),
      delayMs,
    });
    throwIfAborted(config.signal);
    const remainingAfter = remainingBudget(deadline, clock);
    if (remainingAfter !== undefined && delayMs >= remainingAfter) {
      throw createTotalTimeoutError(state, failureCtx.attempt, failureCtx.error);
    }
  }
  if (delayMs > 0) await sleep(delayMs, config.unref, config.signal, clock);
}

function validateOptions(fn: RetryableFunction<unknown>, options: RetryOptions): ResolvedConfig {
  if (typeof fn !== "function") throw new TypeError("fn must be a function");
  const retries = options.retries ?? DEFAULT_RETRIES;
  if (retries !== Infinity && (!Number.isInteger(retries) || retries < 0)) {
    throw new RangeError("retries must be a non-negative integer or Infinity");
  }
  assertPositiveIfDefined(options.timeout, "timeout");
  assertPositiveIfDefined(options.totalTimeout, "totalTimeout");
  const backoff = options.backoff ?? exponential();
  if (typeof backoff !== "function") throw new TypeError("backoff must be a function");
  assertOptionalFn(options.shouldRetry, "shouldRetry");
  assertOptionalFn(options.onRetry, "onRetry");
  return {
    retries,
    backoff,
    signal: options.signal,
    timeout: options.timeout,
    totalTimeout: options.totalTimeout,
    shouldRetry: options.shouldRetry,
    onRetry: options.onRetry,
    unref: options.unref ?? false,
  };
}

function assertPositiveIfDefined(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

function assertOptionalFn(value: unknown, name: string): void {
  if (value !== undefined && typeof value !== "function")
    throw new TypeError(`${name} must be a function`);
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason;
}

function remainingBudget(deadline: number | undefined, clock: Clock): number | undefined {
  return deadline !== undefined ? Math.max(0, deadline - clock.now()) : undefined;
}

function throwIfDeadlineExceeded(state: LoopState, attempt: number, cause?: unknown): void {
  if (state.deadline !== undefined && state.clock.now() >= state.deadline) {
    throw createTotalTimeoutError(state, attempt, cause);
  }
}

function createTotalTimeoutError(state: LoopState, attempt: number, cause?: unknown): TimeoutError {
  const timeoutMs = state.config.totalTimeout ?? 0;
  return new TimeoutError(`Total timeout of ${timeoutMs}ms exceeded`, {
    kind: "total",
    timeoutMs,
    attempt,
    elapsedMs: Math.max(0, state.clock.now() - state.startTime),
    cause,
  });
}
