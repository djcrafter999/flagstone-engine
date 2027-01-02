# Changelog

All engine and module packages share one version (`docs/versioning.md`).
Each entry lists user-visible changes; breaking changes and deprecations
come with upgrade notes.

## Unreleased

## 1.6.1 - 2027-01-02

- Fixed (`ui`): on a small phone, or one held sideways, the chat and the hotbar lay
  over the page where a new player creates a character, so its name field could not
  be tapped (since 1.5.0). The login, character and message pages are now above the
  game's windows and HUD, fit pages from 320 px wide, and scroll on a page that is too
  short for them. **Upgrading:** a game's own rules against this, such as a `z-index`
  for `.tw-ui` or `min-width: 0` for its fields, can go.
- Fixed (`client`): a button clicked with the mouse got a focus ring at the next
  key press, such as a step with W, and closing a window could give the focus
  back to it. It now lets go of the focus then, to its window if it is in one. A
  button reached with Tab keeps its focus and its ring.
- Fixed (`client`, `chat`): on touch screens the text of the fields in windows and
  of the chat's input is at least 16 px, so Safari does not zoom the page in when a
  player taps one. In a narrow party window the Invite button goes under the name.
  **Upgrading:** a field of your own with a font size of its own keeps it; give it
  `max(16px, ...)` on touch screens.
- Fixed (`client`): with a round trip of about 150 ms or more, a held walking key
  walked slower than a click: 250 ms for a 200 ms tile at 200 ms, 450 ms at 400 ms.
  It now walks at the player's own speed. Shorter round trips work as before.
- Fixed (template): after a crash or restart of Caddy alone, every page answered
  502 until both containers were restarted. `deploy/compose.yaml` now keeps the
  network in a container of its own. `docs/deploy.md` also says how to limit
  Docker's logs and clear its build cache. **Upgrading:** a game that is already
  deployed copies the new file; `docs/deploy.md`, "Run it on the server with
  Docker", has the steps.
- Fixed (`client`): a tall window in the centre, such as the skill book with ten
  skills, covered the hotbar. It now ends above it and scrolls.
- Fixed (`client`): a window opened last could be hidden behind a long one that was
  open already, such as the bag behind the build window. It is now drawn in front.

## 1.6.0 - 2026-12-31

- Security (`server`): updated `ws` to 8.23.4, which fixes two published
  security advisories in that package.
- Fixed (`client`): letting go of a walking key just as the next step began
  could draw the player one tile further and then back.
- Fixed (`npc`): `flagstone validate` said nothing about an NPC's `bonus` or
  `attributes` with a name the stats module does not know, such as
  `"bonus": { "attack": 3 }`, which does nothing. It now warns (TW1080). The
  game loads and plays as before. **Upgrading:** for a stronger attack set
  `attributes` or `level`; remove the names it warns about.
- Added: `contentChecks` in `defineModule` lets a module warn about content
  values that depend on another module's config.
- Fixed (`cli`): `map render --out` makes the folder of the picture when it
  does not exist, instead of failing with a stack trace.
- Fixed: the `teleport` command answered that it worked when the map's instance
  policy turned the character away, or when the floor had no free tile. It now
  fails and says why, and `screenshot --at` stops with TWC024 instead of
  saving a picture of the wrong map.
- Added: on touch screens a row of buttons at the top of the page opens and
  closes each window that has a key: bag, equipment, skills, quests, party,
  guild, build, sound and a game's own. `windowButtons` in
  `flagstone.config.ts` is `'touch'` (default), `'always'` or `'never'`.
  **Upgrading:** a game with its own buttons for touch can set `'never'`.
- Added: `ctx.openPanel(id)` in a module's client part opens any window by its
  panel ID, also another module's (`quests:log`).
- Changed: on touch screens a window's x is 44 px square, and the login page's
  fields have 16 px text, so Safari does not zoom in on them. The login panel
  fits pages narrower than 316 px.
- Added: a window that opens takes the keyboard focus and gives it back when it
  closes, and a redraw keeps the focus on the same button (after a purchase, for
  example). Walking keys work as before, and nothing happens to a player who is
  typing. Panels can set `quiet` (an invitation leaves the focus alone while the
  player is in another window) and `onKey` (keys while the window is open).
  **Upgrading:** a window of your own that rebuilds a list keeps the focus if
  the buttons of each row have a `data-` attribute of their own. A window that
  calls `focus()` when it opens goes on working.
