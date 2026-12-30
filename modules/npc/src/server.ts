import type { CombatApi } from '@flagstone-engine/combat/shared';
import { Died } from '@flagstone-engine/combat/shared';
import type { InventoryApi } from '@flagstone-engine/inventory/shared';
import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import {
  Blocker,
  defineSystem,
  type FloorPoint,
  findPath,
  type MapInstance,
  MoveBlockedEvent,
  Movement,
  Name,
  PlayerControlled,
  Position,
  Sprite,
  Unsaved,
} from '@flagstone-engine/sim';
import type { StatsApi } from '@flagstone-engine/stats/shared';
import {
  type Npc,
  type NpcApi,
  NpcKilled,
  NpcSpawned,
  type NpcSpawnOptions,
  type NpcState,
  NpcTag,
  npcModule,
  type RewardRule,
} from './shared.ts';

interface Mind {
  readonly npc: string;
  readonly def: Npc;
  readonly home: { x: number; y: number; floor: number };
  readonly spawner: string | null;
  state: NpcState;
  nextThink: number;
  patrolIndex: number;
  goal: string;
  /** The tile another entity last kept it from entering, and when. */
  blocked: { readonly x: number; readonly y: number; readonly tick: number } | null;
}

const chebyshev = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** The npc module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const npc = defineServer(npcModule, (ctx): NpcApi => {
  const { config, world } = ctx;
  const npcs = ctx.content('npcs');
  const stats: StatsApi | undefined = ctx.has('stats') ? ctx.use('stats') : undefined;
  const combat: CombatApi | undefined = ctx.has('combat') ? ctx.use('combat') : undefined;
  const inventory: InventoryApi | undefined = ctx.has('inventory') ? ctx.use('inventory') : undefined;
  const minds = new Map<EntityId, Mind>();
  /** Default: every player who damaged the NPC gets all its XP and owns the loot. */
  let rewardRule: RewardRule = ({ players, xp }) => ({ xp: players.map((p) => [p, xp] as const), owners: players });
  const thinkTicks = world.ticksFor(config.thinkMs);
  const rng = world.rng;

  const hostile = (a: string, b: string): boolean => config.factions[a]?.hostileTo.includes(b) ?? false;
  const factionOf = (instance: MapInstance, entity: EntityId): string | undefined =>
    instance.entities.has(entity, PlayerControlled) ? 'players' : minds.get(entity)?.def.faction;

  const isPortal = (instance: MapInstance, x: number, y: number, floor: number): boolean =>
    instance.featuresAt(x, y, floor).some((f) => f.type === 'portal');

  /** The nearest free tile to `near` that is not a portal (as `findFreeTile`), or null. */
  const freeTile = (instance: MapInstance, near: FloorPoint): FloorPoint | null => {
    const { width, height } = instance.grid;
    if (!instance.grid.hasFloor(near.floor)) return null;
    const seen = new Set<number>([near.y * width + near.x]);
    const queue: FloorPoint[] = [near];
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i];
      if (p === undefined) break;
      if (instance.isFree(p.x, p.y, p.floor) && !isPortal(instance, p.x, p.y, p.floor)) return p;
      for (const [dx, dy] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const x = p.x + dx;
        const y = p.y + dy;
        if (x < 0 || y < 0 || x >= width || y >= height || seen.has(y * width + x)) continue;
        seen.add(y * width + x);
        queue.push({ x, y, floor: p.floor });
      }
    }
    return null;
  };

  /** Walks an NPC towards a tile. NPCs never step on portals (they stay on their map). */
  const walk = (
    instance: MapInstance,
    entity: EntityId,
    mind: Mind,
    to: { x: number; y: number; floor: number },
  ): void => {
    const goal = `${to.x},${to.y},${to.floor}`;
    const mov = instance.entities.get(entity, Movement);
    if (goal === mind.goal && mov !== undefined && (mov.path.length > 0 || mov.step !== null)) return;
    mind.goal = goal;
    const pos = instance.entities.get(entity, Position);
    if (pos === undefined || mov === undefined || isPortal(instance, to.x, to.y, to.floor)) return;
    // As core:moveTo plans, but around portals: a portal would move the NPC to another map.
    const end = mov.step === null ? pos : { ...mov.step.to, floor: pos.floor };
    const origin = mov.step === null ? end : (instance.stairsTarget(end.x, end.y, end.floor) ?? end);
    const path = findPath(origin, to, {
      width: instance.grid.width,
      height: instance.grid.height,
      allowDiagonal: instance.allowDiagonal,
      isBlocked: (x, y, floor) => instance.grid.blocksMove(x, y, floor) || isPortal(instance, x, y, floor),
      cost: (x, y, floor) => instance.grid.moveCost(x, y, floor),
      minCost: instance.grid.minMoveCost,
      link: (x, y, floor) => instance.stairsTarget(x, y, floor),
    });
    if (path !== null) instance.entities.set(entity, Movement, { ...mov, path });
  };

  const spawn = (
    instance: MapInstance,
    npcId: string,
    at: { x: number; y: number; floor: number },
    { level, spawner = null }: NpcSpawnOptions & { readonly spawner?: string | null } = {},
  ): EntityId | null => {
    const def = npcs.get(npcId);
    const tile = def === undefined ? null : freeTile(instance, at);
    if (def === undefined || tile === null) return null;
    const id = instance.entities.create();
    instance.entities.set(id, Unsaved, {});
    instance.entities.set(id, Position, { ...tile, facing: 'south' });
    instance.entities.set(id, Movement, { speedMs: def.speedMs, path: [], step: null });
    instance.entities.set(id, Sprite, { spriteId: def.sprite, animation: 'idle' });
    instance.entities.set(id, Blocker, { movement: true, sight: false });
    instance.entities.set(id, Name, { name: def.name });
    instance.entities.set(id, NpcTag, { id: npcId, hostile: hostile(def.faction, 'players') });
    minds.set(id, {
      npc: npcId,
      def,
      home: tile,
      spawner,
      state: def.behaviour.patrol.length > 0 ? 'patrol' : 'idle',
      nextThink: instance.tick + 1 + (id % thinkTicks),
      patrolIndex: 0,
      goal: '',
      blocked: null,
    });
    stats?.init(id, {
      level: level ?? def.level,
      ...(def.attributes === undefined ? {} : { attributes: def.attributes }),
      ...(def.bonus === undefined ? {} : { bonus: def.bonus }),
    });
    combat?.arm(id, def.attack);
    instance.events.emit(NpcSpawned, { entity: id, npc: npcId });
    if (def.onSpawn !== undefined) ctx.runScript(def.onSpawn, instance, { npc: id });
    return id;
  };

  /** Starts an NPC's step onto a tile beside it without asking whether that is free (see `tradePlaces`). */
  const stepOnto = (instance: MapInstance, id: EntityId, to: FloorPoint): void => {
    const pos = instance.entities.get(id, Position);
    const mov = instance.entities.get(id, Movement);
    if (pos === undefined || mov === undefined) return;
    const facing = to.x > pos.x ? 'east' : to.x < pos.x ? 'west' : to.y > pos.y ? 'south' : 'north';
    instance.entities.set(id, Position, { ...pos, facing });
    instance.entities.set(id, Movement, {
      ...mov,
      path: [],
      step: {
        from: { x: pos.x, y: pos.y },
        to: { x: to.x, y: to.y },
        startTick: instance.tick,
        ticks: instance.ticksFor(mov.speedMs * instance.grid.moveCost(to.x, to.y, to.floor)),
      },
    });
  };

  // Two NPCs that keep each other from passing, with no way around: they trade places, or a passage that
  // is full both ways would jam for good. Core gives up a walk that is blocked, so each
  // remembers which tile it could not enter until it has thought again.
  ctx.on(MoveBlockedEvent, (instance, e) => {
    const id = e.entity as EntityId;
    const mind = minds.get(id);
    const pos = instance.entities.get(id, Position);
    if (mind === undefined || mind.state === 'dead' || pos === undefined || e.reason !== 'occupied') return;
    mind.blocked = { x: e.x, y: e.y, tick: instance.tick };
    const there = { x: e.x, y: e.y, floor: pos.floor };
    if (Math.abs(there.x - pos.x) + Math.abs(there.y - pos.y) !== 1) return;
    const [other, ...more] = instance.index
      .at(there.x, there.y, there.floor)
      .filter((o) => instance.entities.get(o, Blocker)?.movement === true);
    const its = other === undefined || more.length > 0 ? undefined : minds.get(other);
    if (other === undefined || its === undefined || its.state === 'dead' || its.blocked === null) return;
    if (its.blocked.x !== pos.x || its.blocked.y !== pos.y) return;
    if (instance.tick - its.blocked.tick > 2 * thinkTicks) return;
    const itsMov = instance.entities.get(other, Movement);
    if (itsMov === undefined || itsMov.step !== null || itsMov.path.length > 0) return;
    if (instance.entities.get(id, Movement)?.step !== null) return;
    mind.blocked = null;
    its.blocked = null;
    stepOnto(instance, id, there);
    stepOnto(instance, other, pos);
  });

  // Spawners place their NPCs in every instance of their map (at boot and
  // when an instance is created) and replace dead ones after `respawnMs`
  // (unless `respawn` is false).
  const spawners = ctx.placed('npc_spawner');
  const instancesOf = (mapId: string): MapInstance[] => world.instances.list().filter((i) => i.mapId === mapId);
  const spawnFor = (s: (typeof spawners)[number], key: string, instance: MapInstance): void => {
    const r = s.props.radius;
    const at = { x: s.entity.x + rng.int(-r, r), y: s.entity.y + rng.int(-r, r), floor: s.entity.floor };
    const map = instance.map.meta;
    at.x = Math.min(map.width - 1, Math.max(0, at.x));
    at.y = Math.min(map.height - 1, Math.max(0, at.y));
    spawn(instance, s.props.npc, at, { spawner: key }) ?? spawn(instance, s.props.npc, s.entity, { spawner: key });
  };
  const spawnerByKey = new Map<string, (typeof spawners)[number]>();
  const fill = (s: (typeof spawners)[number], key: string, instance: MapInstance): void => {
    for (let i = 0; i < s.props.count; i++) spawnFor(s, key, instance);
  };
  for (const s of spawners) {
    const key = `${s.mapId}/${s.entity.id}`;
    spawnerByKey.set(key, s);
    for (const instance of instancesOf(s.mapId)) fill(s, key, instance);
  }
  ctx.onInstanceCreated((instance) => {
    for (const [key, s] of spawnerByKey) if (s.mapId === instance.mapId) fill(s, key, instance);
  });
  ctx.onInstanceReleased((instance) => {
    for (const entity of instance.entities.ids()) minds.delete(entity);
  });

  const corpseMs = (mind: Mind): number => mind.def.corpseMs ?? config.corpseMs;

  const despawn = (entity: EntityId): void => {
    const instance = world.instanceOf(entity);
    const mind = minds.get(entity);
    minds.delete(entity);
    if (instance === undefined) return;
    instance.entities.destroy(entity);
    const s = mind?.spawner === null || mind === undefined ? undefined : spawnerByKey.get(mind.spawner);
    if (s?.props.respawn === true && mind?.spawner != null) {
      const key = mind.spawner;
      instance.scheduler.after(Math.max(1, s.props.respawnMs - (mind.state === 'dead' ? corpseMs(mind) : 0)), () => {
        // The spawner may have been removed or changed since (a live edit).
        const now = spawnerByKey.get(key);
        if (now?.props.respawn === true) spawnFor(now, key, instance);
      });
    }
  };

  // Live edits and hot reload: spawners added, removed or changed on a running map.
  const removeSpawner = (key: string): void => {
    spawnerByKey.delete(key);
    for (const [entity, mind] of [...minds])
      if (mind.spawner === key) {
        minds.delete(entity);
        world.instanceOf(entity)?.entities.destroy(entity);
      }
  };
  const addSpawner = (s: (typeof spawners)[number]): void => {
    const key = `${s.mapId}/${s.entity.id}`;
    spawnerByKey.set(key, s);
    for (const instance of instancesOf(s.mapId)) fill(s, key, instance);
  };
  ctx.onPlacedChanged('npc_spawner', (change) => {
    for (const s of change.removed) removeSpawner(`${s.mapId}/${s.entity.id}`);
    for (const { before, after } of change.updated) {
      removeSpawner(`${before.mapId}/${before.entity.id}`);
      addSpawner(after);
    }
    for (const s of change.added) addSpawner(s);
  });
  ctx.contentUsers('npcs', (id) => {
    let n = 0;
    for (const mind of minds.values()) if (mind.npc === id && mind.state !== 'dead') n++;
    return n > 0 ? [`${n} living NPC(s)`] : [];
  });

  if (combat !== undefined) {
    combat.addRule((a, t) => {
      const instance = world.instanceOf(a);
      if (instance === undefined) return undefined;
      const target = minds.get(t);
      const attacker = minds.get(a);
      if (target !== undefined && attacker === undefined && !target.def.attackable) return false;
      if (attacker !== undefined) {
        const tf = factionOf(instance, t);
        const fought = combat.threat(a).some((x) => x.attacker === t);
        return (tf !== undefined && hostile(attacker.def.faction, tf)) || fought ? undefined : false;
      }
      return undefined;
    });
    ctx.on(Died, (instance, d) => {
      const entity = d.entity as EntityId;
      const mind = minds.get(entity);
      if (mind === undefined) return;
      mind.state = 'dead';
      const players = d.attackers.filter((a) => instance.entities.has(a as EntityId, PlayerControlled)) as EntityId[];
      const reward = rewardRule({
        instance,
        npc: mind.npc,
        at: { x: d.x, y: d.y, floor: d.floor },
        players,
        xp: mind.def.xp,
      });
      if (stats !== undefined) for (const [p, xp] of reward.xp) if (xp > 0) stats.addXp(p, xp);
      if (inventory !== undefined && mind.def.loot !== undefined) {
        const owners = reward.owners
          .map((p) => world.instanceOf(p)?.entities.get(p, Name)?.name ?? '')
          .filter((n) => n !== '');
        inventory.dropLoot(instance, { x: d.x, y: d.y, floor: d.floor }, mind.def.loot, owners);
      }
      instance.events.emit(NpcKilled, {
        entity,
        npc: mind.npc,
        killer: d.killer,
        attackers: d.attackers,
      });
      if (mind.def.onDeath !== undefined)
        ctx.runScript(mind.def.onDeath, instance, { npc: entity, killer: d.killer, attackers: d.attackers });
      instance.scheduler.after(corpseMs(mind), () => despawn(entity));
    });
  }

  /** One decision for one NPC, then its `onThink` script with the state it decided on. */
  const think = (instance: MapInstance, id: EntityId, mind: Mind): void => {
    decide(instance, id, mind);
    if (mind.def.onThink !== undefined && mind.state !== 'dead' && instance.entities.exists(id))
      ctx.runScript(mind.def.onThink, instance, { npc: id, state: mind.state });
  };

  /** Chooses what one NPC does now: return home, flee, chase, patrol or wander. */
  const decide = (instance: MapInstance, id: EntityId, mind: Mind): void => {
    const pos = instance.entities.get(id, Position);
    if (pos === undefined || mind.state === 'dead') return;
    const b = mind.def.behaviour;
    const target = combat?.target(id) ?? null;
    const tpos = target === null ? undefined : instance.entities.get(target, Position);

    // Too far from home: give up, walk back, heal.
    if (mind.state !== 'return' && chebyshev(pos, mind.home) > b.leash) {
      combat?.setTarget(id, null);
      combat?.clearThreat(id);
      stats?.restore(id);
      mind.state = 'return';
    }
    if (mind.state === 'return') {
      if (
        chebyshev(pos, mind.home) === 0 ||
        (instance.entities.get(id, Movement)?.path.length === 0 &&
          mind.goal === `${mind.home.x},${mind.home.y},${mind.home.floor}` &&
          instance.entities.get(id, Movement)?.step === null)
      ) {
        mind.state = b.patrol.length > 0 ? 'patrol' : 'idle';
      } else {
        walk(instance, id, mind, mind.home);
        return;
      }
    }

    // Low health: run away from whoever is hitting it.
    const hp = stats?.resource(id, 'health');
    if (b.fleeAt > 0 && hp !== undefined && hp.max > 0 && hp.current / hp.max < b.fleeAt && combat !== undefined) {
      const threat = combat.threat(id)[0];
      const from = threat === undefined ? undefined : instance.entities.get(threat.attacker, Position);
      if (from !== undefined) {
        combat.setTarget(id, null);
        mind.state = 'flee';
        const dx = Math.sign(pos.x - from.x) || 1;
        const dy = Math.sign(pos.y - from.y);
        const away = freeTile(instance, {
          x: Math.max(0, Math.min(instance.map.meta.width - 1, pos.x + dx * 4)),
          y: Math.max(0, Math.min(instance.map.meta.height - 1, pos.y + dy * 4)),
          floor: pos.floor,
        });
        if (away !== null) walk(instance, id, mind, away);
        return;
      }
    }

    if (combat !== undefined) {
      let t = target;
      // Fight back against whoever did the most damage.
      if (t === null && b.fightsBack) {
        const top = combat.threat(id).find((x) => combat.canAttack(id, x.attacker));
        if (top !== undefined && combat.setTarget(id, top.attacker)) t = top.attacker;
      }
      // Aggro: the nearest hostile player in sight within the radius.
      if (t === null && b.aggroRadius > 0) {
        let best: { id: EntityId; d: number } | undefined;
        for (const other of instance.index.inArea(
          pos.floor,
          pos.x - b.aggroRadius,
          pos.y - b.aggroRadius,
          pos.x + b.aggroRadius,
          pos.y + b.aggroRadius,
        )) {
          if (other === id || !instance.entities.has(other, PlayerControlled)) continue;
          const op = instance.entities.get(other, Position);
          if (op === undefined || op.floor !== pos.floor) continue;
          const d = chebyshev(pos, op);
          if (d > b.aggroRadius || (best !== undefined && d >= best.d)) continue;
          if (!combat.canAttack(id, other) || !instance.canSee(pos, op)) continue;
          best = { id: other, d };
        }
        if (best !== undefined && combat.setTarget(id, best.id)) t = best.id;
      }
      if (t !== null) {
        mind.state = 'chase';
        const tp = t === target ? tpos : instance.entities.get(t, Position);
        const range = mind.def.attack.range ?? combat.config.range;
        if (tp !== undefined && (tp.floor !== pos.floor || chebyshev(pos, tp) > range)) {
          // Keep walking to the current goal while it is still in reach of the target.
          const [gx = Number.NaN, gy = Number.NaN, gf = Number.NaN] = mind.goal.split(',').map(Number);
          const mov = instance.entities.get(id, Movement);
          const moving = mov !== undefined && (mov.path.length > 0 || mov.step !== null);
          if (moving && gf === tp.floor && chebyshev({ x: gx, y: gy }, tp) <= range) return;
          const near = freeTile(instance, {
            x: tp.x + Math.sign(pos.x - tp.x),
            y: tp.y + Math.sign(pos.y - tp.y),
            floor: tp.floor,
          });
          if (near !== null) walk(instance, id, mind, near);
        }
        return;
      }
      if (mind.state === 'chase' || mind.state === 'flee') mind.state = 'return';
    }

    if (b.patrol.length > 0) {
      mind.state = 'patrol';
      const p = b.patrol[mind.patrolIndex % b.patrol.length];
      if (p === undefined) return;
      const at = { x: p.x, y: p.y, floor: mind.home.floor };
      // Somebody standing on the point does not hold up a whole column: beside it counts as reached.
      const besideTaken =
        pos.floor === at.floor &&
        Math.abs(pos.x - p.x) + Math.abs(pos.y - p.y) === 1 &&
        instance.entities.get(id, Movement)?.step === null &&
        !instance.isFree(at.x, at.y, at.floor, id);
      if ((pos.x === p.x && pos.y === p.y) || besideTaken) {
        mind.patrolIndex = (mind.patrolIndex + 1) % b.patrol.length;
        const next = b.patrol[mind.patrolIndex];
        if (next !== undefined) walk(instance, id, mind, { ...next, floor: mind.home.floor });
      } else walk(instance, id, mind, at);
      return;
    }
    if (b.wander > 0) {
      const mov = instance.entities.get(id, Movement);
      const moving = mov !== undefined && (mov.path.length > 0 || mov.step !== null);
      mind.state = moving ? 'wander' : 'idle';
      if (!moving && rng.next() < b.wanderChance) {
        const to = {
          x: mind.home.x + rng.int(-b.wander, b.wander),
          y: mind.home.y + rng.int(-b.wander, b.wander),
          floor: mind.home.floor,
        };
        if (instance.isFree(to.x, to.y, to.floor, id) && !isPortal(instance, to.x, to.y, to.floor)) {
          mind.goal = '';
          walk(instance, id, mind, to);
        }
      }
      return;
    }
    mind.state = 'idle';
  };

  ctx.system(
    defineSystem({
      id: 'npc:think',
      before: ['core:movement'],
      run: (instance) => {
        for (const id of instance.entities.with(NpcTag)) {
          const mind = minds.get(id);
          if (mind === undefined || instance.tick < mind.nextThink) continue;
          mind.nextThink = instance.tick + thinkTicks;
          think(instance, id, mind);
        }
      },
    }),
  );

  ctx.command({
    name: 'npc:spawn',
    role: 'admin',
    usage: '<npc> <x> <y> [floor] [map]',
    description: 'Spawns an NPC (no spawner: it does not come back).',
    run: ([id = '', xs = '', ys = '', fs = '0', map]) => {
      const instance = world.instance((map ?? world.config.startMap) as MapId);
      if (!npcs.has(id)) return { ok: false, output: `Unknown NPC '${id}'.` };
      if (instance === undefined) return { ok: false, output: `No running map '${map}'.` };
      const e = spawn(instance, id, { x: Number(xs), y: Number(ys), floor: Number(fs) });
      return e === null
        ? { ok: false, output: 'No free tile there.' }
        : { ok: true, output: `Spawned ${id} as entity ${e}.` };
    },
  });

  return {
    config,
    npc: (id) => npcs.get(id),
    spawn: (instance, id, at, options) =>
      spawn(instance, id, at, options?.level === undefined ? {} : { level: options.level }),
    npcOf: (entity) => minds.get(entity)?.npc,
    state: (entity) => minds.get(entity)?.state,
    despawn,
    hostile,
    list: (instance) => instance.entities.with(NpcTag).filter((id) => minds.get(id)?.state !== 'dead'),
    rewards: (rule) => {
      rewardRule = rule;
    },
  };
});
