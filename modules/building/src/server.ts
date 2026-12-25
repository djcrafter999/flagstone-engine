import type { GuildsApi } from '@flagstone-engine/guilds/shared';
import type { InventoryApi } from '@flagstone-engine/inventory/shared';
import { type EntityId, firstGids } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import {
  Blocker,
  defineSystem,
  type MapInstance,
  Name,
  OK,
  PlayerControlled,
  Position,
  reject,
  Sprite,
} from '@flagstone-engine/sim';
import {
  AbandonIntent,
  AllowIntent,
  type Buildable,
  type BuildingApi,
  BuildPlaced,
  BuildRemoved,
  type BuildRule,
  Built,
  buildingModule,
  ClaimIntent,
  type ContainerRule,
  PlaceIntent,
  PlotChanged,
  type PlotClaim,
  PlotHere,
  RemoveIntent,
} from './shared.ts';

type Result = { ok: true } | { ok: false; code: string };
type At = { x: number; y: number; floor: number };
const fail = (code: string): Result => ({ ok: false, code });
const GUILD = 'guild:';
const guildIdOf = (owner: string): string | undefined =>
  owner.startsWith(GUILD) ? owner.slice(GUILD.length) : undefined;

/**
 * A plot's claim, kept in the module store per instance: `plot:<map#instance>:<plot id>`.
 * `owner` is a character (`char:<n>`) or a guild (`guild:<id>`, whose members are looked up when asked).
 */