- Added (`dialogue`): 1 to 9, also on the number pad, choose an answer. While a
  conversation is open they do not fire the hotbar.
- Changed: a button with the keyboard focus is pressed once while Enter is held,
  not again and again.
- Added: `uiTextScale` in `flagstone.config.ts`, 1 (default) to 1.5, makes the
  text in every engine window and HUD element larger. `flagstone new` starts a
  game with 1.25. A module's own panels follow it where they inherit the size;
  `textSize(px)` and the style variable `--tw-text-scale` are for the rest.
- Changed (`pvp`, `parties`): the zone line and the party list have a dark
  background, so they can be read over grass and roads. **Upgrading:** a game
  with a stand-in style for this can drop it.
- Changed (`chat`): tabs that do not fit beside each other go on a second line.
- Fixed: on a narrow page the chat covered an open bag. Windows are now drawn
  above the HUD.
- Added (`stats`): `showLevel: false` in the module's config leaves levels and
  XP out of what players see: the character frame, the level-up text, combat's
  target frame and the party windows. Levels still count. The default, `true`,
  looks as before. In a client module, `ctx.use('stats').showLevel` tells which.
- Added (`skills`): a status with `showTime: false` in its content file has no
  seconds on its icon, for one that lasts until something takes it away.
- Added (`client`): a module's browser part can keep the player in place
  without a shaking picture. `ctx.canStep((from, to) => boolean)` is asked
  before a step from a key or a click is sent and drawn, and
  `ctx.holdWalking({ resume })` stops walking until the function it returns is
  called; `resume` says whether a key that is still down then walks on
  (`walk`, the default) or must be pressed again (`press`). Keep the guard on
  the server. **Upgrading:** a game that kept walking keys from the engine
  itself can use these instead.
- Fixed (`skills`, `combat`): with a walking key held, a player with a status
  that prevents moving, or a dead one, was drawn stepping off its tile and
  back again and again.
- Fixed (`client`): letting go of one of two keys for the same direction, such
  as W and the up arrow, stopped the walk for a moment.
- Added (`combat`): `respawnAt(rule)` picks where a player comes back, such as
  a graveyard, a bed or a dungeon's entrance, on the map they died on or on
  another one. Without a rule the config's `respawn` place is used, as before.
- Added: `mapText: { names, floating }` in `flagstone.config.ts`, the size of
  names and floating text on the map in screen pixels. The defaults are the
  sizes of earlier versions, 10 and 11; new games start with 12 and 13. Module
  client parts read it as `ctx.mapText`, and a renderer gets it through the
  optional `setMapText`.
- Added: a `Decoration` can replace or hide a name tag (`label`, empty hides
  it) and move it (`labelOffset`, `labelFrom`). Chat, trade and saves keep the
  real name.
- Fixed (`inventory`): the names of items on one tile were printed over each
  other. They now stack upwards, the one a click picks up first at the bottom:
  at most four, then "+3 more". An item that lies alone looks as before.
- Added (`testkit`, `bots`): test bots with network delay.
  `world.bot(name, { delayTicks: 2 })` holds everything a bot sends and gets
  for 2 ticks each way, the same in every run; `connectBot(url, { name,
  delayMs: 100 })` does it in real time. `delayTransport` wraps a connection
  with a delay of your own. `world.bot`'s options have a name,
  `WorldBotOptions`.
- Added (`cli`): `c.player.button(panelId, text)` in a capture script clicks
  the first button in an open window whose text contains `text`, so a capture
  can buy, answer in a dialogue or build. Without such a button the capture
  fails and lists the buttons there are.
- Added (`quests`): `tracker` in a quest's content file says when the tracker
  lists it: `true` (default), `false`, or a list of maps to show it on. The
  quest log always has it.
- Docs: a warning that players can read all of `flagstone.config.ts`, a
  module's `shared.ts` and `client.ts`, map `properties` and most content,
  because they are in the browser's files. The security page lists what is
  public and what stays on the server, and new games say it in their config
  and `AUTHORING.md`.
