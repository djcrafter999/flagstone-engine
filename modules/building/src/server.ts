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

/** A plot's claim, kept in the module store per instance: `plot:<map#instance>:<plot id>`. */
interface Claim {
  owner: string;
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
  const claimOf = (instance: MapInstance, plotId: string): Claim | undefined =>
    asClaim(store.get(claimKey(instance, plotId)));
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
  const plotAllows = (instance: MapInstance, character: string, at: At): Result => {
    const plot = plotAt(instance, at);
    if (plot === undefined) return config.requirePlot ? fail('needs_plot') : { ok: true };
    const claim = claimOf(instance, plot.entity.id);
    if (claim === undefined) return config.requirePlot ? fail('needs_plot') : fail('not_your_plot');
    return claim.owner === character || claim.allowed[character] !== undefined ? { ok: true } : fail('not_your_plot');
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
    const allowed = plotAllows(instance, character, at);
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

  /** The owner of a build, or the owner of the plot it stands on, may remove it. */
  const mayRemove = (instance: MapInstance, character: string, owner: string, at: At): boolean => {
    if (owner === character) return true;
    const plot = plotAt(instance, at);
    return plot !== undefined && claimOf(instance, plot.entity.id)?.owner === character;
  };

  const remove = (entity: EntityId, at: At): Result => {
    const instance = world.instanceOf(entity);
    const character = instance === undefined ? undefined : characterOf(instance, entity);
    if (instance === undefined || character === undefined) return fail('not_here');
    if (!near(instance, entity, at)) return fail('too_far');
    const object = builtObjectAt(instance, at);
    const objectBuilt = object === undefined ? undefined : instance.entities.get(object, Built);
    if (object !== undefined && objectBuilt !== undefined && mayRemove(instance, character, objectBuilt.owner, at)) {
      instance.entities.destroy(object);
      refund(entity, objectBuilt.buildable);
      instance.events.emit(BuildRemoved, { entity: object, buildable: objectBuilt.buildable, ...at });
      return { ok: true };
    }
    const t = builtTileAt(instance, at);
    if (t !== undefined && mayRemove(instance, character, t.owner, at)) {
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
  const owned = (character: string): number =>
    store.keys('plot:').filter((k) => asClaim(store.get(k))?.owner === character).length;

  const result = (r: Result) => (r.ok ? OK : reject(r.code));
  ctx.intent(PlaceIntent, (_i, entity, { buildable, ...at }) => result(place(entity, buildable, at)));
  ctx.intent(RemoveIntent, (_i, entity, at) => result(remove(entity, at)));
  ctx.intent(ClaimIntent, (_i, entity) => {
    const h = here(entity);
    const character = h === undefined ? undefined : characterOf(h.instance, entity);
    if (h === undefined || character === undefined) return reject('no_plot');
    if (claimOf(h.instance, h.plot.entity.id) !== undefined) return reject('claimed');
    if (owned(character) >= config.maxPlots) return reject('too_many_plots');
    store.set(claimKey(h.instance, h.plot.entity.id), { owner: character, ownerName: nameOf(entity), allowed: {} });
    return OK;
  });
  ctx.intent(AbandonIntent, (_i, entity) => {
    const h = here(entity);
    const character = h === undefined ? undefined : characterOf(h.instance, entity);
    if (h === undefined || character === undefined) return reject('no_plot');
    if (claimOf(h.instance, h.plot.entity.id)?.owner !== character) return reject('not_your_plot');
    store.delete(claimKey(h.instance, h.plot.entity.id));
    return OK;
  });
  ctx.intent(AllowIntent, (_i, entity, { name, allow }) => {
    const h = here(entity);
    const character = h === undefined ? undefined : characterOf(h.instance, entity);
    if (h === undefined || character === undefined) return reject('no_plot');
    const claim = claimOf(h.instance, h.plot.entity.id);
    if (claim?.owner !== character) return reject('not_your_plot');
    const allowed = { ...claim.allowed };
    if (allow) {
      const p = ctx.findPlayer(name);
      const other = p === undefined ? undefined : world.instanceOf(p.entity)?.entities.get(p.entity, PlayerControlled);
      if (p === undefined || other === undefined) return reject('not_a_player');
      allowed[other.characterId] = p.name;
    } else {
      for (const [id, n] of Object.entries(allowed)) if (n.toLowerCase() === name.toLowerCase()) delete allowed[id];
    }
    store.set(claimKey(h.instance, h.plot.entity.id), { ...claim, allowed });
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
          const next =
            plot === undefined || character === undefined
              ? null
              : {
                  id: plot.entity.id,
                  name: plot.props.name ?? plot.entity.id,
                  owner: claim?.ownerName ?? null,
                  mine: claim?.owner === character,
                  canBuild:
                    claim !== undefined && (claim.owner === character || claim.allowed[character] !== undefined),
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
          const c = asClaim(store.get(k));
          return c === undefined
            ? []
            : [
                `${k.slice('plot:'.length)} ${c.ownerName}${Object.keys(c.allowed).length > 0 ? ` (allowed: ${Object.values(c.allowed).join(', ')})` : ''}`,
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
    plotOwner: (instanceKey, plotId) => asClaim(store.get(`plot:${instanceKey}:${plotId}`))?.owner ?? null,
  };
});
