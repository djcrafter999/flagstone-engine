# kit-rpg

Every RPG module in one call, with default configs (decision 0043):
stats, flags, inventory, combat, npc, chat, quests, shops, dialogue,
skills, trade, parties, guilds, pvp, instances, building.

```ts
import { kitRpg } from '@flagstone-engine/kit-rpg';

export default defineGame({
  // ...
  modules: kitRpg({
    inventory: { currency: { name: 'gold', sprite: 'mygame:items' } },
    skills: { startingSkills: ['mygame:firebolt'] },
    pvp: false, // leave a module out
  }),
});
```

Add a game's own modules after the kit: `modules: [...kitRpg(), [myModule, {}]]`.

- An override replaces that module's default config as a whole (it is
  not merged), and is type-checked against the module's config.
- Defaults are each module's own, except npc: factions `monsters`
  (hostile to players) and `town` (hostile to nobody).
- `KIT_RPG_MODULES` lists the module IDs in setup order.

Each module's README and `flagstone docs module <id>` describe its
config.
