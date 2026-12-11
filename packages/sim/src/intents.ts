import type { EntityId } from '@flagstone-engine/schema';
import type { z } from 'zod';
import type { MapInstance } from './instance.ts';

/** A typed request from a player, bot or script. Exactly one handler per intent. */
export interface IntentDef<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly schema: S;
}

export function defineIntent<S extends z.ZodType>(def: IntentDef<S>): IntentDef<S> {
  return def;
}

/** The answer to an intent. `code` is a stable reason, e.g. `blocked`. */
export type IntentResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

export const OK: IntentResult = { ok: true };
export const reject = (code: string): IntentResult => ({ ok: false, code });

/** Handles one intent for one entity, inside the tick. */
export type IntentHandler<S extends z.ZodType> = (
  instance: MapInstance,
  entity: EntityId,
  data: z.output<S>,
) => IntentResult;

/** An intent waiting for the next tick. `data` is unvalidated. */
export interface QueuedIntent {
  readonly entity: EntityId;
  readonly seq: number;
  readonly name: string;
  readonly data: unknown;
}

/** What happened to a queued intent. */
export interface IntentOutcome {
  readonly entity: EntityId;
  readonly seq: number;
  readonly name: string;
  readonly result: IntentResult;
}

interface Registered {
  readonly def: IntentDef;
  readonly handler: (instance: MapInstance, entity: EntityId, data: unknown) => IntentResult;
}

/** Intent definitions and handlers, shared by every instance in a world. */
export class IntentRegistry {
  private readonly intents = new Map<string, Registered>();
  private readonly guards: ((instance: MapInstance, intent: QueuedIntent) => IntentResult | undefined)[] = [];

  /**
   * Adds a check that runs before every intent's handler (after the entity
   * is known to exist). Returning a result rejects the intent with it.
   */
  guard(check: (instance: MapInstance, intent: QueuedIntent) => IntentResult | undefined): void {
    this.guards.push(check);
  }

  register<S extends z.ZodType>(def: IntentDef<S>, handler: IntentHandler<S>): void {
    if (this.intents.has(def.name)) throw new Error(`Intent '${def.name}' already has a handler.`);
    this.intents.set(def.name, {
      def,
      // Called only with data that def.schema has parsed.
      handler: handler as (instance: MapInstance, entity: EntityId, data: unknown) => IntentResult,
    });
  }

  /** The definition (name and schema) of a registered intent. */
  def(name: string): IntentDef | undefined {
    return this.intents.get(name)?.def;
  }

  names(): string[] {
    return [...this.intents.keys()].sort();
  }

  /** Validates and runs one intent. Unknown intents and bad data are rejected, never thrown. */
  handle(instance: MapInstance, intent: QueuedIntent): IntentResult {
    const entry = this.intents.get(intent.name);
    if (entry === undefined) return { ok: false, code: 'unknown_intent' };
    if (!instance.entities.exists(intent.entity)) return { ok: false, code: 'no_entity' };
    for (const check of this.guards) {
      const result = check(instance, intent);
      if (result !== undefined) return result;
    }
    const parsed = entry.def.schema.safeParse(intent.data);
    if (!parsed.success) return { ok: false, code: 'invalid_data' };
    return entry.handler(instance, intent.entity, parsed.data);
  }
}