interface Claim {
  owner: string;
  /** The character's name, or the guild's name when it was claimed. */
  ownerName: string;
  /** Allowed characters: ID -> name. */
  allowed: Record<string, string>;
}
/** A built tile, in the module store: `tile:<map#instance>:<floor>:<x>,<y>`. */
interface BuiltTile {
  owner: string;
  buildable: string;
  layer: string;
  tile: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const asClaim = (v: unknown): Claim | undefined =>
  isRecord(v) && typeof v.owner === 'string' && typeof v.ownerName === 'string' && isRecord(v.allowed)
    ? { owner: v.owner, ownerName: v.ownerName, allowed: v.allowed as Record<string, string> }
    : undefined;
const asBuiltTile = (v: unknown): BuiltTile | undefined =>
  isRecord(v) &&
  typeof v.owner === 'string' &&
  typeof v.buildable === 'string' &&
  typeof v.layer === 'string' &&
  typeof v.tile === 'number'
    ? { owner: v.owner, buildable: v.buildable, layer: v.layer, tile: v.tile }
    : undefined;

/** The building module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const building = defineServer(buildingModule, (ctx): BuildingApi => {
  const { config, world } = ctx;
  // Saved with the map's tiles and the players' bags, so a crash never splits a build from its record.
  const store = ctx.savedStore;
  const inventory: InventoryApi = ctx.use('inventory');
  const guilds: GuildsApi | undefined = ctx.has('guilds') ? ctx.use('guilds') : undefined;
  const buildables = ctx.content('buildables');
  const plots = ctx.placed('building_plot');

  const characterOf = (instance: MapInstance, entity: EntityId): string | undefined =>
    instance.entities.get(entity, PlayerControlled)?.characterId;
  const nameOf = (entity: EntityId): string => ctx.players().find((p) => p.entity === entity)?.name ?? '?';

  /** The plot (placed on this instance's map) covering a tile. */
  const plotAt = (instance: MapInstance, at: At) =>
    plots.find(
      (p) =>
        p.mapId === instance.mapId &&
        p.entity.floor === at.floor &&
        at.x >= p.entity.x &&
        at.y >= p.entity.y &&
        at.x < p.entity.x + p.props.width &&
        at.y < p.entity.y + p.props.height,
    );
  /** A plot in an instance (which may not be running): `<map>#<instance>` and the plot entity's ID. */
  interface PlotRef {
    instance: string;
    plot: string;
  }
  const claimKey = (p: PlotRef): string => `plot:${p.instance}:${p.plot}`;
  /** Every plot with a record. Instance keys may hold a `:`, plot IDs may not. */
  const claimedPlots = (): PlotRef[] =>
    store.keys('plot:').map((k) => {
      const end = k.lastIndexOf(':');
      return { instance: k.slice('plot:'.length, end), plot: k.slice(end + 1) };
    });
  /** Writes a plot's claim (undefined: frees it) and tells who listens. */
  const change = (
    p: PlotRef,
    what: 'claimed' | 'freed' | 'given' | 'allowed' | 'disallowed',
    previous: string | null,
    next: Claim | undefined,
    character: string | null = null,
  ): void => {
    if (next === undefined) store.delete(claimKey(p));
    else store.set(claimKey(p), next);
    // The plot's instance may not be running (a private copy whose owner is away): listeners hear it anyway.
    const all = world.instances.list();
    const instance = all.find((i) => i.key === p.instance) ?? all[0];
    instance?.events.emit(PlotChanged, { ...p, what, owner: next?.owner ?? null, previous, character });
  };
  /** A plot's claim. A guild's claim ends with the guild (disbanded, or its last member left). */
  const claimAt = (p: PlotRef): Claim | undefined => {
    const claim = asClaim(store.get(claimKey(p)));
    const guild = claim === undefined ? undefined : guildIdOf(claim.owner);
    if (guild !== undefined && guilds !== undefined && guilds.guild(guild) === undefined) {
      change(p, 'freed', claim?.owner ?? null, undefined);
      return undefined;
    }
    return claim;
  };
  const claimOf = (instance: MapInstance, plotId: string): Claim | undefined =>
    claimAt({ instance: instance.key, plot: plotId });
  /** What a player may do on a claimed plot: build there, and manage it (abandon, allow, remove anything). */
  const accessTo = (claim: Claim, entity: EntityId, character: string): { build: boolean; manage: boolean } => {
    const guild = guildIdOf(claim.owner);
    const member = guild !== undefined && guilds !== undefined && guilds.guildOf(entity)?.guild === guild;
    const manage = guild === undefined ? claim.owner === character : member && (guilds?.can(entity, 'plots') ?? false);
    const build = manage || member || claim.owner === character || claim.allowed[character] !== undefined;
    return { build, manage };
  };
  /** The name a claim shows: a guild's current name, or the owner's. */
  const ownerNameOf = (claim: Claim): string => {
    const guild = guildIdOf(claim.owner);
    return (guild === undefined ? undefined : guilds?.guild(guild)?.name) ?? claim.ownerName;
  };
  const tileKey = (instance: MapInstance, at: At): string => `tile:${instance.key}:${at.floor}:${at.x},${at.y}`;
  /** A built tile record, if the tile there is still the one built (an instance reset or release clears tiles). */
  const builtTileAt = (instance: MapInstance, at: At): BuiltTile | undefined => {
    const t = asBuiltTile(store.get(tileKey(instance, at)));
    if (t === undefined) return undefined;
    if (instance.tileAt(at.x, at.y, at.floor, t.layer) !== t.tile) {
      store.delete(tileKey(instance, at));
      return undefined;
    }
    return t;
  };
  const builtObjectAt = (instance: MapInstance, at: At): EntityId | undefined =>
    instance.index.at(at.x, at.y, at.floor).find((id) => instance.entities.has(id, Built));

  /** May this player build (or remove) on this tile, as far as plots go? */
  const plotAllows = (instance: MapInstance, entity: EntityId, character: string, at: At): Result => {
    const plot = plotAt(instance, at);
    if (plot === undefined) return config.requirePlot ? fail('needs_plot') : { ok: true };
    const claim = claimOf(instance, plot.entity.id);
    if (claim === undefined) return config.requirePlot ? fail('needs_plot') : fail('not_your_plot');
    return accessTo(claim, entity, character).build ? { ok: true } : fail('not_your_plot');
  };

  const rules: BuildRule[] = [];
  /** May this player build on this tile, as far as plots and the game's rules go? */
  const allows = (
    instance: MapInstance,
    entity: EntityId,
    character: string,
    at: At,
    buildable: string | undefined,
  ): Result => {
    const plot = plotAllows(instance, entity, character, at);
    if (!plot.ok) return plot;
    for (const rule of rules) {
      const code = rule(instance, entity, { buildable, x: at.x, y: at.y, floor: at.floor });
      if (code !== undefined) return fail(code);
    }
    return { ok: true };
  };

