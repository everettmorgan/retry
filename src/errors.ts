import type { TimeoutKind } from "./types.ts";

export interface TimeoutErrorDetails {
  readonly kind: TimeoutKind;
  readonly timeoutMs: number;
  readonly attempt: number;
  readonly elapsedMs: number;
  readonly cause?: unknown;
}

export class TimeoutError extends Error {
  readonly kind: TimeoutKind;
  readonly timeoutMs: number;
  readonly attempt: number;
  readonly elapsedMs: number;

  constructor(message: string, details: TimeoutErrorDetails) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = "TimeoutError";
    this.kind = details.kind;
    this.timeoutMs = details.timeoutMs;
    this.attempt = details.attempt;
    this.elapsedMs = details.elapsedMs;
  }
}

export class UnretriableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "UnretriableError";
  }
}

/** Internal sentinel thrown by ctx.bail(error); never exported from the package root. */
export class BailSignal extends Error {
  readonly error: unknown;

  constructor(error: unknown) {
    super("Retry bailed");
    this.name = "BailSignal";
    this.error = error;
  }
}
