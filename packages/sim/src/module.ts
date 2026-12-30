import {
  CORE_ENTITY_TYPES,
  type ContentCheck,
  type ContentFinding,
  type Problem,
  type ValidateOptions,
} from '@flagstone-engine/schema';
import type { z } from 'zod';
import type { ComponentDef } from './components.ts';
import type { EventDef } from './events.ts';
import type { IntentDef } from './intents.ts';

/** Module IDs: lowercase, start with a letter (`stats`, `my-quests`). */
export const MODULE_ID = /^[a-z][a-z0-9_-]*$/;

/**
 * What a module declares in its `shared.ts` (05-modules.md). Everything
 * here runs in Node and the browser.
 */
export interface ModuleSpec {
  readonly id: string;
  readonly version: string;
  /** Modules that must be enabled, and are set up before this one. */
  readonly dependsOn?: readonly string[];
  /** Modules this one integrates with when they are enabled (`ctx.has`). */
  readonly optionalDependsOn?: readonly string[];
  /** Validates the config given next to the module in `flagstone.config.ts`. */
  readonly configSchema?: z.ZodType;
  /** Component types, registered on the world before players join. IDs start with `<module id>:`. */
  readonly components?: Readonly<Record<string, ComponentDef>>;
  /** Content types loaded from `content/<type>/`, one zod schema each. */
  readonly contentTypes?: Readonly<Record<string, z.ZodType>>;
  /**
   * Content types (of this module's) the browser never receives in
   * `content.json`: data only the server needs, or that would spoil the
   * game (loot tables, dialogue trees). The client part cannot read them.
   */
  readonly serverOnlyContent?: readonly string[];
  /** Placed map entity types (`entities.json` `type`), each with a props schema. */
  readonly entityTypes?: Readonly<Record<string, z.ZodType>>;
  /** Intents players and bots may send. Names start with `<module id>:`. */
  readonly intents?: Readonly<Record<string, IntentDef>>;
  /** Events the module emits. Names start with `<module id>:`. */
  readonly events?: Readonly<Record<string, EventDef>>;
  /**
   * Instance policies the module provides, by name, with a one-line
   * description; maps choose one with `instancePolicy`. The server part
   * registers each with `ctx.instancePolicy(name, resolve)`.
   */
  readonly instancePolicies?: Readonly<Record<string, string>>;
  /**
   * Keys of a map's `properties` this module owns, each with a schema
   * (`lighting: z.object(...)`); `validate` checks maps that set them and
   * the editor's map form shows them. Other keys stay free.
   */
  readonly mapProperties?: Readonly<Record<string, z.ZodType>>;
  /** Keys of a tileset tile's `properties` this module owns (a torch tile's `light`), each with a schema. */
  readonly tileProperties?: Readonly<Record<string, z.ZodType>>;
  /**
   * Checks content of this module's types, by type, for what a schema
   * cannot know: values that depend on another module's config. What a
   * check returns is a warning (TW1080) in `validate` and the editor.
   * `value` is parsed by the type's schema.
   */
  readonly contentChecks?: Readonly<
    Record<string, (value: unknown, game: ContentCheckContext) => readonly ContentFinding[]>
  >;
}

/** What a module's content check can ask about the game. */
export interface ContentCheckContext {
  /** The parsed config of an enabled module; undefined when it is not enabled. */
  moduleConfig(id: string): unknown;
}

/** A module definition: the spec, with dependency lists filled in. */
export type ModuleDef<S extends ModuleSpec = ModuleSpec> = S & {
  readonly kind: 'flagstone:module';
  readonly dependsOn: readonly string[];
  readonly optionalDependsOn: readonly string[];
};

/** Declares a module. The result is plain data, safe to import anywhere. */
export function defineModule<const S extends ModuleSpec>(spec: S): ModuleDef<S> {
  return {
    ...spec,
    kind: 'flagstone:module',
    dependsOn: spec.dependsOn ?? [],
    optionalDependsOn: spec.optionalDependsOn ?? [],
  };
}

/** The parsed config type of a module. */
export type ModuleConfig<M extends ModuleSpec> = M['configSchema'] extends z.ZodType
  ? z.output<M['configSchema']>
  : Record<string, never>;

/**
 * Public APIs of server modules by module ID, for `ctx.use`. Each module
 * adds its own entry:
 *
 * ```ts
 * declare module '@flagstone-engine/sim' {
 *   interface ModuleApis { stats: StatsApi }
 * }
 * ```
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by module declaration merging.
export interface ModuleApis {}

/** Reaches enabled modules' public APIs. */
export interface ModuleAccess {
  /** The public API of an enabled module. Throws if it is not enabled or not declared as a dependency. */
  use<K extends keyof ModuleApis>(id: K): ModuleApis[K];
  /** Whether a module is enabled. */
  has(id: string): boolean;
}

