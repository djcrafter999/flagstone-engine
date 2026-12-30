import type { z } from 'zod';

/** A typed fact emitted during a tick. `broadcast` events are sent to observing clients. */
export interface EventDef<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly schema: S;
  readonly broadcast: boolean;
}

/**
 * Declares an event: its name (`module:name`), the schema of its data, and whether clients that see
 * it are told.
 */
export function defineEvent<S extends z.ZodType>(def: EventDef<S>): EventDef<S> {
  return def;
}

/** An event as recorded for this tick. */
export interface EmittedEvent {
  readonly name: string;
  readonly data: unknown;
  readonly broadcast: boolean;
}

type Listener = (data: unknown) => void;

/** Synchronous event bus for one map instance. */
export class EventBus {
  private readonly listeners = new Map<string, Listener[]>();
  private pending: EmittedEvent[] = [];
  private readonly forward: ((name: string, data: unknown) => void) | undefined;

  /** `forward` also sees every event, after this bus's own listeners (world-wide listeners). */
  constructor(forward?: (name: string, data: unknown) => void) {
    this.forward = forward;
  }

  on<S extends z.ZodType>(def: EventDef<S>, listener: (data: z.output<S>) => void): void {
    const list = this.listeners.get(def.name) ?? [];
    // The bus only calls a listener with data emitted through the same def.
    list.push(listener as Listener);
    this.listeners.set(def.name, list);
  }

  emit<S extends z.ZodType>(def: EventDef<S>, data: z.output<S>): void {
    this.pending.push({ name: def.name, data, broadcast: def.broadcast });
    for (const listener of this.listeners.get(def.name) ?? []) listener(data);
    this.forward?.(def.name, data);
  }

  /** Returns and clears the events emitted since the last flush. */
  flush(): EmittedEvent[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }
}
