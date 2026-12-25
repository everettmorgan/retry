import type { Clock, TimerHandle } from "../../src/clock.ts";

interface ScheduledTask {
  readonly id: number;
  readonly fireAt: number;
  readonly callback: () => void;
  cancelled: boolean;
}

export class FakeClock implements Clock {
  private currentTime = 0;
  private nextId = 1;
  private readonly tasks = new Map<number, ScheduledTask>();
  private readonly handleIds = new WeakMap<TimerHandle, number>();
  unrefCount = 0;

  now(): number {
    return this.currentTime;
  }

  get pendingCount(): number {
    return this.tasks.size;
  }

  setTimeout(callback: () => void, ms: number): TimerHandle {
    const id = this.nextId++;
    const task: ScheduledTask = {
      id,
      fireAt: this.currentTime + Math.max(0, ms),
      callback,
      cancelled: false,
    };
    this.tasks.set(id, task);
    const handle: TimerHandle = {
      unref: (): void => {
        this.unrefCount += 1;
      },
    };
    this.handleIds.set(handle, id);
    return handle;
  }

  clearTimeout(handle: TimerHandle): void {
    const id = this.handleIds.get(handle);
    if (id === undefined) {
      return;
    }
    const task = this.tasks.get(id);
    if (task !== undefined) {
      task.cancelled = true;
      this.tasks.delete(id);
    }
  }

  /** Advance clock time and flush due timers in chronological order with microtask yields. */
  async advance(ms: number): Promise<void> {
    const target = this.currentTime + ms;
    await flushMicrotasks();
    let next = this.nextDueTask(target);
    while (next !== undefined) {
      this.currentTime = next.fireAt;
      this.tasks.delete(next.id);
      if (!next.cancelled) {
        next.callback();
      }
      await flushMicrotasks();
      next = this.nextDueTask(target);
    }
    this.currentTime = target;
    await flushMicrotasks();
  }

  private nextDueTask(target: number): ScheduledTask | undefined {
    let earliest: ScheduledTask | undefined;
    for (const task of this.tasks.values()) {
      if (task.cancelled || task.fireAt > target) {
        continue;
      }
      if (
        earliest === undefined ||
        task.fireAt < earliest.fireAt ||
        (task.fireAt === earliest.fireAt && task.id < earliest.id)
      ) {
        earliest = task;
      }
    }
    return earliest;
  }
}

export async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}