/** A module as given in the config: the definition alone, or one of its parts (server, client). */
export interface ModulePartLike {
  readonly kind: string;
  readonly def: ModuleDef;
}

/** One enabled module after resolution, in dependency order. */
export interface ResolvedModule<P> {
  readonly def: ModuleDef;
  /** The part (server or client) that was given, if any. */
  readonly part: P | undefined;
  /** Parsed by the module's `configSchema`. */
  readonly config: unknown;
}

/** The enabled modules in dependency order, what they add to the game's formats, and the problems found. */
export interface ResolveModulesResult<P> {
  readonly modules: ResolvedModule<P>[];
  readonly problems: Problem[];
  /** Content types of the enabled modules, by folder name. */
  readonly contentTypes: Readonly<Record<string, z.ZodType>>;
  /** Content types the enabled modules keep from the browser (`serverOnlyContent`). */
  readonly serverOnlyContent: readonly string[];
  /** Placed entity types of the enabled modules (core types not included). */
  readonly entityTypes: Readonly<Record<string, z.ZodType>>;
  /** Instance policies of the enabled modules, with their descriptions (`shared`, the core's, not included). */
  readonly instancePolicies: Readonly<Record<string, string>>;
  /** Map property keys of the enabled modules, with their schemas. */
  readonly mapProperties: Readonly<Record<string, z.ZodType>>;
  /** Tile property keys of the enabled modules, with their schemas. */
  readonly tileProperties: Readonly<Record<string, z.ZodType>>;
  /** Content checks of the enabled modules, ready to run. */
  readonly contentChecks: readonly ContentCheck[];
}

const CORE_CONTENT = ['tilesets', 'sprites', 'maps', 'prefabs', 'scripts'];
const CORE_ENTITIES = ['spawn_point', 'portal', 'stairs', 'trigger'];
const CORE_POLICIES = ['shared'];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Is `value` a module definition made by `defineModule`? */
export function isModuleDef(value: unknown): value is ModuleDef {
  return isRecord(value) && value.kind === 'flagstone:module' && typeof value.id === 'string';
}

/**
 * Checks the config's `modules` list and orders it so every module comes
 * after its dependencies (ties in config order). `partKind` names the part
 * this runtime wants (`flagstone:server-module`); plain definitions are
 * accepted too (modules with no part for this runtime).
 */
