/** A scheduled callback; pass it to `cancel`. */
export interface ScheduledTask {
  readonly id: number;
}

interface Task {
  readonly id: number;
  due: number;
  readonly every: number | null;
  readonly fn: () => void;
}

/**
 * Callbacks after or every N ms, converted to ticks (rounding up, at least
 * one tick). Due tasks run in the order (due tick, creation order), so the
 * same schedule always runs the same way. Tasks are plain callbacks: they
 * are not saved and not part of the world hash.
 */
export class Scheduler {
  private readonly tasks = new Map<number, Task>();
  private nextId = 1;
  private readonly now: () => number;
  private readonly ticksFor: (ms: number) => number;

  constructor(now: () => number, ticksFor: (ms: number) => number) {
    this.now = now;
    this.ticksFor = ticksFor;
  }

  /** Runs `fn` once, `ms` from now. */
  after(ms: number, fn: () => void): ScheduledTask {
    return this.add(this.now() + this.ticksFor(ms), null, fn);
  }

  /** Runs `fn` every `ms`, the first time `ms` from now. */
  every(ms: number, fn: () => void): ScheduledTask {
    const ticks = this.ticksFor(ms);
    return this.add(this.now() + ticks, ticks, fn);
  }

  cancel(task: ScheduledTask): void {
    this.tasks.delete(task.id);
  }

  /** How many tasks are waiting. */
  get size(): number {
    return this.tasks.size;
  }

  /** Runs every task due at or before `tick`. Tasks added while running wait for their own tick. */
  run(tick: number): void {
    const due = [...this.tasks.values()].filter((t) => t.due <= tick).sort((a, b) => a.due - b.due || a.id - b.id);
    for (const task of due) {
      if (!this.tasks.has(task.id)) continue; // cancelled by an earlier task
      if (task.every === null) this.tasks.delete(task.id);
      else task.due += task.every;
      task.fn();
    }
  }

  private add(due: number, every: number | null, fn: () => void): ScheduledTask {
    const id = this.nextId++;
    this.tasks.set(id, { id, due, every, fn });
    return { id };
  }
}