- Added: `mapText.aboveDark` draws text above darkness and weather. `own` is
  for the player's name, the target's name, bars and ring, and floating text;
  `all` is for every name, which shows who stands in the dark. The default is
  `none`, as before; new games start with `own`. Names under a roof and on
  hidden floors stay hidden.
- Added: the game follows the system's setting for less motion
  (`prefers-reduced-motion`), also while the page is open. For players who
  have it on there are no particles, weather and lights stand still, looping
  sprites and tiles stay on their first frame, and floating text fades in
  place. Everybody else sees the game as before. A particle effect with
  `essential: true` is always drawn, and `ctx.reducedMotion()` tells a game's
  own effects. A renderer gets it through the optional `setReducedMotion`.
  **Upgrading:** mark particles that tell the player something as `essential`.
- Fixed (`client`): a HUD element with a class of its own next to `tw-hud` was
  passed over when windows and the chat were placed, so windows covered it, and
  on a narrow page the chat did too. A window with a class of its own next to
  `tw-window` did not take the focus, and Escape did not close it.
  **Upgrading from 1.4 or older:** since 1.5.0 a window ends above the HUD
  elements under it and scrolls. Look at your own long windows on a small page:
  buttons at their end may need `position: sticky; bottom: -6px` and a
  background to stay in sight, and a height limit of your own inside the window
  can go.

## 1.5.0 - 2026-12-30

- Fixed: the browser tab and the login page's heading show the game's `name`
  from its config instead of "Flagstone", in `dev` and `start`. A client
  that sets `document.title` itself keeps working and can drop that line.
- Fixed (`parties`, `guilds`): in a game without the chat module, a refused
  invitation or other party or guild action showed nothing. The reason now
  shows in the party or guild window, or over the player while that window is
  closed. The party window mentions `/p` only with chat.
- Added (`shops`): the shop window has "Sell all" for a stack of more than one,
  and "Buy 10" for items that stack (fewer when a stack holds fewer or fewer
  are left). "For sale" is left out when a shop has no stock.
- Added: Escape closes the open window that opened last, one per press, unless
  the player is typing. Closing a shop, trade, dialogue or container this way
  works like its x. **Upgrading:** what a module binds to Escape, such as
  clearing the combat target, now runs only when no window is open. A game
  that closes windows on Escape itself can drop that code. `PanelHost` has
  `closeNewest()`.
- Added: `minTiles: { across, down }` in `flagstone.config.ts`, the fewest
  tiles a screen shows (default 12 each, the zoom of earlier versions). With
  32 px tiles, `across: 40` keeps zoom 1 at 1366x768. The zoom is never below
  1, so a small window can show fewer. `flagstone validate` warns (`TW1079`)
  when it is wider than `viewRadius` reaches. `fitZoom` takes the least tiles
  down as a fifth argument.
- Fixed: a new character could get the ID of a deleted one, and with it
  what modules keep by character, such as its building plot or its private
  map copy. IDs are never used again. **Upgrading:** the server migrates the
  database when it starts; older versions then refuse it, so take a backup
  first (`flagstone db backup`).
- Fixed: a persistent map copy that was made again gave modules'
  `instance:created` listeners an empty world, so one that places its things
  only when they are missing placed them twice, beside the saved ones. The
  saved entities are now there first.
- Fixed (`npc`): NPCs patrolling both ways over a narrow bridge jammed for
  good after about a minute. Two NPCs that each want the other's tile now
  trade places. They never pass through a player or an NPC that stands still
  on purpose. A patrol point somebody stands on counts as reached from the
  tile beside it.
- Fixed (`parties`): in a game without the stats module, every party member
  showed "Lv 1" and an empty health bar. The frames and the party window now
  show only names there.
- Fixed (`ui`): the white text on the login page's and character list's
  buttons was hard to read. The blue and red buttons are darker now, 4.9 and
  5.0 to 1. Links and errors keep their colours. **Upgrading:** a game that
  sets `--tw-ui-accent` or `--tw-ui-danger` looks as before. A game that only
  reads them in its own styles must add a default, such as
  `var(--tw-ui-accent, #6a8cff)`, because the kit no longer sets them.
- Fixed (`client`): in a page narrower than about 700 px the chat covered the
  hotbar, so its skills could not be clicked. The chat now sits above it
  there. Wide pages look as before.
