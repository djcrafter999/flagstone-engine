import type { MapInstance } from './instance.ts';
import type { ModuleAccess } from './module.ts';
import type { Rng } from './rng.ts';
import type { World } from './world.ts';

/**
 * What a script receives (03-content-and-maps.md): the core services and
 * every enabled module's public API through `use` (decision 0007). Scripts
 * run inside the tick: no wall clock, no `Math.random`.
 */
export interface ScriptContext extends ModuleAccess {
  readonly world: World;
  /** The instance the script runs in. */
  readonly instance: MapInstance;
  readonly tick: number;
  readonly rng: Rng;
}

/** A script registered by ID and named from content (`"onUse": "starter:drink_potion"`). */
export interface ScriptDef<A = never> {
  readonly kind: 'flagstone:script';
  readonly id: string;
  readonly run: (ctx: ScriptContext, args: A) => unknown;
}

/** Any script, whatever arguments it takes. */
export type AnyScriptDef = ScriptDef<never>;

/**
 * Declares a script. `args` is what the caller passes: each content field
 * that takes a script says what it passes (the trigger's `onEnter` passes
 * `{ entity, trigger }`). Most callers ignore the return value; a field
 * that asks a question (a dialogue `script` condition) says what it reads.
 */
export function defineScript<A = Record<string, unknown>>(
  id: string,
  run: (ctx: ScriptContext, args: A) => unknown,
): ScriptDef<A> {
  return { kind: 'flagstone:script', id, run };
}

/** Is `value` a script made by `defineScript`? */
export function isScriptDef(value: unknown): value is AnyScriptDef {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'flagstone:script' &&
    'id' in value &&
    typeof value.id === 'string' &&
    'run' in value &&
    typeof value.run === 'function'
  );
}

/** The game's scripts by ID. */
export class ScriptRegistry {
  private readonly scripts = new Map<string, AnyScriptDef>();
  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  register(script: AnyScriptDef): void {
    if (this.scripts.has(script.id)) throw new Error(`Script '${script.id}' is defined twice.`);
    this.scripts.set(script.id, script);
  }

  has(id: string): boolean {
    return this.scripts.has(id);
  }

  /** Every registered script. */
  all(): AnyScriptDef[] {
    return [...this.scripts.values()];
  }

  /** Swaps the whole set (hot reload in `flagstone dev`). Duplicate IDs throw and change nothing. */
  replace(scripts: readonly AnyScriptDef[]): void {
    const ids = new Set(scripts.map((s) => s.id));
    if (ids.size !== scripts.length) throw new Error('Two scripts share an ID.');
    this.scripts.clear();
    for (const script of scripts) this.scripts.set(script.id, script);
  }

  ids(): string[] {
    return [...this.scripts.keys()].sort();
  }

  /**
   * Runs a script in an instance and returns what it returned (a caller
   * that asks a question, such as a dialogue condition, reads it). Unknown
   * IDs throw (validation reports them before boot).
   */
  run(id: string, instance: MapInstance, args: unknown): unknown {
    const script = this.scripts.get(id);
    if (script === undefined) throw new Error(`Unknown script '${id}'.`);
    const modules = this.world.modules;
    // A script trusts its caller for `args`; content names the script, the caller passes its arguments.
    const run = script.run as (ctx: ScriptContext, args: unknown) => unknown;
    return run(
      {
        world: this.world,
        instance,
        tick: this.world.tick,
        rng: this.world.rng,
        use: (m) => modules.use(m),
        has: (m) => modules.has(m),
      },
      args,
    );
  }
}
