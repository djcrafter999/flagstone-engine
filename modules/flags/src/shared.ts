import type { EntityId } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineModule } from '@flagstone-engine/sim';
import { z } from 'zod';

/** A flag name: lowercase words, `:` and `.` allowed to group them (`elder.met`, `mygame:door_open`). */
export const FLAG_NAME = /^[a-z][a-z0-9_.:-]*$/;
/** Schema of a flag name (`FLAG_NAME`, at most 64 characters). */
export const FlagName = z.string().max(64).regex(FLAG_NAME, 'Use lowercase letters, digits, _ . : and -.');

/** The flags module's config: the second element of its `modules` entry. */
export const FlagsConfigSchema = z.strictObject({
  /** Most flags one character may hold; setting more fails (keeps saves small). */
  maxFlags: z
    .number()
    .int()
    .min(1)
    .default(1000)
    .describe('Most flags one character may hold; setting more fails (keeps saves small).'),
});
export type FlagsConfig = z.output<typeof FlagsConfigSchema>;

/** A character's flags and counters, by name. Absent means 0. Saved; sent to its owner. */
export const Flags = defineComponent({
  id: 'flags:flags',
  schema: z.strictObject({ values: z.record(z.string(), z.number()) }),
  version: 1,
  persist: true,
  sync: 'owner',
});

/** A flag changed (scripts and other modules listen). */
export const FlagChanged = defineEvent({
  name: 'flags:changed',
  schema: z.strictObject({ entity: z.number(), flag: z.string(), value: z.number(), previous: z.number() }),
  broadcast: false,
});

/** The flags module's definition, shared by its server and browser parts. */
export const flagsModule = defineModule({
  id: 'flags',
  version: '0.1.0',
  configSchema: FlagsConfigSchema,
  components: { Flags },
  events: { FlagChanged },
});

/**
 * The flags module's public server API: `ctx.use('flags')`. Flags are
 * numbers saved with the character (true is 1, false and unset are 0), so
 * one store holds both yes/no facts and counters.
 */
export interface FlagsApi {
  readonly config: FlagsConfig;
  /** The flag's value (0 when unset or the entity is unknown). */
  get(entity: EntityId, flag: string): number;
  /** Whether the flag is set to anything but 0. */
  is(entity: EntityId, flag: string): boolean;
  /** Sets a flag (true = 1, false or 0 removes it); false if the name is bad or the entity unknown. */
  set(entity: EntityId, flag: string, value?: number | boolean): boolean;
  /** Adds to a counter and returns the new value (NaN if it could not be set). */
  add(entity: EntityId, flag: string, by?: number): number;
  /** Removes a flag. */
  clear(entity: EntityId, flag: string): void;
  /** Every set flag, optionally only those starting with `prefix`. */
  all(entity: EntityId, prefix?: string): Readonly<Record<string, number>>;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    flags: FlagsApi;
  }
}