  const near = (instance: MapInstance, entity: EntityId, at: At): boolean => {
    const pos = instance.entities.get(entity, Position);
    return (
      pos !== undefined &&
      pos.floor === at.floor &&
      Math.max(Math.abs(pos.x - at.x), Math.abs(pos.y - at.y)) <= config.range
    );
  };

  /** The global tile ID of a buildable tile on this instance's map, or undefined if the map lacks the tileset. */
  const gidOf = (instance: MapInstance, b: NonNullable<Buildable['tile']>): number | undefined => {
    const tilesets = instance.map.meta.tilesets;
    const i = tilesets.indexOf(b.tileset as never);
    const first = i < 0 ? undefined : firstGids(world.project, tilesets)[i];
    const count = world.project.tilesets.get(b.tileset as never)?.count;
    return first === undefined || count === undefined || b.index >= count ? undefined : first + b.index;
  };

  const place = (entity: EntityId, id: string, at: At): Result => {
    const instance = world.instanceOf(entity);
    const b = buildables.get(id);
    if (instance === undefined) return fail('not_here');
    if (b === undefined) return fail('unknown_buildable');
    const character = characterOf(instance, entity);
    if (character === undefined) return fail('not_here');
    const { persistence } = instance.map.meta;
    if (!persistence.tiles || (b.object !== undefined && !persistence.entities)) return fail('not_here');
    if (!instance.grid.inBounds(at.x, at.y) || !instance.grid.hasFloor(at.floor)) return fail('blocked');
    if (!near(instance, entity, at)) return fail('too_far');
    const allowed = allows(instance, entity, character, at, id);
    if (!allowed.ok) return allowed;
    // Only on open ground: no wall, no one standing there, no portal or other map feature, nothing built.
    if (
      !instance.isFree(at.x, at.y, at.floor) ||
      instance.index.at(at.x, at.y, at.floor).length > 0 ||
      instance.featuresAt(at.x, at.y, at.floor).length > 0 ||
      builtTileAt(instance, at) !== undefined
    )
      return fail('blocked');
    let gid: number | undefined;
    if (b.tile !== undefined) {
      gid = gidOf(instance, b.tile);
      if (gid === undefined || !instance.map.meta.layers.some((l) => l.id === b.tile?.layer))
        return fail('wrong_tileset');
    }
    if (b.cost.some((c) => inventory.count(entity, c.item) < c.count)) return fail('missing_items');
    for (const c of b.cost) inventory.take(entity, c.item, c.count);

    let built: EntityId;
    if (b.tile !== undefined && gid !== undefined) {
      store.set(tileKey(instance, at), { owner: character, buildable: id, layer: b.tile.layer, tile: gid });
      instance.setTile(at.x, at.y, at.floor, b.tile.layer, gid);
      built = entity;
    } else {
      const o = b.object;
      if (o === undefined) return fail('unknown_buildable');
      built = instance.entities.create();
      instance.entities.set(built, Position, { ...at, facing: 'south' });
      instance.entities.set(built, Sprite, { spriteId: o.sprite, animation: o.animation });
      instance.entities.set(built, Name, { name: b.name });
      if (o.blocks || o.blocksSight)
        instance.entities.set(built, Blocker, { movement: o.blocks, sight: o.blocksSight });
      instance.entities.set(built, Built, { owner: character, buildable: id });
    }
    instance.events.emit(BuildPlaced, { entity: built, buildable: id, ...at });
    return { ok: true };
  };

  const refund = (entity: EntityId, id: string): void => {
    for (const c of buildables.get(id)?.cost ?? []) {
      const n = Math.floor(c.count * config.refund);
      if (n > 0) {
        const left = inventory.give(entity, c.item, n);
        if (left > 0) {
          const instance = world.instanceOf(entity);
          const pos = instance?.entities.get(entity, Position);
          if (instance !== undefined && pos !== undefined) inventory.spawnGround(instance, pos, c.item, left);
        }
      }
    }
  };

  /** The owner of a build, or whoever manages the plot it stands on, may remove it. */
  const mayRemove = (instance: MapInstance, entity: EntityId, character: string, owner: string, at: At): boolean => {
    if (owner === character) return true;
    const plot = plotAt(instance, at);
    const claim = plot === undefined ? undefined : claimOf(instance, plot.entity.id);
    return claim !== undefined && accessTo(claim, entity, character).manage;
  };