- Fixed: phones laid the game's page out 980 px wide and shrank it, so text
  was about 5 px high. The page now uses the phone's real width.
  **Upgrading:** a phone held upright is about 390 px wide and shows 12 tiles
  across, and open windows can cover each other there. Check your game's own
  windows at that size.
- Docs: every public export now has a comment that says what it is for, so
  editors show it on hover. 241 older ones had none.
- Docs: the deployment guide's restore steps did not restore the backup after a
  crash: SQLite played the old database's `-wal` file back into it. The steps
  now delete the `-wal` and `-shm` files first and give the copy to the user
  the game runs as (with Docker it belonged to root, and every login failed).
  A mistyped backup name deletes nothing. **Upgrading:** nothing to change in a game, but if you kept
  a copy of the old steps, replace it.
- Fixed: a planned stop of the server (an update, a restart, the `shutdown`
  command) put every player out until they reloaded the page. The page now
  waits and reconnects, as after a crash, and players come back with the
  character they played. If the server comes back with other content or client
  code, the page loads again and players choose their character.
- Fixed: after a reconnect the walking keys could stay dead when one had been
  pressed while the connection was down.
- Fixed (`ui`): "Back to characters", pressed while the server was down, hung
  on "Loading...". The page now says that the game could not be loaded and has
  a "Try again" button. `startClient` rejects in that case and leaves nothing
  in the page.
- Fixed: open browser connections could hold up the server's stop. They are
  now closed after a second.
- Fixed (`stats`): logging in cut health, mana and other resources to the
  maximum without gear or bonuses of other modules. A character now comes back
  with what it left with, up to its maximum once every module's
  `onPlayerEnter` has run. **Upgrading:** a module that gives a bonus to a
  maximum should add it in `onPlayerEnter`; a game that put the lost health
  back itself can drop that.
- Fixed: Enter opened the chat instead of pressing the button that had the
  keyboard focus, and so did any key a module binds. Enter and Space now press
  the focused button or link, and no binding runs then. After a mouse click on
  a button both keys still belong to the game. **Upgrading:** a game that
  handled Enter on its own buttons to get around this can drop that code.
- Fixed (`stats`): the default `mana` never came back from 0, though it
  regenerated from any other value. It now does, 1 a second.
  **Upgrading:** in a game that uses the default `resources`, a caster who
  runs dry recovers, so check the balance of your fights again. To keep the
  old behaviour, set `resources` in the stats config yourself and leave
  `regenWhenEmpty` out of `mana`: `health: { base: 40, perLevel: 10, from:
  { stamina: 4 }, regenPerSecond: 1, public: true, color: '#e04848' }` and
  `mana: { base: 20, perLevel: 5, from: { intellect: 3 }, regenPerSecond: 1,
  color: '#4a7be0' }` are the defaults. A game with its own `resources` sees
  no change; the option itself is still `false` unless you set it.
- Fixed: finding the map copy an entity is in took longer with every open
  copy, so parties in private copies could slow the server down. With 60
  players in 15 parties and 30 copies, the slowest 1% of ticks went from
  13 ms to 4 ms. `world.instances.of(entity)` is the look-up behind
  `world.instanceOf`.
- Fixed (`client`): a window taller than the page could not be scrolled and
  covered the hotbar. A window now ends above the HUD elements under it, and
  its content scrolls below its title.
- Fixed (`client`): the "Playing as" line covered the bottom of the chat
  input, or of the hotbar on a phone. The chat and the hotbar now sit above
  it, also when it wraps. `new PanelHost(container, status)` takes the line.
- Fixed (`parties`, `guilds`): after Enter in a name box the walking keys
  typed into it, and Escape did not leave it. Both now give the keys back to
  the game, as in the chat.
- Fixed (`parties`, `guilds`): in a narrow page the Invite and Create buttons
  stuck out of their windows.
- Fixed (`building`): the build window showed the IDs of the items something
  costs. It now shows their names.
- Fixed (`client`): after the server stalled, `ctx.clock()` and an effect
  frame's `serverMs` stayed ahead by the length of the stall until the player
  connected again, so countdowns and effects were off. They are right again
  within about a second of the server's next messages. After a stall the
  clock can go back; otherwise it still only runs forward.
