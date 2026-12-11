import { building } from '@flagstone-engine/building';
import type { buildingModule } from '@flagstone-engine/building/shared';
import { chat } from '@flagstone-engine/chat';
import type { chatModule } from '@flagstone-engine/chat/shared';
import { combat } from '@flagstone-engine/combat';
import type { combatModule } from '@flagstone-engine/combat/shared';
import { dialogue } from '@flagstone-engine/dialogue';
import type { dialogueModule } from '@flagstone-engine/dialogue/shared';
import { flags } from '@flagstone-engine/flags';
import type { flagsModule } from '@flagstone-engine/flags/shared';
import { guilds } from '@flagstone-engine/guilds';
import type { guildsModule } from '@flagstone-engine/guilds/shared';
import { instances } from '@flagstone-engine/instances';
import type { instancesModule } from '@flagstone-engine/instances/shared';
import { inventory } from '@flagstone-engine/inventory';
import type { inventoryModule } from '@flagstone-engine/inventory/shared';
import { npc } from '@flagstone-engine/npc';
import type { npcModule } from '@flagstone-engine/npc/shared';
import { parties } from '@flagstone-engine/parties';
import type { partiesModule } from '@flagstone-engine/parties/shared';
import { pvp } from '@flagstone-engine/pvp';
import type { pvpModule } from '@flagstone-engine/pvp/shared';
import { quests } from '@flagstone-engine/quests';
import type { questsModule } from '@flagstone-engine/quests/shared';
import { shops } from '@flagstone-engine/shops';
import type { shopsModule } from '@flagstone-engine/shops/shared';
import { skills } from '@flagstone-engine/skills';
import type { skillsModule } from '@flagstone-engine/skills/shared';
import { stats } from '@flagstone-engine/stats';
import type { statsModule } from '@flagstone-engine/stats/shared';
import { trade } from '@flagstone-engine/trade';
import type { tradeModule } from '@flagstone-engine/trade/shared';
import type { z } from 'zod';

type Input<M extends { configSchema: z.ZodType }> = z.input<M['configSchema']>;

/**
 * Config for each module of the kit, by module ID: an object replaces the
 * kit's default config for that module; `false` leaves the module out.
 */
export interface KitRpgOverrides {
  stats?: Input<typeof statsModule> | false;
  flags?: Input<typeof flagsModule> | false;
  inventory?: Input<typeof inventoryModule> | false;
  combat?: Input<typeof combatModule> | false;
  npc?: Input<typeof npcModule> | false;
  chat?: Input<typeof chatModule> | false;
  quests?: Input<typeof questsModule> | false;
  shops?: Input<typeof shopsModule> | false;
  dialogue?: Input<typeof dialogueModule> | false;
  skills?: Input<typeof skillsModule> | false;
  trade?: Input<typeof tradeModule> | false;
  parties?: Input<typeof partiesModule> | false;
  guilds?: Input<typeof guildsModule> | false;
  pvp?: Input<typeof pvpModule> | false;
  instances?: Input<typeof instancesModule> | false;
  building?: Input<typeof buildingModule> | false;
}

/** The kit's modules in setup order, each with its default config. */
const KIT = [
  ['stats', stats, {}],
  ['flags', flags, {}],
  ['inventory', inventory, {}],
  ['combat', combat, {}],
  ['npc', npc, { factions: { monsters: { hostileTo: ['players'] }, town: { hostileTo: [] } } }],
  ['chat', chat, {}],
  ['quests', quests, {}],
  ['shops', shops, {}],
  ['dialogue', dialogue, {}],
  ['skills', skills, {}],
  ['trade', trade, {}],
  ['parties', parties, {}],
  ['guilds', guilds, {}],
  ['pvp', pvp, {}],
  ['instances', instances, {}],
  ['building', building, {}],
] as const;

/** The module IDs of the kit, in setup order. */
export const KIT_RPG_MODULES: readonly (keyof KitRpgOverrides)[] = KIT.map(([id]) => id);

/**
 * Every RPG module with default configs (decision 0043):
 * `modules: kitRpg({ inventory: { bagSlots: 30 }, pvp: false })`, or
 * `modules: [...kitRpg(), [myModule, {}]]` to add a game's own.
 * An override replaces that module's default config as a whole.
 */
export function kitRpg(overrides: KitRpgOverrides = {}): [unknown, unknown][] {
  const out: [unknown, unknown][] = [];
  for (const [id, module, config] of KIT) {
    const own = overrides[id];
    if (own === false) continue;
    out.push([module, own ?? config]);
  }
  return out;
}