  const remove = (entity: EntityId, at: At): Result => {
    const instance = world.instanceOf(entity);
    const character = instance === undefined ? undefined : characterOf(instance, entity);
    if (instance === undefined || character === undefined) return fail('not_here');
    if (!near(instance, entity, at)) return fail('too_far');
    const object = builtObjectAt(instance, at);
    const objectBuilt = object === undefined ? undefined : instance.entities.get(object, Built);
    if (
      object !== undefined &&
      objectBuilt !== undefined &&
      mayRemove(instance, entity, character, objectBuilt.owner, at)
    ) {
      if (inventory.containers.slots(object)?.some((s) => s !== null)) return fail('not_empty');
      instance.entities.destroy(object);
      refund(entity, objectBuilt.buildable);
      instance.events.emit(BuildRemoved, { entity: object, buildable: objectBuilt.buildable, ...at });
      return { ok: true };
    }
    const t = builtTileAt(instance, at);
    if (t !== undefined && mayRemove(instance, entity, character, t.owner, at)) {
      store.delete(tileKey(instance, at));
      instance.clearTile(at.x, at.y, at.floor, t.layer);
      refund(entity, t.buildable);
      instance.events.emit(BuildRemoved, { entity, buildable: t.buildable, ...at });
      return { ok: true };
    }
    return fail('nothing_yours');
  };

  // Built objects with `container` hold items; inventory keeps them on the object.
  let containerRule: ContainerRule = (_instance, _player, _container, usual) => usual;
  inventory.containers.addKind({
    slots: (instance, id) => {
      const built = instance.entities.get(id, Built);
      // Without the option (any more): 0, so what is left inside can be taken out.
      return built === undefined ? undefined : (buildables.get(built.buildable)?.container?.slots ?? 0);
    },
    refuse: (instance, player, id) => {
      const built = instance.entities.get(id, Built);
      const pos = instance.entities.get(id, Position);
      const character = characterOf(instance, player);
      if (built === undefined || pos === undefined || character === undefined) return 'not_here';
      // Saving was turned off for this map: items would move in the bags but not in what is saved here.
      if (!instance.map.meta.persistence.entities) return 'not_here';
      const { x, y, floor } = pos;
      const plot = plotAt(instance, pos);
      const claim = plot === undefined ? undefined : claimOf(instance, plot.entity.id);
      const may =
        plot === undefined
          ? built.owner === character
          : claim !== undefined && accessTo(claim, player, character).build;
      const usual = may ? undefined : plot === undefined ? 'not_yours' : 'not_your_plot';
      const about = { entity: id, buildable: built.buildable, builder: built.owner, x, y, floor };
      return containerRule(instance, player, about, usual);
    },
  });

  const here = (entity: EntityId) => {
    const instance = world.instanceOf(entity);
    const pos = instance?.entities.get(entity, Position);
    const plot = instance === undefined || pos === undefined ? undefined : plotAt(instance, pos);
    return instance === undefined || plot === undefined ? undefined : { instance, plot };
  };
  /** Plots owned by a character (`char:<n>`) or a guild (`guild:<id>`). */
  const owned = (owner: string): number => claimedPlots().filter((p) => claimAt(p)?.owner === owner).length;

