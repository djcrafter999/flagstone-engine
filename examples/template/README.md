# My Game

A small game made with Flagstone: a village with an elder, a forest east
of it with rats, and a quest. Talk to the elder, bring her 3 rat tails and
she pays 25 gold and a healing potion.

- `flagstone.config.ts`: settings and modules (the RPG kit: `kitRpg()`).
- `content/`: tilesets, sprites, items, loot tables, NPCs, the elder's
  dialogue and quest, and the maps (`content/maps/town`, `content/maps/forest`).
- `map-scripts/world.ts`: the script that built the maps.
- `scripts/`: the potion.
- `tests/`: scenario tests that play the game headless.

Commands, run in this folder:

```
flagstone validate         check everything
flagstone dev              play it: open the printed URL
flagstone docs             reference for config, content and modules
flagstone map ascii town   look at a map as text
```