- Fixed (`renderer-pixi`): effect layers drew out of order in the browser
  when shapes and sprites mixed, for example a sprite that appeared late over
  a shape of a higher layer. They now draw by `order`, as in `map render`.
  **Upgrading:** if your layers looked right only because of the old
  behaviour, check their `order`.
- Fixed (`audio`): a positional sound at an entity the player's client does
  not have (out of view) played at full volume. It is now silent.
  **Upgrading:** to have such a sound heard, play it at a tile, within its
  `range`.
- Fixed (`chat`): with `global: false` or `whisper: false` the tab, the slash
  words and the line in `/help` stayed. They are gone, and a module's channel
  can use the words, such as `/g`.
- Fixed (`chat`): speech over a head stopped at 40 characters. It now wraps,
  up to 6 lines, ends in "..." if there is more, and stays longer.
- Fixed (`bots`): the 21st new bot at a server was refused with "too many
  failed logins". `connectBot` and `authenticate` now register first and log
  in when the name is taken.
- Docs: the bots example in the authoring guide used an option that does not
  exist (`user` instead of `name`).

## 1.4.0 - 2026-12-25

- Fixed (`dialogue`): a double click on an answer, or a click that arrives
  late, no longer answers the next question too. `dialogue:open` has a
  `turn`, a number that goes up each time a node is shown, and
  `dialogue:choose` takes it: an answer to a node that is no longer shown is
  refused with `not_shown`. The dialogue window sends it. A panel of your own
  should too; without `turn` the intent works as before.
- Fixed: walkers in a crowd could wait for each other for good, without a
  `core:moveBlocked`. A walker that stepped aside now walks on after 10
  steps at most, and one that waits behind others looks for another way
  after 10 seconds, or stops with `core:moveBlocked`. Games that sent
  waiting walkers off again themselves can drop that.
- Docs: the module guide has a chapter on changing the world from a module:
  tiles, transfers, moving a module's own entities, blocking a tile, what is
  saved and when, timers over a restart, weather, private copies and
  refusing what players do. The building README says what happens to a built
  tile that the game changes.
- Added (`building`, `inventory`): containers. A buildable object with
  `container: { slots }` holds items: click it to open it beside the bag and
  drag stacks either way, several players at once. Whoever may build on its
  plot may open it, off plots only its builder; `setContainerRule` replaces
  that rule. It cannot be taken down while it holds something. Contents are
  saved in one transaction with the bags. `inventory.containers` has server
  calls to read, put, take and empty, and makes a module's own entities
  containers; the events are `inventory:itemStored` and
  `inventory:itemTaken`. An entity that a game destroys itself takes its
  items with it: call `containers.empty` first to keep them.
- Added (`building`): server calls to manage plots, for rent, eviction,
  inheritance and sale. `plot` and `plots` read claims, `freePlot` frees
  one, `givePlot` hands one to a character or guild, and `allowOnPlot`
  allows or disallows a character. They work by instance and plot ID, also
  while the players are offline. `mayBuild(entity, at)` answers who may
  build at a tile, `addRule` lets a game refuse a build, and the event
  `building:plotChanged` tells of every change.
- Added: `ctx.character(idOrName)` finds a character's ID, name and entity,
  also while it is not in the world.
- Fixed (`building`): a built tile removed just before a server crash came
  back without its record, and nobody could remove it or build there. The
  records of built tiles and plots are now written with the save that
  writes the tile and the bag. Tiles that an earlier version already left
  this way stay; an admin clears them in the live editor.
- Added: `ctx.savedStore`, a module's key-value store with writes that
  commit with the next save, in one transaction with characters and maps.
  A module that takes an item and notes it keeps both or neither after a
  crash. It has the same calls and keys as `ctx.store`, which still writes
  at once. A custom `Storage` that sets `savesStore` receives these writes
  as `store` in `SaveBatch` (a subclass of `SqliteStorage` that builds its
  own batch must pass `store` on); one that does not gets them at once.
- Changed: `saveNow` called during a module's `setup` saves at the end of
  the first tick, once the maps are tracked.
