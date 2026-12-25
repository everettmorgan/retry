export interface TimerHandle {
  unref?: () => void;
}

export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): TimerHandle;
  clearTimeout(handle: TimerHandle): void;
}

export const SYSTEM_CLOCK: Clock = {
  now: (): number => performance.now(),
  setTimeout: (callback: () => void, ms: number): TimerHandle =>
    globalThis.setTimeout(callback, ms),
  clearTimeout: (handle: TimerHandle): void => {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export function sleep(
  ms: number,
  unref: boolean,
  signal: AbortSignal | undefined,
  clock: Clock,
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason as Error);
  }
  return new Promise<void>((resolve, reject) => {
    const cleanup = (): void => {
      clock.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = (): void => {
      cleanup();
      reject(signal?.reason as Error);
    };
    const timer = clock.setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    if (unref) {
      timer.unref?.();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
