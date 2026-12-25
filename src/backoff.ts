import type {
  BackoffContext,
  BackoffStrategy,
  ConstantBackoffOptions,
  ExponentialBackoffOptions,
  JitterMode,
  LinearBackoffOptions,
  RetryAfterOptions,
} from "./types.ts";

const ALL_JITTER_MODES: readonly JitterMode[] = ["full", "equal", "decorrelated", "none"];
const BASIC_JITTER_MODES: readonly Exclude<JitterMode, "decorrelated">[] = [
  "full",
  "equal",
  "none",
];

export function exponential(options: ExponentialBackoffOptions = {}): BackoffStrategy {
  const {
    base = 1000,
    factor = 2,
    maxDelay = 30_000,
    jitter = "full",
    random = Math.random,
  } = options;
  assertFiniteAtLeast(base, 0, "base");
  assertFiniteAtLeast(factor, 1, "factor");
  assertFiniteAtLeast(maxDelay, 0, "maxDelay");
  assertJitterMode(jitter, ALL_JITTER_MODES);
  assertFunction(random, "random");

  return (context: BackoffContext): number => {
    if (jitter === "decorrelated") {
      return computeDecorrelated(base, maxDelay, context.previousDelayMs, random);
    }
    const capped = base === 0 ? 0 : Math.min(maxDelay, base * factor ** (context.attempt - 1));
    return applyJitter(capped, jitter, random);
  };
}

export function linear(options: LinearBackoffOptions = {}): BackoffStrategy {
  const {
    base = 1000,
    increment = 1000,
    maxDelay = 30_000,
    jitter = "none",
    random = Math.random,
  } = options;
  assertFiniteAtLeast(base, 0, "base");
  assertFiniteAtLeast(increment, 0, "increment");
  assertFiniteAtLeast(maxDelay, 0, "maxDelay");
  assertJitterMode(jitter, BASIC_JITTER_MODES);
  assertFunction(random, "random");

  return (context: BackoffContext): number =>
    applyJitter(Math.min(maxDelay, base + increment * (context.attempt - 1)), jitter, random);
}

export function constant(delayMs: number, options: ConstantBackoffOptions = {}): BackoffStrategy {
  const { jitter = "none", random = Math.random } = options;
  assertFiniteAtLeast(delayMs, 0, "delayMs");
  assertJitterMode(jitter, BASIC_JITTER_MODES);
  assertFunction(random, "random");
  return (): number => applyJitter(delayMs, jitter, random);
}

export function retryAfter(
  fallback: BackoffStrategy,
  options: RetryAfterOptions = {},
): BackoffStrategy {
  assertFunction(fallback, "fallback");
  if (options.maxDelay !== undefined) assertFiniteAtLeast(options.maxDelay, 0, "maxDelay");
  if (options.extract !== undefined) assertFunction(options.extract, "extract");
  if (options.now !== undefined) assertFunction(options.now, "now");

  const { extract = defaultExtractRetryAfter, now = Date.now, maxDelay } = options;
  return (context: BackoffContext): number => {
    const parsed = parseRetryAfterValue(extract(context.error), now);
    if (parsed === undefined) return fallback(context);
    return maxDelay !== undefined ? Math.min(maxDelay, parsed) : parsed;
  };
}

function computeDecorrelated(
  base: number,
  maxDelay: number,
  previousDelayMs: number | undefined,
  random: () => number,
): number {
  if (base >= maxDelay) return maxDelay;
  const upper = Math.max(base, (previousDelayMs ?? base) * 3);
  return Math.min(maxDelay, Math.floor(base + random() * (upper - base)));
}

function applyJitter(
  capped: number,
  jitter: Exclude<JitterMode, "decorrelated">,
  random: () => number,
): number {
  if (jitter === "none" || capped === 0) return capped;
  if (jitter === "full") return Math.floor(random() * (capped + 1));
  const half = capped / 2;
  return Math.min(capped, Math.floor(half + random() * (capped - half + 1)));
}

function defaultExtractRetryAfter(error: unknown): number | string | Date | null | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const direct = record.retryAfter;
  if (typeof direct === "number" || typeof direct === "string" || direct instanceof Date) {
    return direct;
  }
  const fromHeaders = readRetryAfterHeader(record.headers);
  if (fromHeaders !== undefined) return fromHeaders;
  const response = record.response;
  return typeof response === "object" && response !== null
    ? readRetryAfterHeader((response as Record<string, unknown>).headers)
    : undefined;
}

function readRetryAfterHeader(headers: unknown): string | undefined {
  if (typeof headers !== "object" || headers === null) return undefined;
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === "function") {
    const value: unknown = (getter as (name: string) => unknown).call(headers, "retry-after");
    return typeof value === "string" ? value : undefined;
  }
  for (const [key, value] of Object.entries(headers as Record<string, unknown>)) {
    if (key.toLowerCase() === "retry-after" && typeof value === "string") return value;
  }
  return undefined;
}

function parseRetryAfterValue(
  value: number | string | Date | null | undefined,
  now: () => number,
): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? Math.max(0, value.getTime() - now()) : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return undefined;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? Math.max(0, parsed - now()) : undefined;
}

function assertFiniteAtLeast(value: number, min: number, name: string): void {
  if (!Number.isFinite(value) || value < min) {
    throw new RangeError(`${name} must be a finite number >= ${min}`);
  }
}

function assertJitterMode(mode: string, allowed: readonly string[]): void {
  if (!allowed.includes(mode)) {
    throw new RangeError(`Invalid jitter mode "${mode}". Expected one of: ${allowed.join(", ")}`);
  }
}

function assertFunction(value: unknown, name: string): void {
  if (typeof value !== "function") {
    throw new TypeError(`${name} must be a function`);
  }
}
