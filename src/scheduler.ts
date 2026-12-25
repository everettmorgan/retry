interface TimerHandle {
  unref?: () => void;
}

export class Scheduler {
  private readonly unrefTimers: boolean;
  private timer: TimerHandle | undefined;

  constructor(unref = false) {
    this.unrefTimers = unref;
  }

  schedule(callback: () => void, delayMs: number): void {
    validateDelay(delayMs, "schedule");
    this.cancel();
    const handle = globalThis.setTimeout(() => {
      this.timer = undefined;
      callback();
    }, delayMs) as unknown as TimerHandle;
    if (this.unrefTimers) {
      handle.unref?.();
    }
    this.timer = handle;
  }

  cancel(): void {
    if (this.timer !== undefined) {
      globalThis.clearTimeout(this.timer as ReturnType<typeof setTimeout>);
      this.timer = undefined;
    }
  }

  get isScheduled(): boolean {
    return this.timer !== undefined;
  }
}

export function validateDelay(delayMs: number, method: string): void {
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new RangeError(`${method}() delay must be a non-negative finite number`);
  }
}
