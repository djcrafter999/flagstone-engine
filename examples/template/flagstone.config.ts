import { kitRpg } from '@flagstone-engine/kit-rpg';
import { defineGame } from '@flagstone-engine/schema';

// Players can read this whole file in the browser: no passwords, answers or secret rules here.
export default defineGame({
  id: 'mygame',
  name: 'My Game',
  version: '0.1.0',
  tileSize: 32,
  // Text in windows and the HUD, a quarter larger than the engine's own sizes (1 to 1.5).
  uiTextScale: 1.25,
  startMap: 'mygame:town',
  startPosition: { x: 6, y: 9 },
  player: { sprite: 'mygame:character', speedMs: 200 },
  // Names and floating text on the map, in screen pixels. Smaller names overlap less in crowds.
  // `aboveDark: 'own'`: night and fog don't cover the player's name, the target's and damage.
  mapText: { names: 12, floating: 13, aboveDark: 'own' },
  modules: [
    // Every RPG module (`npx flagstone docs modules`); override a module's config by its ID, `false` drops one.
    ...kitRpg({
      inventory: { currency: { name: 'gold', sprite: 'mygame:items' }, groundSprite: 'mygame:items' },
      skills: { startingSkills: ['mygame:firebolt'] },
    }),
  ],
});