export function resolveModules<P extends ModulePartLike>(
  entries: readonly unknown[],
  partKind: string,
  configFile: string,
): ResolveModulesResult<P> {
  const problems: Problem[] = [];
  const found: { def: ModuleDef; part: P | undefined; config: unknown; at: string }[] = [];
  const fail = (path: string, code: string, message: string, fix: string): void => {
    problems.push({ code, severity: 'error', file: configFile, path, message, fix });
  };
  entries.forEach((entry, i) => {
    const at = `/modules/${i}`;
    const [value, rawConfig] = Array.isArray(entry) ? entry : [entry, undefined];
    let def: ModuleDef | undefined;
    let part: P | undefined;
    if (isModuleDef(value)) def = value;
    else if (isRecord(value) && value.kind === partKind && isModuleDef(value.def)) {
      def = value.def;
      // Checked just above: the kind this runtime asked for, holding a definition.
      part = value as unknown as P;
    } else if (isRecord(value) && typeof value.kind === 'string' && isModuleDef(value.def)) def = value.def;
    if (def === undefined) {
      fail(
        at,
        'TW1200',
        'This entry is not a module.',
        'Import the module package in flagstone.config.ts and list it as [module, config].',
      );
      return;
    }
    if (!MODULE_ID.test(def.id)) {
      fail(at, 'TW1201', `Module ID '${def.id}' is not valid.`, 'Use lowercase letters, digits, _ and -.');
      return;
    }
    if (found.some((f) => f.def.id === def.id)) {
      fail(at, 'TW1201', `Module '${def.id}' is listed twice.`, 'Remove one of the entries.');
      return;
    }
    const namespaced = [
      ...Object.values(def.components ?? {}).map((c) => ['component', c.id] as const),
      ...Object.values(def.intents ?? {}).map((x) => ['intent', x.name] as const),
      ...Object.values(def.events ?? {}).map((x) => ['event', x.name] as const),
    ];
    for (const [what, name] of namespaced)
      if (!name.startsWith(`${def.id}:`))
        fail(
          at,
          'TW1205',
          `Module '${def.id}' declares ${what} '${name}' outside its namespace.`,
          `Name it '${def.id}:${name.split(':').pop() ?? name}'.`,
        );
    let config: unknown = rawConfig ?? {};
    if (def.configSchema !== undefined) {
      const parsed = def.configSchema.safeParse(config);
      if (!parsed.success) {
        for (const issue of parsed.error.issues)
          fail(
            `${at}/1${issue.path.length === 0 ? '' : `/${issue.path.map(String).join('/')}`}`,
            'TW1204',
            `Config of module '${def.id}': ${issue.message}`,
            `See the module's README for its config; fix the value in flagstone.config.ts.`,
          );
        return;
      }
      config = parsed.data;
    }
    found.push({ def, part, config, at });
  });

  const byId = new Map(found.map((f) => [f.def.id, f]));
  for (const f of found)
    for (const dep of f.def.dependsOn)
      if (!byId.has(dep))
        fail(
          f.at,
          'TW1202',
          `Module '${f.def.id}' needs module '${dep}', which is not enabled.`,
          `Add [${dep}, {...}] to modules in flagstone.config.ts, or remove '${f.def.id}'.`,
        );

  // Depth-first order: dependencies (hard and optional, when enabled) first.
  const ordered: typeof found = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (f: (typeof found)[number], chain: readonly string[]): void => {
    const s = state.get(f.def.id);
    if (s === 'done') return;
    if (s === 'visiting') {
      fail(
        f.at,
        'TW1203',
        `Modules depend on each other in a cycle: ${[...chain, f.def.id].join(' -> ')}.`,
        'Break the cycle: make one dependency optional (optionalDependsOn) or talk through events.',
      );
      return;
    }
    state.set(f.def.id, 'visiting');
    for (const dep of [...f.def.dependsOn, ...f.def.optionalDependsOn]) {
      const d = byId.get(dep);
      if (d !== undefined) visit(d, [...chain, f.def.id]);
    }
    state.set(f.def.id, 'done');
    ordered.push(f);
  };
  for (const f of found) visit(f, []);

  const contentTypes: Record<string, z.ZodType> = {};
  const entityTypes: Record<string, z.ZodType> = {};
  const instancePolicies: Record<string, string> = {};
  const mapProperties: Record<string, z.ZodType> = {};
  const tileProperties: Record<string, z.ZodType> = {};
  const owners = new Map<string, string>();
  for (const f of ordered) {
    const add = <V>(
      kind: 'content type' | 'entity type' | 'instance policy' | 'map property' | 'tile property',
      name: string,
      schema: V,
      into: Record<string, V>,
      core: readonly string[],
    ): void => {
      const key = `${kind}:${name}`;
      const owner = core.includes(name) ? 'the core' : owners.get(key);
      if (owner !== undefined) {
        fail(
          f.at,
          'TW1206',
          `Module '${f.def.id}' adds ${kind} '${name}', which ${owner === 'the core' ? 'the core' : `module '${owner}'`} already has.`,
          `Rename the ${kind} in one of the modules.`,
        );
        return;
      }
      owners.set(key, f.def.id);
      into[name] = schema;
    };
    for (const [name, schema] of Object.entries(f.def.contentTypes ?? {}))
      add('content type', name, schema, contentTypes, CORE_CONTENT);
    for (const [name, schema] of Object.entries(f.def.entityTypes ?? {}))
      add('entity type', name, schema, entityTypes, CORE_ENTITIES);
    for (const [name, about] of Object.entries(f.def.instancePolicies ?? {}))
      add('instance policy', name, about, instancePolicies, CORE_POLICIES);
    for (const [name, schema] of Object.entries(f.def.mapProperties ?? {}))
      add('map property', name, schema, mapProperties, []);
    for (const [name, schema] of Object.entries(f.def.tileProperties ?? {}))
      add('tile property', name, schema, tileProperties, []);
  }
  const configs = new Map(ordered.map((f) => [f.def.id, f.config]));
  const game: ContentCheckContext = { moduleConfig: (id) => configs.get(id) };
  const contentChecks = ordered.flatMap((f) =>
    Object.entries(f.def.contentChecks ?? {}).map(
      ([type, check]): ContentCheck => ({ type, check: (value) => check(value, game) }),
    ),
  );
  return {
    modules: ordered.map(({ def, part, config }) => ({ def, part, config })),
    problems,
    contentTypes,
    serverOnlyContent: ordered.flatMap((f) => f.def.serverOnlyContent ?? []).sort(),
    entityTypes,
    instancePolicies,
    mapProperties,
    tileProperties,
    contentChecks,
  };
}

/**
 * What `validateProject` needs to know about the enabled modules: their
 * placed entity types (with the core's), content types, instance
 * policies, map and tile property schemas and content checks.
 */
export function moduleValidateOptions(
  modules: Pick<
    ResolveModulesResult<unknown>,
    'entityTypes' | 'contentTypes' | 'instancePolicies' | 'mapProperties' | 'tileProperties'
  > &
    Partial<Pick<ResolveModulesResult<unknown>, 'contentChecks'>>,
): ValidateOptions {
  return {
    entityTypes: { ...CORE_ENTITY_TYPES, ...modules.entityTypes },
    contentTypes: modules.contentTypes,
    instancePolicies: new Set(['shared', ...Object.keys(modules.instancePolicies)]),
    mapProperties: modules.mapProperties,
    tileProperties: modules.tileProperties,
    contentChecks: modules.contentChecks ?? [],
  };
}
