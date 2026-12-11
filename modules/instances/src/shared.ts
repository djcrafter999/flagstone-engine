import type { MapId } from '@flagstone-engine/schema';
import { defineEvent, defineModule, type MapInstance } from '@flagstone-engine/sim';
import { z } from 'zod';

/** The instances module's config: the second element of its `modules` entry. */
export const InstancesConfigSchema = z.strictObject({
  /** How long a private instance stays after its last player leaves; then it is released (non-persistent maps forget it). */
  emptyLifetimeMs: z
    .number()
    .int()
    .min(0)
    .default(300_000)
    .describe(
      'How long a private instance stays after its last player leaves; then it is released (non-persistent maps forget it).',
    ),
  /** Most private instances of one map running at once; past it, portals to the map fail ("no room") until one is released. */
  maxInstances: z
    .number()
    .int()
    .min(1)
    .default(100)
    .describe(
      'Most private instances of one map running at once; past it, portals to the map fail ("no room") until one is released.',
    ),
});
export type InstancesConfig = z.output<typeof InstancesConfigSchema>;

/** A private instance was created for an owner (`party:<id>` or `player:<character>`). */
export const InstanceOpened = defineEvent({
  name: 'instances:opened',
  schema: z.strictObject({ map: z.string(), instance: z.string(), owner: z.string() }),
  broadcast: false,
});

/** A private instance is being released (emitted in it, just before). */
export const InstanceClosed = defineEvent({
  name: 'instances:closed',
  schema: z.strictObject({ map: z.string(), instance: z.string(), owner: z.string() }),
  broadcast: false,
});

/** The instances module's definition, shared by its server and browser parts. */
export const instancesModule = defineModule({
  id: 'instances',
  version: '0.1.0',
  optionalDependsOn: ['parties', 'chat'],
  configSchema: InstancesConfigSchema,
  events: { InstanceOpened, InstanceClosed },
  instancePolicies: {
    perParty:
      "One instance per party: members who take a portal to the map meet in their party's instance; a player without a party gets their own.",
    perPlayer: 'One instance per character.',
  },
});

/** A running private instance, for admin tools. */
export interface PrivateInstance {
  readonly map: MapId;
  /** The instance key (`party-3`, `player-7`). */
  readonly instance: string;
  readonly owner: string;
  readonly players: number;
  /** Ticks since the last player left (0 while players are in it). */
  readonly emptyTicks: number;
  /** Closing: players are being sent out; nobody new enters. */
  readonly closing: boolean;
}

/** The instances module's public server API: `ctx.use('instances')`. */
export interface InstancesApi {
  readonly config: InstancesConfig;
  /** Running private instances, by map and key. */
  list(): readonly PrivateInstance[];
  /** The owner of a private instance (`party:<id>`, `player:<character>`), if it is one. */
  ownerOf(instance: MapInstance): string | undefined;
  /**
   * Closes a private instance: its players are sent to the start position
   * and it is released once they are out. False if it is not a private
   * instance of this module.
   */
  close(instance: MapInstance): boolean;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    instances: InstancesApi;
  }
}
