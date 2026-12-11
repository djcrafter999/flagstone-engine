import { audio } from '@flagstone-engine/audio';
import { kitRpg } from '@flagstone-engine/kit-rpg';
import { lighting } from '@flagstone-engine/lighting';
import { particles } from '@flagstone-engine/particles';
import { defineGame } from '@flagstone-engine/schema';
import { weather } from '@flagstone-engine/weather';

export default defineGame({
  id: 'starter',
  name: 'Flagstone Starter',
  version: '0.1.0',
  tileSize: 32,
  tickRate: 20,
  startMap: 'starter:town',
  startPosition: { x: 12, y: 9 },
  player: { sprite: 'starter:character', speedMs: 200 },
  modules: [
    ...kitRpg({
      inventory: {
        equipSlots: ['head', 'chest', 'main_hand', 'off_hand', 'ring'],
        currency: { name: 'gold', sprite: 'starter:items' },
        groundSprite: 'starter:items',
      },
      combat: { swingMs: 1500 },
      skills: { startingSkills: ['starter:firebolt', 'starter:mend'] },
      // Duels anywhere; the arena east of the lake is open PvP, the town square is safe (map entities).
      pvp: { mode: 'duel', dropCurrency: 0.1 },
    }),
    // Effects (M9): day and night with lamps, the campfire, rain and fog in town, sounds and music.
    [lighting, { startTime: '08:00' }],
    [particles, {}],
    [weather, {}],
    [audio, {}],
  ],
});
