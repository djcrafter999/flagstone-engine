import type { EntityId } from '@flagstone-engine/schema';
import { defineScript } from '@flagstone-engine/sim';
import type {} from '@flagstone-engine/stats/shared';

/** Healing Potion (`content/items/loot.json`): restores 30 health. */
export const drinkPotion = defineScript<{ user: EntityId }>('starter:drink_potion', (ctx, { user }) => {
  if (ctx.has('stats')) ctx.use('stats').heal(user, 30);
});
