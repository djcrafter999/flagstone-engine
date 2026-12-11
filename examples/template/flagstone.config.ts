import { kitRpg } from '@flagstone-engine/kit-rpg';
import { defineGame } from '@flagstone-engine/schema';

export default defineGame({
  id: 'mygame',
  name: 'My Game',
  version: '0.1.0',
  tileSize: 32,
  startMap: 'mygame:town',
  startPosition: { x: 6, y: 9 },
  player: { sprite: 'mygame:character', speedMs: 200 },
  modules: [
    // Every RPG module (`npx flagstone docs modules`); override a module's config by its ID, `false` drops one.
    ...kitRpg({
      inventory: { currency: { name: 'gold', sprite: 'mygame:items' }, groundSprite: 'mygame:items' },
      skills: { startingSkills: ['mygame:firebolt'] },
    }),
  ],
});
