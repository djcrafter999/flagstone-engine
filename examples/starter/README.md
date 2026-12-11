# Starter game

The reference game used by the engine's acceptance tests.

It is a 32x32 town map and a 16x12 cave in content files
(`content/maps/`), built by one map script, `map-scripts/starter.ts` (a test
checks the committed files are its output; its comment says how to rebuild
them). The house in the north-west has an upper floor (stairs `UP` at
(7, 4)) and a roof that hides while you are inside; the purple portal at
(28, 2) leads to the cave.

It enables every M4 module (`flagstone.config.ts`): stats, inventory,
combat, npc and chat. Rats wander the meadows south-west (6, 21) and
south-east (24, 27) of the town and only fight back; the Cave Lurker past
the cave's pool attacks anyone who comes within 3 tiles. They drop rat
tails, lurker fangs, healing potions (`scripts/potions.ts`), gold and some
equipment (`content/items/`, `content/loot_tables/`). Remove the modules
from the config and the game still runs: the NPC, item and loot files and
the spawners are then ignored with warnings. Gameplay tests live in
`tests/`.

The placeholder art (tiles, the character, the creatures and the item
icons) and its tileset and sprite definitions come from
`pnpm art:placeholder --tile-size 32 --game examples/starter`; a test
checks the committed files still match the generator.

Effects (M9, decision 0047): lighting, particles, weather and audio are
enabled. The day lasts 24 minutes; street lamps, lit windows and a
campfire with smoke (south of the square) light the town at night, the
cave and the warren are dark with torches, the town's weather turns to
rain or fog now and then, hits throw sparks, Firebolt casts glow, and
hits, pickups and casts make sounds over town and cave music (placeholder
sounds from `pnpm art:placeholder --sounds --game examples/starter`).
See it with `... map render town --dir examples/starter --effects all
--time 22:00 --weather starter:rain --out night.png`, or add `?stats` to
the page URL for frame times.

Check it with `node packages/cli/dist/bin.js validate examples/starter`, and
look at the map with `... map ascii town --dir examples/starter`.

Run it from the repository root:

```
pnpm build
pnpm dev            # flagstone dev examples/starter
```

Then open the printed URL in two tabs, create an account and a character.
Saves go to `data/starter.db` (not committed). For quick tests add
`?name=alice` to skip the login: it uses the account and character `alice`
with a development password. Lines typed into the terminal run as admin
commands (`help` lists them).