- Added: a module can refuse one intent by its data.
  `ctx.guard(PlaceIntent, (instance, entity, data) => code)` gets the
  validated, typed data of that intent just before its handler runs, for
  example to keep players from building on a road or dropping a soulbound
  item. `ctx.guard(check)` works as before and runs first. In `sim`,
  `IntentRegistry.guardIntent` does the same.
- Changed: when a game's guard throws, the engine refuses that intent with
  `guard_failed` (`invalid_data` if its data is not valid) and logs the
  error, at most once a minute per intent. `IntentRegistry.onGuardFailed`
  reports each one.
- Added (`inventory`): `slots(entity)` reads the slots of a bag in order,
  and `replace(entity, slot, item, count?)` swaps what is in a slot for
  another item that stays there, for upgrades and cleansing.
- Added: the documentation is online at
  <https://djcrafter999.github.io/flagstone-engine/>, rebuilt with every
  release.
- Added (`skills`): a skill can refuse before it costs anything. Its
  `requires` script is asked just before the cost, and again when a cast
  ends, and returns nothing or a refusal code; `refusals` holds the line
  the player sees for each code. It holds for players, NPCs and
  `skills.use` from a module. No cost is paid and no cooldown starts.
- Added (`npc`): `respawn: false` on an `npc_spawner` keeps its NPCs dead
  (until a restart or a new copy of the map), and `corpseMs` in an NPC's
  content sets how long its corpse stays.
- Added (`npc`): `spawn` takes `{ level }` as its last argument, so an NPC
  appears at that level with the health and attributes of it.
- Added (`combat`): `respawn.resources` sets what respawn does to one
  resource: a share of its own instead of `restore`, or `'keep'` to leave
  it as it is, so hunger survives a death.
- Added: a command with `role: 'player'` takes short `aliases`, so
  `aliases: ['plan']` on `loop:plan` lets players type `/plan`. `/help`
  lists them. An alias that another command already uses stops the start.
- Added (`audio`): `play` at a point takes an `instance`, which keeps the
  sound in that copy of the map. Without it the sound still reaches the
  players on the map in every copy.
- Changed: the `Dockerfile` and systemd unit that `flagstone new` writes set
  `MALLOC_MMAP_THRESHOLD_=1048576`, so the server returns password-hashing
  buffers to the system after logins: about 70 MB less memory for a new game
  with 20 players. An existing game adds the line itself
  (`docs/deploy.md`, "Memory after logins").
- The browser test for frame times at night in the rain no longer runs out
  of time on machines that draw only a few frames a second.

## 1.3.0 - 2026-12-24

- Fixed: a long walk around walls or over uneven ground stopped for good
  (`core:moveBlocked`) at the first entity standing in its way, even with
  free tiles beside it. 1.2.2 brought this in when it bounded the re-plan's
  search. A walker that finds no new way to its goal within that bound now
  looks for the nearest way back onto its own path, and walks on from there.
- Fixed (`bots`): `moveTo` answered `stopped` while the bot's walk was only
  waiting for a slower walker in front of it (since 1.2.2). Scenario tests
  could fail on it.
- Changed: a save writes only the tiles and entities that changed since the
  last one, not everything the map has saved. One changed tile on a map
  with 10,000 of them took 24 ms of a 50 ms tick and now takes under
  0.1 ms. Saved worlds load as before, in both directions: nothing about
  the database format changed.
- Added: `MapInstance.watchTiles` and `EntityStore.watchChanges` report
  every change to an instance's tile overrides and components. A custom
  `Storage` that sets `savesChanges` receives `tileChanges` and
  `entityChanges` in `InstanceSave`; one that does not gets whole states,
  as before.
- Fixed: a private instance that was entered again before its last save was
  written lost the changes of that save.
- Fixed: saved entities on a map lost the data of a module that was turned
  off. It is kept, as it is for characters.
- Changed: the `CLAUDE.md` that `flagstone new` writes says to search the
  open and closed engine issues before reporting one, not only the open
  ones.
- Changed: the sample project instructions in "Start a game with Claude
  Code" have Claude merge its own pull requests once their checks pass,
  instead of leaving the merge to you.

## 1.2.2 - 2026-12-21

- Fixed: a walker whose next tile was taken re-planned with a search over
  the whole map (10,000 tiles). With the only way on taken, such as a
  walker standing in a one-tile door, every attempt cost that much and
  ticks slowed badly. The re-plan now searches for a detour near the
  walk only.
