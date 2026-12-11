import type { ChatApi } from '@flagstone-engine/chat/shared';
import type { PartiesApi } from '@flagstone-engine/parties/shared';
import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, type InstanceRequest, type MapInstance, TransferFailedEvent } from '@flagstone-engine/sim';
import { InstanceClosed, InstanceOpened, type InstancesApi, instancesModule, type PrivateInstance } from './shared.ts';

type Policy = 'perParty' | 'perPlayer';
const POLICIES: readonly string[] = ['perParty', 'perPlayer'];

/** The instances module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const instances = defineServer(instancesModule, (ctx): InstancesApi => {
  const { config, world } = ctx;
  const parties: PartiesApi | undefined = ctx.has('parties') ? ctx.use('parties') : undefined;
  const chat: ChatApi | undefined = ctx.has('chat') ? ctx.use('chat') : undefined;
  /** `map|party:<id>` -> the party's instance key on that map. */
  const partyInstances = new Map<string, string>();
  /** Instance (`map#key`) -> owner, for instances this module created. */
  const owners = new Map<string, string>();
  /** Instance -> tick its last player left. */
  const emptySince = new Map<string, number>();
  const closing = new Set<string>();

  const ours = (instance: MapInstance): boolean =>
    instance.instanceKey !== 'shared' && POLICIES.includes(instance.map.meta.instancePolicy);
  const running = (map: MapId, key: string): MapInstance | undefined => {
    const instance = world.instance(map, key);
    return instance === undefined || closing.has(instance.key) ? undefined : instance;
  };
  /** Party keys never repeat, also across restarts (party IDs do), so a saved key never names a stranger's instance. */
  const nextSerial = (): number => {
    const last = ctx.store.get('serial');
    const n = (typeof last === 'number' ? last : 0) + 1;
    ctx.store.set('serial', n);
    return n;
  };
  const playerKey = (r: InstanceRequest): string =>
    r.character !== null ? `player-${r.character.replace(/^char:/, '')}` : `entity-${r.entity ?? 0}`;

  const resolve =
    (policy: Policy) =>
    (r: InstanceRequest): string | null => {
      // Back in after a logout: the instance they were in, while it runs.
      if (r.reason === 'login' && r.from !== null && r.from !== 'shared' && running(r.map, r.from) !== undefined)
        return r.from;
      const party = policy === 'perParty' && r.entity !== null ? parties?.partyOf(r.entity) : undefined;
      let key: string;
      let owner: string;
      if (party === undefined) {
        key = playerKey(r);
        owner = r.character !== null ? `player:${r.character}` : `entity:${r.entity ?? 0}`;
      } else {
        owner = `party:${party}`;
        const known = partyInstances.get(`${r.map}|${owner}`);
        key = known !== undefined && running(r.map, known) !== undefined ? known : `party-${nextSerial()}`;
      }
      const existing = world.instance(r.map, key);
      if (existing !== undefined && closing.has(existing.key)) return null;
      if (existing === undefined) {
        const count = world.instances.list().filter((i) => i.mapId === r.map && i.instanceKey !== 'shared').length;
        if (count >= config.maxInstances) return null;
        owners.set(`${r.map}#${key}`, owner);
        if (party !== undefined) partyInstances.set(`${r.map}|${owner}`, key);
      }
      return key;
    };
  ctx.instancePolicy('perParty', resolve('perParty'));
  ctx.instancePolicy('perPlayer', resolve('perPlayer'));

  ctx.onInstanceCreated((instance) => {
    if (!ours(instance)) return;
    const owner = owners.get(instance.key) ?? 'admin';
    owners.set(instance.key, owner);
    instance.events.emit(InstanceOpened, { map: instance.mapId, instance: instance.instanceKey, owner });
  });
  ctx.onInstanceReleased((instance) => {
    const owner = owners.get(instance.key);
    if (owner === undefined) return;
    instance.events.emit(InstanceClosed, { map: instance.mapId, instance: instance.instanceKey, owner });
    owners.delete(instance.key);
    emptySince.delete(instance.key);
    closing.delete(instance.key);
    partyInstances.delete(`${instance.mapId}|${owner}`);
  });

  // Empty private instances are released after `emptyLifetimeMs`; closing ones as soon as they are empty.
  const lifetime = world.ticksFor(config.emptyLifetimeMs);
  ctx.system(
    defineSystem({
      id: 'instances:expire',
      every: Math.min(lifetime, world.ticksFor(1000)),
      run: (instance) => {
        if (!ours(instance)) return;
        if (world.instances.hasPlayers(instance)) {
          emptySince.delete(instance.key);
          return;
        }
        const since = emptySince.get(instance.key) ?? world.tick;
        emptySince.set(instance.key, since);
        if (closing.has(instance.key) || world.tick - since >= lifetime)
          world.instances.release(instance.mapId, instance.instanceKey);
      },
    }),
  );

  ctx.on(TransferFailedEvent, (_instance, data) => {
    if (data.reason === 'no_instance')
      chat?.system(`There is no room in ${data.map} right now; try again later.`, [data.entity as EntityId]);
  });

  const list = (): PrivateInstance[] =>
    world.instances
      .list()
      .filter(ours)
      .map((i) => {
        const players = i.entities.ids().filter((id) => ctx.players().some((p) => p.entity === id)).length;
        const since = emptySince.get(i.key);
        return {
          map: i.mapId,
          instance: i.instanceKey,
          owner: owners.get(i.key) ?? 'admin',
          players,
          emptyTicks: players > 0 || since === undefined ? 0 : world.tick - since,
          closing: closing.has(i.key),
        };
      });

  const close = (instance: MapInstance): boolean => {
    if (!ours(instance) || world.instance(instance.mapId, instance.instanceKey) !== instance) return false;
    closing.add(instance.key);
    const start = world.config.startPosition;
    for (const p of ctx.players())
      if (instance.entities.exists(p.entity))
        instance.requestTransfer(p.entity, { map: world.config.startMap as MapId, ...start });
    // Empty already: release now (a running tick defers it to the next).
    if (!world.instances.hasPlayers(instance)) world.instances.release(instance.mapId, instance.instanceKey);
    return true;
  };

  ctx.command({
    name: 'instances:list',
    role: 'moderator',
    usage: '[map]',
    description: 'Lists running private instances (per party, per player) with their owner and players.',
    run: ([map]) => {
      const rows = list().filter((i) => map === undefined || i.map === map);
      if (rows.length === 0) return { ok: true, output: 'No private instances are running.' };
      const ticks = world.tickRate;
      return {
        ok: true,
        output: rows
          .map(
            (i) =>
              `${i.map}#${i.instance} owner ${i.owner}, ${i.players} player(s)${
                i.players === 0 ? `, empty ${Math.floor(i.emptyTicks / ticks)}s` : ''
              }${i.closing ? ', closing' : ''}`,
          )
          .join('\n'),
      };
    },
  });
  ctx.command({
    name: 'instances:close',
    role: 'admin',
    usage: '<map> <instance>',
    description: 'Sends the players in a private instance to the start and releases it.',
    run: ([map, key]) => {
      if (map === undefined || key === undefined)
        return { ok: false, output: 'Usage: instances:close <map> <instance>' };
      const instance = world.instance(map as MapId, key);
      if (instance === undefined) return { ok: false, output: `No instance ${map}#${key} is running.` };
      return close(instance)
        ? { ok: true, output: `Closing ${instance.key}.` }
        : { ok: false, output: `${instance.key} is not a private instance (perParty or perPlayer).` };
    },
  });

  return { config, list, ownerOf: (i) => owners.get(i.key), close };
});