  const result = (r: Result) => (r.ok ? OK : reject(r.code));
  ctx.intent(PlaceIntent, (_i, entity, { buildable, ...at }) => result(place(entity, buildable, at)));
  ctx.intent(RemoveIntent, (_i, entity, at) => result(remove(entity, at)));
  const claim = (entity: EntityId, options: { for?: 'self' | 'guild' } = {}): Result => {
    const h = here(entity);
    const character = h === undefined ? undefined : characterOf(h.instance, entity);
    if (h === undefined || character === undefined) return fail('no_plot');
    if (claimOf(h.instance, h.plot.entity.id) !== undefined) return fail('claimed');
    let next: Claim;
    if (options.for === 'guild') {
      const g = guilds?.guildOf(entity);
      if (guilds === undefined || g === undefined) return fail('no_guild');
      if (!guilds.can(entity, 'plots')) return fail('not_allowed');
      if (owned(`${GUILD}${g.guild}`) >= config.maxGuildPlots) return fail('too_many_guild_plots');
      next = { owner: `${GUILD}${g.guild}`, ownerName: g.name, allowed: {} };
    } else {
      if (owned(character) >= config.maxPlots) return fail('too_many_plots');
      next = { owner: character, ownerName: nameOf(entity), allowed: {} };
    }
    change({ instance: h.instance.key, plot: h.plot.entity.id }, 'claimed', null, next);
    return { ok: true };
  };
  /** The plot the player stands in, if they manage it. */
  const managed = (entity: EntityId): { ok: false; code: string } | { ok: true; plot: PlotRef; claim: Claim } => {
    const h = here(entity);
    const character = h === undefined ? undefined : characterOf(h.instance, entity);
    if (h === undefined || character === undefined) return { ok: false, code: 'no_plot' };
    const c = claimOf(h.instance, h.plot.entity.id);
    if (c === undefined || !accessTo(c, entity, character).manage) return { ok: false, code: 'not_your_plot' };
    return { ok: true, plot: { instance: h.instance.key, plot: h.plot.entity.id }, claim: c };
  };
  /** Allows a character on a claimed plot by its name, or (null) no longer. */
  const setAllowed = (p: PlotRef, claim: Claim, character: string, name: string | null): void => {
    if ((claim.allowed[character] ?? null) === name) return;
    const { [character]: _, ...others } = claim.allowed;
    const allowed = name === null ? others : { ...others, [character]: name };
    change(p, name === null ? 'disallowed' : 'allowed', claim.owner, { ...claim, allowed }, character);
  };
  const abandon = (entity: EntityId): Result => {
    const m = managed(entity);
    if (!m.ok) return m;
    change(m.plot, 'freed', m.claim.owner, undefined);
    return { ok: true };
  };
  ctx.intent(ClaimIntent, (_i, entity, options) => result(claim(entity, options)));
  ctx.intent(AbandonIntent, (_i, entity) => result(abandon(entity)));
  ctx.intent(AllowIntent, (_i, entity, { name, allow }) => {
    const m = managed(entity);
    if (!m.ok) return reject(m.code);
    if (allow) {
      const p = ctx.findPlayer(name);
      const other = p === undefined ? undefined : world.instanceOf(p.entity)?.entities.get(p.entity, PlayerControlled);
      if (p === undefined || other === undefined) return reject('not_a_player');
      setAllowed(m.plot, m.claim, other.characterId, p.name);
    } else {
      const id = Object.keys(m.claim.allowed).find((c) => m.claim.allowed[c]?.toLowerCase() === name.toLowerCase());
      if (id !== undefined) setAllowed(m.plot, m.claim, id, null);
    }
    return OK;
  });

  // Server calls by instance and plot ID. They are trusted: no player, distance or limit is checked.
  const plotView = (p: PlotRef): PlotClaim | null => {
    const c = claimAt(p);
    return c === undefined ? null : { ...p, owner: c.owner, ownerName: ownerNameOf(c), allowed: { ...c.allowed } };
  };
  const freePlot = (p: PlotRef): Result => {
    const c = claimAt(p);
    if (c === undefined) return fail('not_claimed');
    change(p, 'freed', c.owner, undefined);
    return { ok: true };
  };
  const givePlot = (p: PlotRef, owner: string): Result => {
    if (!plots.some((e) => e.entity.id === p.plot && p.instance.startsWith(`${e.mapId}#`))) return fail('no_plot');
    const guild = guildIdOf(owner);
    const character = guild === undefined ? ctx.character(owner) : undefined;
    const ownerName = guild === undefined ? character?.name : guilds?.guild(guild)?.name;
    // By ID only: a name would be stored as an owner that is nobody.
    if (ownerName === undefined || (guild === undefined && character?.id !== owner)) return fail('unknown_owner');
    const previous = claimAt(p)?.owner ?? null;
    if (previous !== owner) change(p, 'given', previous, { owner, ownerName, allowed: {} });
    return { ok: true };
  };
  const allowOnPlot = (p: PlotRef, character: string, allow: boolean): Result => {
    const c = claimAt(p);
    if (c === undefined) return fail('not_claimed');
    // A deleted character can still be taken off the list.
    const known = allow ? ctx.character(character) : undefined;
    if (
      allow ? known?.id !== character : c.allowed[character] === undefined && ctx.character(character)?.id !== character
    )
      return fail('unknown_character');
    setAllowed(p, c, character, known?.name ?? null);
    return { ok: true };
  };