- Fixed: two walkers meeting head-on in a one-tile door stopped for good.
  Now one steps aside (the one with room beside it), lets the other pass
  and walks on. A walker whose next tile is being left by another walker
  waits for it instead of stopping, so walkers follow each other through
  corridors.
- Fixed: a player sent to a taken tile (a transfer, a teleport, stairs)
  could be put on a portal or trigger beside it, without it firing. The
  nearest tile without a portal or trigger is used now, unless there is
  no other free tile.
- Fixed (`npc`): an `onSpawn` script that used another module's API
  (`ctx.use('npc')`) stopped the server starting when a spawner placed
  its NPC at boot. Scripts that modules run during start-up now run once
  every module is set up.
- Fixed (`audio`): `play` at a point without `to` reached nobody on a
  map with an instance policy (such as `perParty`), because it looked only
  in the map's shared copy. It reaches the players on that map, in every
  copy.
- Fixed (`quests`): a `reach` objective refused a `floor` below 0.
- Fixed (`trade`): after accepting a trade by asking back with T, the
  Trade requests panel kept the other player's request.
- Fixed (`stats`): the client's `own()` and the character frame showed a
  private resource's maximum as its current value.
- Fixed (`client`): a window in the centre was drawn under corner panels
  created after it.

## 1.2.1 - 2026-12-18

- Fixed: an NPC that re-planned around another walker could still walk
  through a portal and leave its map (the 1.1.3 fix covered only the
  NPC's own walks). When the next tile of a path is taken, the re-plan
  now enters no portal that the path did not already enter, so a player
  walking to a portal still reaches it.
- Fixed (`npc`): `spawn` (and spawners) could place an NPC on a portal
  tile when the tiles around the spawn point were taken. Spawns, and flee
  and chase targets, now skip portal tiles.

## 1.2.0 - 2026-12-16

- Added: `flagstone capture <script> [dir]` plays a game from a script
  and records it. The script drives one player in the real browser
  client (mouse and keys) and bots as other players, runs admin
  commands, and saves PNG stills and animated GIFs (`--webm` also saves
  a video). A failed check exits 1, so a capture doubles as a test of
  real play. Scripts export `const name = capture(async (c) => ...)`, with
  `capture` from `@flagstone-engine/cli`. The README shows a clip of the starter made
  this way.
- Added (`building`, `guilds`): guild-owned building plots. A member
  whose rank has the new `plots` permission claims a plot for the guild
  (`building:claim {for: 'guild'}`, or "Claim for guild" in the build
  window). Every current member builds there, membership counts at
  once, and the guild's plots are free again when it ends. New config
  `maxGuildPlots` (default 1); `BuildingApi` gains `claim` and
  `abandon`, and `plotOwner` returns `guild:<id>` for a guild plot. The
  default leader and officer ranks get `plots`; games with their own
  `ranks` add it where they want it.

## 1.1.3 - 2026-12-16

- Fixed (`npc`): an NPC's `onThink` script did not run while the NPC was
  chasing, returning home or fleeing, so it could not act in a fight. It
  now runs after every think, with the state the NPC chose.
- Fixed (`npc`): a wandering, chasing or fleeing NPC could walk onto a
  portal and leave its map. NPCs now never step on a portal tile and walk
  around them.
- Fixed: `flagstone map render --effects` failed with TWC041 when the
  game's content named a script (such as an NPC's `onThink`), or when a
  chat line reached the player during the render. It now runs the game
  with its scripts, and the chat client makes its window's elements only
  once the window is shown.
- Fixed (`combat`): with a target selected, the browser client walked the
  player back to it every 400 ms, so walking away only worked after
  Escape. A ground click or a movement key now stops following the
  target; the target stays selected.

## 1.1.2 - 2026-12-16

