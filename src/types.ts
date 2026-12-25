export type TimeoutKind = "attempt" | "total";

export type JitterMode = "full" | "equal" | "decorrelated" | "none";

export interface AttemptContext {
  /** Current attempt number (1-indexed). */
  readonly attempt: number;
  /** Number of retries remaining after this attempt (0 on final attempt; Infinity if unbounded). */
  readonly retriesLeft: number;
  /** Composed AbortSignal combining caller signal, per-attempt timeout, and total timeout. */
  readonly signal: AbortSignal;
  /** Monotonic milliseconds elapsed since retry() started. */
  readonly elapsedMs: number;
  /** Remaining totalTimeout budget in milliseconds, or undefined if unset. */
  readonly remainingMs: number | undefined;
  /** Immediately abort retries and rethrow the given error verbatim. */
  bail(error: unknown): never;
}

export type RetryableFunction<T> = (context: AttemptContext) => T | Promise<T>;

export interface BackoffContext {
  /** Failed attempt number (1-indexed). */
  readonly attempt: number;
  /** Error thrown by the failed attempt. */
  readonly error: unknown;
  /** Previous delay returned by the backoff strategy, if any. */
  readonly previousDelayMs: number | undefined;
  /** Number of retries remaining including this upcoming retry. */
  readonly retriesLeft: number;
}

export type BackoffStrategy = (context: BackoffContext) => number;

export interface FailureContext {
  readonly error: unknown;
  readonly attempt: number;
  readonly retriesLeft: number;
  readonly elapsedMs: number;
  readonly remainingMs: number | undefined;
  readonly signal: AbortSignal | undefined;
}

export interface RetryEvent extends FailureContext {
  /** Delay in milliseconds that will elapse before the next attempt. */
  readonly delayMs: number;
}

export interface RetryOptions {
  /** Maximum number of retries after the initial attempt. Default: 3. */
  readonly retries?: number;
  /** Backoff strategy function. Default: exponential() with full jitter. */
  readonly backoff?: BackoffStrategy;
  /** Caller AbortSignal for cancellation. */
  readonly signal?: AbortSignal;
  /** Per-attempt timeout in milliseconds (finite > 0). */
  readonly timeout?: number;
  /** Total timeout budget across all attempts and sleeps in milliseconds (finite > 0). */
  readonly totalTimeout?: number;
  /** Predicate to determine whether a failure is retriable. Return false to stop immediately. */
  readonly shouldRetry?: (context: FailureContext) => boolean | Promise<boolean>;
  /** Called before sleeping when a retry will occur, including the computed delayMs. */
  readonly onRetry?: (event: RetryEvent) => void | Promise<void>;
  /** If true, internal timers call .unref?.() so they do not keep Node.js alive. Default: false. */
  readonly unref?: boolean;
}

export interface ExponentialBackoffOptions {
  readonly base?: number;
  readonly factor?: number;
  readonly maxDelay?: number;
  readonly jitter?: JitterMode;
  readonly random?: () => number;
}

export interface LinearBackoffOptions {
  readonly base?: number;
  readonly increment?: number;
  readonly maxDelay?: number;
  readonly jitter?: Exclude<JitterMode, "decorrelated">;
  readonly random?: () => number;
}

export interface ConstantBackoffOptions {
  readonly jitter?: Exclude<JitterMode, "decorrelated">;
  readonly random?: () => number;
}

export interface RetryAfterOptions {
  readonly extract?: (error: unknown) => number | string | Date | null | undefined;
  readonly maxDelay?: number;
  readonly now?: () => number;
}
