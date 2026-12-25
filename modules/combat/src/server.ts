import type { EntityId, MapId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import {
  defineSystem,
  type MapInstance,
  Movement,
  OK,
  PlayerControlled,
  Position,
  reject,
} from '@flagstone-engine/sim';
import { Depleted, type StatsApi } from '@flagstone-engine/stats/shared';
import {
  Attacker,
  type AttackRule,
  type CombatApi,
  CombatState,
  combatModule,
  Died,
  Hit,
  Respawned,
  Target,
  TargetIntent,
} from './shared.ts';

const distance = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** The combat module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const combat = defineServer(combatModule, (ctx): CombatApi => {
  const { config, world } = ctx;
  const stats: StatsApi = ctx.use('stats');
  for (const r of Object.keys(config.respawn.resources))
    if (!(r in stats.config.resources))
      throw new Error(
        `combat: respawn.resources names '${r}', which is not a resource of the stats module. Use one of: ${Object.keys(stats.config.resources).join(', ')}.`,
      );
  /** Decides player against player; forbidden unless a module (pvp) replaces it. */
  let pvp: (attacker: EntityId, target: EntityId) => boolean = () => false;
  const rules: AttackRule[] = [
    (a, t) => {
      const ia = world.instanceOf(a);
      const it = world.instanceOf(t);
      const players = ia?.entities.has(a, PlayerControlled) === true && it?.entities.has(t, PlayerControlled) === true;
      return players ? pvp(a, t) : undefined;
    },
  ];
  /** Tick of the last hit dealt or taken, by entity. */
  const lastHit = new Map<EntityId, number>();
  /** Damage taken by entity, then by attacker. */
  const threats = new Map<EntityId, Map<EntityId, number>>();
  const lastAttacker = new Map<EntityId, EntityId>();
  const combatTicks = config.combatMs === 0 ? 0 : world.ticksFor(config.combatMs);

  const stateOf = (instance: MapInstance, entity: EntityId) =>
    instance.entities.get(entity, CombatState) ?? { inCombat: false, dead: false };
  const setState = (instance: MapInstance, entity: EntityId, patch: { inCombat?: boolean; dead?: boolean }): void => {
    const now = stateOf(instance, entity);
    const next = { ...now, ...patch };
    if (!instance.entities.has(entity, CombatState) || next.inCombat !== now.inCombat || next.dead !== now.dead)
      instance.entities.set(entity, CombatState, next);
  };
  const isDead = (entity: EntityId): boolean => {
    const instance = world.instanceOf(entity);
    return instance === undefined ? false : stateOf(instance, entity).dead;
  };
  const inCombat = (entity: EntityId): boolean => {
    const at = lastHit.get(entity);
    return at !== undefined && world.tick - at < combatTicks;
  };

  const canAttack = (attacker: EntityId, target: EntityId): boolean => {
    if (attacker === target) return false;
    const instance = world.instanceOf(attacker);
    if (instance === undefined || !instance.entities.exists(target)) return false;
    if (!stats.has(target) || isDead(target) || isDead(attacker)) return false;
    return rules.every((rule) => rule(attacker, target) !== false);
  };

  const arm = (entity: EntityId, options: { range?: number; swingMs?: number } = {}): void => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return;
    instance.entities.set(entity, Attacker, { ...options, ready: 0 });
    if (!instance.entities.has(entity, Target)) instance.entities.set(entity, Target, { entity: null });
    setState(instance, entity, {});
  };

  const setTarget = (entity: EntityId, target: EntityId | null): boolean => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return false;
    if (target !== null && !canAttack(entity, target)) return false;
    instance.entities.set(entity, Target, { entity: target });
    return true;
  };

  const damage = (attacker: EntityId | null, target: EntityId, amount: number): number => {
    const instance = world.instanceOf(target);
    if (instance === undefined || isDead(target) || amount <= 0) return 0;
    lastHit.set(target, world.tick);
    setState(instance, target, { inCombat: true });
    const health = stats.resource(target, 'health')?.current ?? 0;
    const expected = Math.min(health, Math.round(amount));
    if (attacker !== null) {
      lastHit.set(attacker, world.tick);
      const ai = world.instanceOf(attacker);
      if (ai !== undefined) setState(ai, attacker, { inCombat: true });
      const table = threats.get(target) ?? new Map<EntityId, number>();
      table.set(attacker, (table.get(attacker) ?? 0) + Math.max(1, expected));
      threats.set(target, table);
      lastAttacker.set(target, attacker);
    }
    // A death in here (stats:depleted) reports the threat table and clears the combat state.
    const done = -stats.change(target, 'health', -Math.round(amount));
    return done;
  };

  const threat = (entity: EntityId): { attacker: EntityId; amount: number }[] =>
    [...(threats.get(entity) ?? [])]
      .map(([attacker, amount]) => ({ attacker, amount }))
      .sort((a, b) => b.amount - a.amount || a.attacker - b.attacker);

  // Death: health ran out.
  ctx.on(Depleted, (instance, e) => {
    if (e.resource !== 'health') return;
    const entity = e.entity as EntityId;
    if (stateOf(instance, entity).dead) return;
    setState(instance, entity, { dead: true, inCombat: false });
    const pos = instance.entities.get(entity, Position);
    const mov = instance.entities.get(entity, Movement);
    if (mov !== undefined) instance.entities.set(entity, Movement, { ...mov, path: [] });
    instance.entities.set(entity, Target, { entity: null });
    for (const id of instance.entities.with(Target))
      if (instance.entities.get(id, Target)?.entity === entity) instance.entities.set(id, Target, { entity: null });
    instance.events.emit(Died, {
      entity,
      killer: lastAttacker.get(entity) ?? null,
      attackers: threat(entity).map((t) => t.attacker),
      x: pos?.x ?? 0,
      y: pos?.y ?? 0,
      floor: pos?.floor ?? 0,
    });
    threats.delete(entity);
    lastAttacker.delete(entity);
    if (instance.entities.has(entity, PlayerControlled))
      instance.scheduler.after(config.respawn.delayMs, () => respawn(entity));
  });

  const respawn = (entity: EntityId): void => {
    const instance = world.instanceOf(entity);
    if (instance === undefined || !stateOf(instance, entity).dead) return;
    for (const r of Object.keys(stats.config.resources)) {
      const v = stats.resource(entity, r);
      const own = config.respawn.resources[r];
      if (v === undefined || own === 'keep') continue;
      // A resource's own share may be 0; `restore` leaves at least 1, and so does health (0 is dead).
      const least = own === undefined || r === 'health' ? 1 : 0;
      stats.set(entity, r, Math.max(least, Math.round(v.max * (own ?? config.respawn.restore))));
    }
    setState(instance, entity, { dead: false, inCombat: false });
    lastHit.delete(entity);
    const map = (config.respawn.map ?? world.config.startMap) as MapId;
    const x = config.respawn.x ?? world.config.startPosition.x;
    const y = config.respawn.y ?? world.config.startPosition.y;
    const floor = config.respawn.map === undefined ? world.config.startPosition.floor : config.respawn.floor;
    instance.requestTransfer(entity, { map, x, y, floor });
    instance.events.emit(Respawned, { entity });
  };

  ctx.guard((instance, entity, intent) => {
    if (!stateOf(instance, entity).dead) return undefined;
    return config.deadMayUse.some((p) => intent.startsWith(p)) ? undefined : 'dead';
  });

  ctx.intent(TargetIntent, (instance, entity, { entity: target }) => {
    if (!instance.entities.has(entity, Attacker)) return reject('cannot_attack');
    if (target !== null && !canAttack(entity, target as EntityId)) return reject('not_attackable');
    instance.entities.set(entity, Target, { entity: target as EntityId | null });
    return OK;
  });

  // Swings: every tick, attackers whose timer is ready hit a target in range (and in sight when ranged).
  ctx.system(
    defineSystem({
      id: 'combat:swing',
      after: ['core:movement'],
      run: (instance) => {
        for (const id of instance.entities.with(Attacker, Target)) {
          const target = instance.entities.get(id, Target)?.entity as EntityId | null | undefined;
          const attacker = instance.entities.get(id, Attacker);
          if (target === null || target === undefined || attacker === undefined) continue;
          if (!instance.entities.exists(target) || !canAttack(id, target)) {
            instance.entities.set(id, Target, { entity: null });
            continue;
          }
          if (instance.tick < attacker.ready) continue;
          const a = instance.entities.get(id, Position);
          const t = instance.entities.get(target, Position);
          const range = attacker.range ?? config.range;
          if (a === undefined || t === undefined || a.floor !== t.floor || distance(a, t) > range) continue;
          if (range > 1 && !instance.canSee(a, t)) continue;
          const amount = config.damage({
            attacker: id,
            target,
            attack: stats.has(id) ? stats.value(id, 'attack') : 0,
            defense: stats.value(target, 'defense'),
            rng: world.rng,
          });
          instance.entities.set(id, Attacker, {
            ...attacker,
            ready: instance.tick + world.ticksFor(attacker.swingMs ?? config.swingMs),
          });
          const done = damage(id, target, amount);
          instance.events.emit(Hit, { attacker: id, target, damage: done, ranged: range > 1 });
        }
      },
    }),
  );

  // Out of combat after a quiet while.
  ctx.system(
    defineSystem({
      id: 'combat:state',
      every: Math.max(1, world.ticksFor(500)),
      run: (instance) => {
        for (const id of instance.entities.with(CombatState)) {
          const s = stateOf(instance, id);
          if (s.inCombat && !inCombat(id)) setState(instance, id, { inCombat: false });
        }
      },
    }),
  );

  if (!config.regenInCombat) stats.blockRegen((e, r) => r === 'health' && inCombat(e));

  ctx.onPlayerEnter((_instance, entity) => arm(entity));
  ctx.onPlayerLeave((_instance, entity) => {
    lastHit.delete(entity);
    threats.delete(entity);
    for (const table of threats.values()) table.delete(entity);
  });

  return {
    config,
    arm,
    setTarget,
    target: (entity) => {
      const t = world.instanceOf(entity)?.entities.get(entity, Target)?.entity;
      return t === null || t === undefined ? null : (t as EntityId);
    },
    canAttack,
    pvpRule: (rule) => {
      pvp = rule;
    },
    addRule: (rule) => {
      rules.push(rule);
    },
    damage,
    isDead,
    inCombat,
    threat,
    clearThreat: (entity) => {
      threats.delete(entity);
    },
  };
});