- Fixed: `flagstone build` (and, more rarely, other commands) could
  finish its work and then never exit on Node 24, a bug in Node's exit
  (nodejs/node#64274). The CLI now turns off the V8 compilers whose
  background jobs cause it.
- The browser tests wait for the game instead of fixed times, and on CI
  retry a failed test once and report it as flaky.

## 1.1.1 - 2026-12-15

- Flagstone now runs on Node.js 24.11 or newer (was 26.14). The
  browser-only packages (`client`, `renderer-pixi`, `ui`, `editor`) no
  longer declare a Node version. New games keep Node 26 in `.nvmrc` and
  their `Dockerfile`.
- The README shows three screenshots of the starter game, also on the
  docs site and the CLI's npm page; `pnpm docs:screenshots` takes them
  again.
- A performance page (`docs/performance.md`, also on the docs site): how
  the load and soak tests work, measured tick times, memory and bandwidth
  for 100 players and 1,000 NPCs on two cores, the client frame time, and
  how to rerun them.
- Fixed: a server crash could duplicate or lose an item that had moved
  between a player and the ground since the last save, when a trade or a
  logout was saved in between. Every save now writes all unsaved changes
  together. `docs/deploy.md` says what a crash loses (at most one save
  interval, never half of a trade); a new crash test checks it.

## 1.1.0 - 2026-12-12

- A contributing guide (`CONTRIBUTING.md`), also on the docs site.
- `flagstone new` sets the game up as its own repository and Claude Code
  project: a CI workflow (`.github/workflows/ci.yml`), `.nvmrc`,
  `.claude/settings.json` (installs packages when a session starts
  without them), `docs/design.md`, `CREDITS.md`, and `art-source/` for art
  packs, which the new `.gitignore` leaves out. The game's `CLAUDE.md`
  says how to report engine issues and upgrade the engine.
- A guide, "Start a game with Claude Code" (`docs/game-projects.md`), also
  on the docs site.

## 1.0.1 - 2026-12-11

No changes to the engine or modules.

- Packages are now released through npm trusted publishing and carry
  provenance statements.
- Clearer description for `@flagstone-engine/editor`.

## 1.0.0 - 2026-12-11

The first public release. Flagstone is an open-source TypeScript engine
for top-down, tile-based, multiplayer browser RPGs: an authoritative Node
server, a PixiJS browser client, SQLite storage and optional RPG modules,
made to be driven by an AI agent from the command line.

### Engine

- Deterministic simulation (`@flagstone-engine/sim`): entities and components,
  grid movement with move costs, pathfinding, line of sight, floors,
  map instances and transfers, scripts, a seeded RNG.
- Authoritative server (`@flagstone-engine/server`): accounts with scrypt
  passwords, sessions, characters, interest management by chunks,
  persistence of characters and opt-in world state, admin commands and an
  audit log, reconnect with linger.
- Browser client (`@flagstone-engine/client`, `@flagstone-engine/renderer-pixi`,
  `@flagstone-engine/ui`): interpolation, optimistic movement for the local
  player, roofs and floors, HTML panels, a client-module API with effect
  layers.
- Network protocol 4 with a compact binary codec (JSON for debugging),
  rate limits for intents and for every message, per-IP connection
  limits.

### Authoring

- Game project format: `flagstone.config.ts`, content JSON, maps in
  chunks, ASCII maps, Tiled import, map scripts; JSON Schemas for all of
  them.
- The `flagstone` CLI: `new`, `dev` (hot reload, live editor), `validate`
  with coded problems and fixes, `map` tools, `content`, `art`, `docs`,
  `schema`, `screenshot`, `test` (scenario tests with bots on simulated
  time), `inspect`, `admin`, `db`, and `build` / `start` for production.
  Every command takes `--json`.
- The editor: offline map and content editing, then live editing of the
  running world with presence, and an admin panel.

### Modules

stats, flags, inventory, combat, npc, chat, quests, shops, dialogue,
skills, trade, parties, guilds, pvp, instances, building, lighting,
particles, weather and audio, plus `kit-rpg` to enable the RPG set at
once. Each works alone or with the others.

### Operations

- `flagstone build` and `flagstone start`: a production server without
  file watching, with JSON logs and a clean save on SIGTERM.
- New games include a `Dockerfile` and `deploy/` files for Docker Compose
  with Caddy (automatic TLS) or systemd, with daily backups
  (`docs/deploy.md`).
- Security review (`docs/10-security.md`), fuzzing of the decoders and the
  live server, load and soak tests: 100 players and 1,000 NPCs keep the
  tick p99 near half the 50 ms budget on two cores.
