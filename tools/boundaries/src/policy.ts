/**
 * The dependency policy from docs/02-architecture.md, as data.
 *
 * Changing this file changes the architecture: agree on it first, and
 * update the table in that document.
 */

/** Where an engine package's code runs. */
export type Runtime = 'iso' | 'node' | 'browser';

/** Rules for one engine package under `packages/`. */
export interface EnginePackagePolicy {
  /** `iso` code runs in Node and browsers, so it may use neither Node built-ins nor the DOM. */
  readonly runtime: Runtime;
  /** Engine packages (directory names) this package may import. */
  readonly mayImport: readonly string[];
  /** Simulation code: no wall clock, no ambient randomness, no timers. */
  readonly deterministic: boolean;
}

const ISO_BASE = ['schema', 'protocol', 'sim'] as const;

/** Every engine package, keyed by its directory name under `packages/`. */
export const ENGINE_PACKAGES: Readonly<Record<string, EnginePackagePolicy>> = {
  schema: { runtime: 'iso', mayImport: [], deterministic: false },
  protocol: { runtime: 'iso', mayImport: ['schema'], deterministic: false },
  sim: { runtime: 'iso', mayImport: ['schema', 'protocol'], deterministic: true },
  server: { runtime: 'node', mayImport: [...ISO_BASE], deterministic: false },
  client: { runtime: 'browser', mayImport: [...ISO_BASE], deterministic: false },
  'renderer-pixi': { runtime: 'browser', mayImport: [...ISO_BASE, 'client'], deterministic: false },
  ui: { runtime: 'browser', mayImport: [...ISO_BASE, 'client'], deterministic: false },
  bots: { runtime: 'node', mayImport: [...ISO_BASE], deterministic: false },
  testkit: { runtime: 'node', mayImport: [...ISO_BASE, 'server', 'bots'], deterministic: false },
  'tiled-import': { runtime: 'node', mayImport: ['schema'], deterministic: false },
  editor: {
    runtime: 'browser',
    mayImport: [...ISO_BASE, 'client', 'renderer-pixi', 'ui'],
    deterministic: false,
  },
  cli: {
    runtime: 'node',
    mayImport: [
      'schema',
      'protocol',
      'sim',
      'server',
      'client',
      'renderer-pixi',
      'ui',
      'bots',
      'testkit',
      'tiled-import',
      'editor',
    ],
    deterministic: false,
  },
};

/** Engine packages that modules (under `modules/`) may import. Modules may also import other modules. */
export const MODULE_MAY_IMPORT: readonly string[] = ['schema', 'protocol', 'sim', 'server', 'client'];

/** Third-party packages that only some engine packages may use. */
export const RESTRICTED_EXTERNALS: readonly {
  readonly names: readonly string[];
  readonly onlyIn: readonly string[];
}[] = [
  { names: ['pixi.js'], onlyIn: ['renderer-pixi'] },
  { names: ['better-sqlite3', 'node:sqlite', 'sqlite3'], onlyIn: ['server', 'cli'] },
];

/** Nondeterministic APIs banned in simulation code, with what to use instead. */
export const NONDETERMINISTIC_APIS: readonly {
  readonly pattern: RegExp;
  readonly name: string;
  readonly instead: string;
}[] = [
  { pattern: /\bMath\s*\.\s*random\b/, name: 'Math.random', instead: 'world.rng' },
  { pattern: /\bDate\s*\.\s*now\b/, name: 'Date.now', instead: 'the tick counter' },
  { pattern: /\bDate\s*\(/, name: 'Date()', instead: 'the tick counter' },
  { pattern: /\bperformance\s*\.\s*now\b/, name: 'performance.now', instead: 'the tick counter' },
  { pattern: /\bprocess\s*\.\s*hrtime\b/, name: 'process.hrtime', instead: 'the tick counter' },
  { pattern: /\bsetTimeout\b/, name: 'setTimeout', instead: 'the scheduler (runs on ticks)' },
  { pattern: /\bsetInterval\b/, name: 'setInterval', instead: 'the scheduler (runs on ticks)' },
  { pattern: /\bsetImmediate\b/, name: 'setImmediate', instead: 'the scheduler (runs on ticks)' },
  { pattern: /\bcrypto\s*\.\s*getRandomValues\b/, name: 'crypto.getRandomValues', instead: 'world.rng' },
  { pattern: /\bcrypto\s*\.\s*randomUUID\b/, name: 'crypto.randomUUID', instead: 'world.rng' },
];
