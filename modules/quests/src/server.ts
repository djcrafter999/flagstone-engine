import type { FlagsApi } from '@flagstone-engine/flags/shared';
import { FlagChanged } from '@flagstone-engine/flags/shared';
import type { InventoryApi } from '@flagstone-engine/inventory/shared';
import { ItemAdded, ItemRemoved } from '@flagstone-engine/inventory/shared';
import { type NpcApi, NpcKilled } from '@flagstone-engine/npc/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, type MapInstance, Name, OK, PlayerControlled, Position, reject } from '@flagstone-engine/sim';
import type { StatsApi } from '@flagstone-engine/stats/shared';
import {
  AbandonIntent,
  type Objective,
  type ObjectiveView,
  objectiveNeeded,
  objectiveText,
  type Quest,
  QuestAbandoned,
  QuestCompleted,
  QuestLog,
  type QuestLogValue,
  QuestProgressed,
  QuestReady,
  type QuestResult,
  QuestStageDone,
  QuestStarted,
  type QuestState,
  type QuestsApi,
  questsModule,
} from './shared.ts';

const EMPTY: QuestLogValue = { active: {}, done: {} };
const fail = (code: string): QuestResult => ({ ok: false, code });

/** The quests module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const quests = defineServer(questsModule, (ctx): QuestsApi => {
  const { config, world } = ctx;
  const content = ctx.content('quests');
  const stats: StatsApi | undefined = ctx.has('stats') ? ctx.use('stats') : undefined;
  const inventory: InventoryApi | undefined = ctx.has('inventory') ? ctx.use('inventory') : undefined;
  const npcs: NpcApi | undefined = ctx.has('npc') ? ctx.use('npc') : undefined;
  const flags: FlagsApi | undefined = ctx.has('flags') ? ctx.use('flags') : undefined;

  const where = (entity: EntityId): MapInstance | undefined => world.instanceOf(entity);
  const logOf = (entity: EntityId): QuestLogValue | undefined => {
    const instance = where(entity);
    if (instance === undefined) return undefined;
    return instance.entities.get(entity, QuestLog) ?? EMPTY;
  };
  const setLog = (entity: EntityId, log: QuestLogValue): void => {
    where(entity)?.entities.set(entity, QuestLog, log);
  };
  const emit = <T>(entity: EntityId, fn: (instance: MapInstance) => T): T | undefined => {
    const instance = where(entity);
    return instance === undefined ? undefined : fn(instance);
  };

  /** Live count of an objective: items and flags are read now, the rest is stored. */
  const current = (entity: EntityId, o: Objective, stored: number): number => {
    if ('collect' in o) return Math.min(o.count, inventory?.count(entity, o.collect) ?? 0);
    if ('flag' in o) return Math.min(o.count, Math.max(0, flags?.get(entity, o.flag) ?? 0));
    return Math.min(objectiveNeeded(o), stored);
  };
  const stageDone = (entity: EntityId, q: Quest, stage: number, progress: readonly number[]): boolean =>
    (q.stages[stage]?.objectives ?? []).every((o, i) => current(entity, o, progress[i] ?? 0) >= objectiveNeeded(o));

  const state = (entity: EntityId, id: string): QuestState => {
    const log = logOf(entity);
    const q = content.get(id);
    if (log === undefined || q === undefined) return 'none';
    const a = log.active[id];
    if (a !== undefined)
      return a.stage >= q.stages.length - 1 && stageDone(entity, q, a.stage, a.progress) ? 'ready' : 'active';
    return (log.done[id] ?? 0) > 0 ? 'done' : 'none';
  };

  const takeCollected = (entity: EntityId, q: Quest, stage: number): void => {
    for (const o of q.stages[stage]?.objectives ?? [])
      if ('collect' in o && o.take) inventory?.take(entity, o.collect, o.count);
  };

  /**
   * Moves finished stages on (taking their items), then reports ready and,
   * for auto-complete quests, completes. Called after anything that counts.
   */
  const settle = (entity: EntityId, id: string): void => {
    const q = content.get(id);
    const log = logOf(entity);
    const a = log?.active[id];
    if (q === undefined || log === undefined || a === undefined) return;
    let { stage, progress } = a;
    let moved = false;
    while (stage < q.stages.length - 1 && stageDone(entity, q, stage, progress)) {
      takeCollected(entity, q, stage);
      emit(entity, (i) => i.events.emit(QuestStageDone, { entity, quest: id, stage }));
      stage++;
      progress = (q.stages[stage]?.objectives ?? []).map(() => 0);
      moved = true;
    }
    if (moved) setLog(entity, { ...log, active: { ...log.active, [id]: { stage, progress } } });
    const wasReady = readyBefore.get(entity)?.has(id) ?? false;
    const ready = state(entity, id) === 'ready';
    if (ready && !wasReady) {
      markReady(entity, id, true);
      emit(entity, (i) => i.events.emit(QuestReady, { entity, quest: id }));
      if (q.autoComplete) complete(entity, id);
    } else if (!ready && wasReady) markReady(entity, id, false);
  };
  /** Quests each character was last told were ready (so `ready` is reported once). */
  const readyBefore = new Map<EntityId, Set<string>>();
  const markReady = (entity: EntityId, id: string, on: boolean): void => {
    const set = readyBefore.get(entity) ?? new Set<string>();
    if (on) set.add(id);
    else set.delete(id);
    readyBefore.set(entity, set);
  };

  const canStart = (entity: EntityId, id: string): QuestResult => {
    const q = content.get(id);
    const log = logOf(entity);
    if (q === undefined) return fail('unknown_quest');
    if (log === undefined) return fail('no_entity');
    if (log.active[id] !== undefined) return fail('active');
    if ((log.done[id] ?? 0) > 0 && !q.repeatable) return fail('done');
    if (Object.keys(log.active).length >= config.maxActive) return fail('too_many');
    if (q.requires.level !== undefined && (stats?.level(entity) ?? 1) < q.requires.level) return fail('level');
    if (q.requires.quests.some((r) => (log.done[r] ?? 0) === 0)) return fail('requires');
    if (q.requires.flags.some((f) => !(flags?.is(entity, f) ?? false))) return fail('requires');
    return OK;
  };

  const start = (entity: EntityId, id: string): QuestResult => {
    const ok = canStart(entity, id);
    const q = content.get(id);
    const log = logOf(entity);
    if (!ok.ok || q === undefined || log === undefined) return ok;
    const progress = (q.stages[0]?.objectives ?? []).map(() => 0);
    setLog(entity, { ...log, active: { ...log.active, [id]: { stage: 0, progress } } });
    markReady(entity, id, false);
    emit(entity, (i) => {
      i.events.emit(QuestStarted, { entity, quest: id });
      if (q.onStart !== undefined) ctx.runScript(q.onStart, i, { entity, quest: id });
    });
    settle(entity, id);
    return OK;
  };

  const nameOf = (entity: EntityId): string | undefined =>
    ctx.players().find((p) => p.entity === entity)?.name ?? where(entity)?.entities.get(entity, Name)?.name;

  const complete = (entity: EntityId, id: string): QuestResult => {
    const q = content.get(id);
    const log = logOf(entity);
    if (q === undefined) return fail('unknown_quest');
    if (log === undefined || log.active[id] === undefined) return fail('not_active');
    if (state(entity, id) !== 'ready') return fail('not_ready');
    takeCollected(entity, q, q.stages.length - 1);
    const after = logOf(entity) ?? log;
    const { [id]: _finished, ...active } = after.active;
    setLog(entity, { active, done: { ...after.done, [id]: (after.done[id] ?? 0) + 1 } });
    markReady(entity, id, false);
    const r = q.rewards;
    if (r.xp > 0) stats?.addXp(entity, r.xp);
    if (r.currency > 0) inventory?.addCurrency(entity, r.currency);
    for (const { item, count } of r.items) {
      const left = inventory?.give(entity, item, count) ?? 0;
      const instance = where(entity);
      const pos = instance?.entities.get(entity, Position);
      const name = nameOf(entity);
      if (left > 0 && instance !== undefined && pos !== undefined)
        inventory?.spawnGround(instance, pos, item, left, name === undefined ? [] : [name]);
    }
    for (const [flag, value] of Object.entries(r.flags)) flags?.set(entity, flag, value);
    emit(entity, (i) => {
      i.events.emit(QuestCompleted, { entity, quest: id });
      if (q.onComplete !== undefined) ctx.runScript(q.onComplete, i, { entity, quest: id });
    });
    return OK;
  };

  const abandon = (entity: EntityId, id: string): QuestResult => {
    const log = logOf(entity);
    if (log === undefined || log.active[id] === undefined) return fail('not_active');
    const { [id]: _dropped, ...active } = log.active;
    setLog(entity, { ...log, active });
    markReady(entity, id, false);
    emit(entity, (i) => i.events.emit(QuestAbandoned, { entity, quest: id }));
    return OK;
  };

  const progress: QuestsApi['progress'] = (entity, kind, target, by = 1) => {
    const log = logOf(entity);
    if (log === undefined || by <= 0) return;
    for (const [id, a] of Object.entries(log.active)) {
      const q = content.get(id);
      const objectives = q?.stages[a.stage]?.objectives ?? [];
      let changed = false;
      const next = [...a.progress];
      objectives.forEach((o, i) => {
        const hit =
          (kind === 'kill' && 'kill' in o && o.kill === target) ||
          (kind === 'talk' && 'talk' in o && o.talk === target) ||
          (kind === 'custom' && 'custom' in o && o.custom === target);
        const needed = objectiveNeeded(o);
        const was = next[i] ?? 0;
        if (!hit || was >= needed) return;
        next[i] = Math.min(needed, was + by);
        changed = true;
        emit(entity, (inst) =>
          inst.events.emit(QuestProgressed, {
            entity,
            quest: id,
            stage: a.stage,
            objective: i,
            current: next[i] ?? 0,
            needed,
          }),
        );
      });
      if (!changed) continue;
      const now = logOf(entity) ?? log;
      setLog(entity, { ...now, active: { ...now.active, [id]: { stage: a.stage, progress: next } } });
      settle(entity, id);
    }
  };

  /** Settles every active quest with an objective of a kind that is read live. */
  const recheck = (entity: EntityId, kind: 'collect' | 'flag'): void => {
    const log = logOf(entity);
    if (log === undefined) return;
    for (const [id, a] of Object.entries(log.active)) {
      const objectives = content.get(id)?.stages[a.stage]?.objectives ?? [];
      if (objectives.some((o) => kind in o)) settle(entity, id);
    }
  };

  ctx.on(NpcKilled, (_instance, { npc, attackers }) => {
    for (const a of new Set(attackers)) progress(a as EntityId, 'kill', npc);
  });
  ctx.on(ItemAdded, (_instance, { entity }) => recheck(entity as EntityId, 'collect'));
  ctx.on(ItemRemoved, (_instance, { entity }) => recheck(entity as EntityId, 'collect'));
  ctx.on(FlagChanged, (_instance, { entity }) => recheck(entity as EntityId, 'flag'));

  // Reach objectives: checked for players a few times a second.
  ctx.system(
    defineSystem({
      id: 'quests:reach',
      every: world.ticksFor(config.reachCheckMs),
      run: (instance) => {
        for (const entity of instance.entities.with(PlayerControlled, QuestLog)) {
          const log = instance.entities.get(entity, QuestLog);
          const pos = instance.entities.get(entity, Position);
          if (log === undefined || pos === undefined) continue;
          for (const [id, a] of Object.entries(log.active)) {
            const objectives = content.get(id)?.stages[a.stage]?.objectives ?? [];
            const next = [...a.progress];
            let changed = false;
            objectives.forEach((o, i) => {
              if (!('reach' in o) || (next[i] ?? 0) >= 1) return;
              const r = o.reach;
              if (
                instance.map.id === r.map &&
                pos.floor === r.floor &&
                Math.abs(pos.x - r.x) <= r.radius &&
                Math.abs(pos.y - r.y) <= r.radius
              ) {
                next[i] = 1;
                changed = true;
                instance.events.emit(QuestProgressed, {
                  entity,
                  quest: id,
                  stage: a.stage,
                  objective: i,
                  current: 1,
                  needed: 1,
                });
              }
            });
            if (!changed) continue;
            const now = instance.entities.get(entity, QuestLog) ?? log;
            instance.entities.set(entity, QuestLog, {
              ...now,
              active: { ...now.active, [id]: { stage: a.stage, progress: next } },
            });
            settle(entity, id);
          }
        }
      },
    }),
  );

  ctx.intent(AbandonIntent, (_instance, entity, { quest }) => {
    const r = abandon(entity, quest);
    return r.ok ? OK : reject(r.code);
  });

  ctx.onPlayerEnter((_instance, entity) => {
    // Remember which quests are already ready, so entering does not report them again.
    const log = logOf(entity);
    for (const id of Object.keys(log?.active ?? {})) if (state(entity, id) === 'ready') markReady(entity, id, true);
  });
  ctx.onPlayerLeave((_instance, entity) => {
    readyBefore.delete(entity);
  });

  const names = {
    npc: (id: string) => npcs?.npc(id)?.name ?? id,
    item: (id: string) => inventory?.item(id)?.name ?? id,
  };
  const objectives = (entity: EntityId, id: string): ObjectiveView[] => {
    const a = logOf(entity)?.active[id];
    const q = content.get(id);
    if (a === undefined || q === undefined) return [];
    return (q.stages[a.stage]?.objectives ?? []).map((o, i) => {
      const needed = objectiveNeeded(o);
      const cur = current(entity, o, a.progress[i] ?? 0);
      return { text: objectiveText(o, names), current: cur, needed, done: cur >= needed };
    });
  };

  const api: QuestsApi = {
    config,
    quest: (id) => content.get(id),
    state,
    canStart,
    start,
    complete,
    abandon,
    progress,
    objectives,
    log: (entity) => {
      const log = logOf(entity) ?? EMPTY;
      return { active: Object.keys(log.active), done: { ...log.done } };
    },
  };

  const player = (name: string): EntityId | undefined => ctx.findPlayer(name)?.entity;
  const result = (r: QuestResult, done: string) =>
    r.ok ? { ok: true, output: done } : { ok: false, output: `Refused: ${r.code}.` };
  ctx.command({
    name: 'quests:show',
    role: 'moderator',
    usage: '<player>',
    description: "Lists a character's active and completed quests.",
    run: ([who = '']) => {
      const entity = player(who);
      if (entity === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const log = api.log(entity);
      const lines = [
        ...log.active.map(
          (id) =>
            `${id} (${state(entity, id)}): ${objectives(entity, id)
              .map((o) => `${o.text} ${o.current}/${o.needed}`)
              .join(', ')}`,
        ),
        ...Object.entries(log.done).map(([id, n]) => `${id} (done${n > 1 ? ` x${n}` : ''})`),
      ];
      return { ok: true, output: lines.length === 0 ? '(no quests)' : lines.join('\n') };
    },
  });
  ctx.command({
    name: 'quests:start',
    role: 'admin',
    usage: '<player> <quest>',
    description: 'Starts a quest for a character (prerequisites apply).',
    run: ([who = '', id = '']) => {
      const entity = player(who);
      if (entity === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      return result(start(entity, id), `Started ${id} for ${who}.`);
    },
  });
  ctx.command({
    name: 'quests:complete',
    role: 'admin',
    usage: '<player> <quest>',
    description: 'Turns in a ready quest for a character.',
    run: ([who = '', id = '']) => {
      const entity = player(who);
      if (entity === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      return result(complete(entity, id), `Completed ${id} for ${who}.`);
    },
  });
  ctx.command({
    name: 'quests:reset',
    role: 'admin',
    usage: '<player> <quest>',
    description: 'Forgets a quest for a character (active or completed).',
    run: ([who = '', id = '']) => {
      const entity = player(who);
      const log = entity === undefined ? undefined : logOf(entity);
      if (entity === undefined || log === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const { [id]: _a, ...active } = log.active;
      const { [id]: _d, ...done } = log.done;
      setLog(entity, { active, done });
      markReady(entity, id, false);
      return { ok: true, output: `Reset ${id} for ${who}.` };
    },
  });

  return api;
});
