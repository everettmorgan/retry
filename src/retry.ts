import { randomUUID } from "crypto";
import { Scheduler, validateDelay } from "./scheduler.ts";
import { RetryStatus } from "./status.ts";
import type { RetryStatusName } from "./status.ts";

export interface RetryOptions {
  readonly unref?: boolean;
}

export type RetryContext<T = unknown> = (
  resolve: (toResolve: T | PromiseLike<T>) => void,
  reject: (toReject?: unknown) => void,
  $this: Retry<T>,
) => void | PromiseLike<void>;

export class Retry<T = unknown> {
  /** When the Retry was first created. */
  readonly created: number = Date.now();

  /** The UUID for the Retry. */
  readonly uuid: string = randomUUID();

  /** Max attempts allowed for the Retry. Public since 1.0.x; not enforced internally. */
  max_attempts?: number;

  private readonly context: RetryContext<T>;
  private readonly scheduler: Scheduler;
  private readonly currentStatus = new RetryStatus();
  private attemptCount = 0;
  private activeRunId = 0;
  private pendingRun: Promise<T> | undefined;

  constructor(context: RetryContext<T>, options: RetryOptions = {}) {
    if (typeof context !== "function") {
      throw new TypeError("Retry context must be a function");
    }
    this.context = context;
    this.scheduler = new Scheduler(options.unref ?? false);
  }

  get status(): RetryStatusName {
    return this.currentStatus.name;
  }

  set status(value: RetryStatusName) {
    this.currentStatus.name = value;
  }

  get attempts(): number {
    return this.attemptCount;
  }

  /** Schedules the context to run in `time` milliseconds. Returns the in-flight promise if already pending. */
  schedule(time = 0): Promise<T> {
    validateDelay(time, "schedule");
    if (this.currentStatus.isPending && this.pendingRun !== undefined) {
      return this.pendingRun;
    }
    this.activeRunId += 1;
    const runId = this.activeRunId;
    this.pendingRun = this.createRun(runId, time);
    this.currentStatus.name = "scheduled";
    return this.pendingRun;
  }

  /** Cancels any pending run and schedules a new one. Resolve with the returned promise to chain retries. */
  reschedule(newTime: number): Promise<T> {
    validateDelay(newTime, "reschedule");
    this.stop();
    return this.schedule(newTime);
  }

  /** Stops the scheduled run without rejecting the pending promise. */
  stop(): void {
    this.scheduler.cancel();
    this.activeRunId += 1;
    this.pendingRun = undefined;
    this.currentStatus.name = "stopped";
  }

  private createRun(runId: number, delayMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.scheduler.schedule(() => {
        this.runContext(runId, resolve, reject);
      }, delayMs);
    });
  }

  private createSettlers(
    runId: number,
    resolve: (value: T | PromiseLike<T>) => void,
    reject: (reason?: unknown) => void,
  ): { resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void } {
    let settled = false;
    const finalize = (nextStatus: RetryStatusName): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      this.attemptCount += 1;
      if (runId === this.activeRunId) {
        this.currentStatus.name = nextStatus;
        this.pendingRun = undefined;
      }
      return true;
    };

    return {
      resolve: (value: T | PromiseLike<T>): void => {
        if (finalize("completed")) {
          resolve(value);
        }
      },
      reject: (reason?: unknown): void => {
        if (finalize("failed")) {
          reject(reason);
        }
      },
    };
  }

  private runContext(
    runId: number,
    resolve: (value: T | PromiseLike<T>) => void,
    reject: (reason?: unknown) => void,
  ): void {
    if (runId !== this.activeRunId) {
      return;
    }
    this.currentStatus.name = "retrying";
    const settle = this.createSettlers(runId, resolve, reject);

    try {
      const result = this.context(settle.resolve, settle.reject, this);
      if (isPromiseLike(result)) {
        result.then(undefined, settle.reject);
      }
    } catch (error) {
      settle.reject(error);
    }
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}
