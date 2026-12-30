import type { EntityId } from '@flagstone-engine/schema';
import type { z } from 'zod';
import type { MapInstance } from './instance.ts';

/** A typed request from a player, bot or script. Exactly one handler per intent. */
export interface IntentDef<S extends z.ZodType = z.ZodType> {
  readonly name: string;
  readonly schema: S;
}

/** Declares an intent: its name (`module:name`) and the schema of its data. */
export function defineIntent<S extends z.ZodType>(def: IntentDef<S>): IntentDef<S> {
  return def;
}

/** The answer to an intent. `code` is a stable reason, e.g. `blocked`. */
export type IntentResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** The answer of an intent handler that accepts. */
export const OK: IntentResult = { ok: true };
/** The answer of an intent handler that refuses, with a stable code such as `blocked`. */
export const reject = (code: string): IntentResult => ({ ok: false, code });

/** Handles one intent for one entity, inside the tick. */
export type IntentHandler<S extends z.ZodType> = (
  instance: MapInstance,
  entity: EntityId,
  data: z.output<S>,
) => IntentResult;

/**
 * Looks at one intent that is about to run, with its validated data. Return
 * a result to refuse it. The data is the handler's own: read it, don't change it.
 */
export type IntentCheck<S extends z.ZodType> = (
  instance: MapInstance,
  entity: EntityId,
  data: z.output<S>,
) => IntentResult | undefined;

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

/** A guard threw instead of answering; its intent was refused. */
export interface GuardFailure {
  readonly entity: EntityId;
  readonly intent: string;
  readonly error: unknown;
}

interface Registered {
  readonly def: IntentDef;
  readonly handler: (instance: MapInstance, entity: EntityId, data: unknown) => IntentResult;
}

const INVALID_DATA = reject('invalid_data');
const GUARD_FAILED = reject('guard_failed');

/** Intent definitions and handlers, shared by every instance in a world. */
export class IntentRegistry {
  private readonly intents = new Map<string, Registered>();
  private readonly guards: ((instance: MapInstance, intent: QueuedIntent) => IntentResult | undefined)[] = [];
  /** Checks of one intent each, by its name; they get data that its schema has parsed. */
  private readonly checks = new Map<string, IntentCheck<z.ZodType>[]>();
  private readonly failureListeners: ((failure: GuardFailure) => void)[] = [];

  /**
   * Adds a check that runs before every intent's handler (after the entity
   * is known to exist). Returning a result rejects the intent with it.
   * `intent.data` is not validated yet: parse it with the intent's schema
   * to read it, or use `guardIntent`. A guard that throws refuses the
   * intent (`invalid_data` if the data is not valid, else `guard_failed`).
   */
  guard(check: (instance: MapInstance, intent: QueuedIntent) => IntentResult | undefined): void {
    this.guards.push(check);
  }

  /**
   * Adds a check for one intent. It runs after every `guard` and once the
   * data is valid, just before the handler. The intent does not need a
   * handler yet; if it never gets one, the check never runs.
   */
  guardIntent<S extends z.ZodType>(def: IntentDef<S>, check: IntentCheck<S>): void {
    const list = this.checks.get(def.name) ?? [];
    // Called only with data that the intent's schema has parsed.
    list.push(check as IntentCheck<z.ZodType>);
    this.checks.set(def.name, list);
  }

  /** Runs when a guard throws, so that the error is not lost with the refused intent. */
  onGuardFailed(listener: (failure: GuardFailure) => void): void {
    this.failureListeners.push(listener);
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
      const result = this.ask(intent, () => check(instance, intent));
      // As if the guard had let it on to validation.
      if (result === GUARD_FAILED && !entry.def.schema.safeParse(intent.data).success) return INVALID_DATA;
      if (result !== undefined) return result;
    }
    const parsed = entry.def.schema.safeParse(intent.data);
    if (!parsed.success) return INVALID_DATA;
    for (const check of this.checks.get(intent.name) ?? []) {
      const result = this.ask(intent, () => check(instance, intent.entity, parsed.data));
      if (result !== undefined) return result;
    }
    return entry.handler(instance, intent.entity, parsed.data);
  }

  /** A guard's answer. One that throws refuses: an error must not let an intent past it. */
  private ask(intent: QueuedIntent, check: () => IntentResult | undefined): IntentResult | undefined {
    try {
      return check();
    } catch (error) {
      for (const listener of this.failureListeners) listener({ entity: intent.entity, intent: intent.name, error });
      return GUARD_FAILED;
    }
  }
}