  // The build window shows the plot a player stands in.
  ctx.system(
    defineSystem({
      id: 'building:plotHere',
      every: world.ticksFor(250),
      run: (instance) => {
        for (const p of ctx.players()) {
          if (!instance.entities.exists(p.entity)) continue;
          const pos = instance.entities.get(p.entity, Position);
          const character = characterOf(instance, p.entity);
          const plot = pos === undefined ? undefined : plotAt(instance, pos);
          const claim = plot === undefined ? undefined : claimOf(instance, plot.entity.id);
          const access =
            claim === undefined || character === undefined ? undefined : accessTo(claim, p.entity, character);
          const next =
            plot === undefined || character === undefined
              ? null
              : {
                  id: plot.entity.id,
                  name: plot.props.name ?? plot.entity.id,
                  owner: claim === undefined ? null : ownerNameOf(claim),
                  guild: claim !== undefined && guildIdOf(claim.owner) !== undefined,
                  mine: access?.manage ?? false,
                  canBuild: access?.build ?? false,
                  canClaimForGuild:
                    claim === undefined &&
                    guilds !== undefined &&
                    guilds.guildOf(p.entity) !== undefined &&
                    guilds.can(p.entity, 'plots'),
                  allowed: Object.values(claim?.allowed ?? {}).sort(),
                };
          if (JSON.stringify(instance.entities.get(p.entity, PlotHere) ?? null) !== JSON.stringify(next))
            instance.entities.set(p.entity, PlotHere, next);
        }
      },
    }),
  );

  ctx.command({
    name: 'building:plots',
    role: 'moderator',
    usage: '',
    description: 'Lists claimed plots with their owners.',
    run: () => {
      const lines = claimedPlots()
        .flatMap((p) => {
          const c = plotView(p);
          return c === null
            ? []
            : [
                `${c.instance}:${c.plot} ${guildIdOf(c.owner) === undefined ? '' : 'guild '}${c.ownerName}${Object.keys(c.allowed).length > 0 ? ` (allowed: ${Object.values(c.allowed).join(', ')})` : ''}`,
              ];
        })
        .sort();
      return { ok: true, output: lines.length === 0 ? 'No plots are claimed.' : lines.join('\n') };
    },
  });
  ctx.command({
    name: 'building:unclaim',
    role: 'admin',
    usage: '<map#instance> <plot>',
    description: 'Takes a plot from its owner (what is built stays).',
    run: ([instance, plot]) => {
      if (instance === undefined || plot === undefined)
        return { ok: false, output: 'Usage: building:unclaim <map#instance> <plot>' };
      const freed = freePlot({ instance: instance.includes('#') ? instance : `${instance}#shared`, plot });
      if (!freed.ok) return { ok: false, output: `Nobody owns ${plot} there.` };
      return { ok: true, output: `Unclaimed ${plot}.` };
    },
  });

  return {
    config,
    place,
    remove,
    claim,
    abandon,
    plotOwner: (instance, plot) => claimAt({ instance, plot })?.owner ?? null,
    plot: (instance, plot) => plotView({ instance, plot }),
    plots: (owner) =>
      claimedPlots().flatMap((p) => {
        const c = plotView(p);
        return c === null || (owner !== undefined && c.owner !== owner) ? [] : [c];
      }),
    freePlot: (instance, plot) => freePlot({ instance, plot }),
    givePlot: (instance, plot, owner) => givePlot({ instance, plot }, owner),
    allowOnPlot: (instance, plot, character, allow) => allowOnPlot({ instance, plot }, character, allow),
    mayBuild: (entity, at, buildable) => {
      const instance = world.instanceOf(entity);
      const character = instance === undefined ? undefined : characterOf(instance, entity);
      return instance === undefined || character === undefined
        ? fail('not_here')
        : allows(instance, entity, character, at, buildable);
    },
    addRule: (rule) => {
      rules.push(rule);
    },
    setContainerRule: (rule) => {
      containerRule = rule;
    },
  };
});
