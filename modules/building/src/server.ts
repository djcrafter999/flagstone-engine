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
  Built,
  buildingModule,
  ClaimIntent,
  PlaceIntent,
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
  const { config, world, store } = ctx;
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
  const claimKey = (instance: MapInstance, plotId: string): string => `plot:${instance.key}:${plotId}`;
  /** A claim by its store key. A guild's claim ends with the guild (disbanded, or its last member left). */
  const claimAt = (key: string): Claim | undefined => {
    const claim = asClaim(store.get(key));
    const guild = claim === undefined ? undefined : guildIdOf(claim.owner);
    if (guild !== undefined && guilds !== undefined && guilds.guild(guild) === undefined) {
      store.delete(key);
      return undefined;
    }
    return claim;
  };
  const claimOf = (instance: MapInstance, plotId: string): Claim | undefined => claimAt(claimKey(instance, plotId));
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
    const allowed = plotAllows(instance, entity, character, at);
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

  const here = (entity: EntityId) => {
    const instance = world.instanceOf(entity);
    const pos = instance?.entities.get(entity, Position);
    const plot = instance === undefined || pos === undefined ? undefined : plotAt(instance, pos);
    return instance === undefined || plot === undefined ? undefined : { instance, plot };
  };
  /** Plots owned by a character (`char:<n>`) or a guild (`guild:<id>`). */
  const owned = (owner: string): number => store.keys('plot:').filter((k) => claimAt(k)?.owner === owner).length;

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
    store.set(claimKey(h.instance, h.plot.entity.id), next);
    return { ok: true };
  };
  /** The plot the player stands in, if they manage it. */
  const managed = (entity: EntityId): { ok: false; code: string } | { ok: true; key: string; claim: Claim } => {
    const h = here(entity);
    const character = h === undefined ? undefined : characterOf(h.instance, entity);
    if (h === undefined || character === undefined) return { ok: false, code: 'no_plot' };
    const c = claimOf(h.instance, h.plot.entity.id);
    if (c === undefined || !accessTo(c, entity, character).manage) return { ok: false, code: 'not_your_plot' };
    return { ok: true, key: claimKey(h.instance, h.plot.entity.id), claim: c };
  };
  const abandon = (entity: EntityId): Result => {
    const m = managed(entity);
    if (!m.ok) return m;
    store.delete(m.key);
    return { ok: true };
  };
  ctx.intent(ClaimIntent, (_i, entity, options) => result(claim(entity, options)));
  ctx.intent(AbandonIntent, (_i, entity) => result(abandon(entity)));
  ctx.intent(AllowIntent, (_i, entity, { name, allow }) => {
    const m = managed(entity);
    if (!m.ok) return reject(m.code);
    const allowed = { ...m.claim.allowed };
    if (allow) {
      const p = ctx.findPlayer(name);
      const other = p === undefined ? undefined : world.instanceOf(p.entity)?.entities.get(p.entity, PlayerControlled);
      if (p === undefined || other === undefined) return reject('not_a_player');
      allowed[other.characterId] = p.name;
    } else {
      for (const [id, n] of Object.entries(allowed)) if (n.toLowerCase() === name.toLowerCase()) delete allowed[id];
    }
    store.set(m.key, { ...m.claim, allowed });
    return OK;
  });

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
      const lines = store
        .keys('plot:')
        .flatMap((k) => {
          const c = claimAt(k);
          return c === undefined
            ? []
            : [
                `${k.slice('plot:'.length)} ${guildIdOf(c.owner) === undefined ? '' : 'guild '}${ownerNameOf(c)}${Object.keys(c.allowed).length > 0 ? ` (allowed: ${Object.values(c.allowed).join(', ')})` : ''}`,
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
      const key = `plot:${instance.includes('#') ? instance : `${instance}#shared`}:${plot}`;
      if (store.get(key) === undefined) return { ok: false, output: `Nobody owns ${plot} there.` };
      store.delete(key);
      return { ok: true, output: `Unclaimed ${plot}.` };
    },
  });

  return {
    config,
    place,
    remove,
    claim,
    abandon,
    plotOwner: (instanceKey, plotId) => claimAt(`plot:${instanceKey}:${plotId}`)?.owner ?? null,
  };
});
