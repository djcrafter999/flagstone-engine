import { type CombatApi, Died, Hit } from '@flagstone-engine/combat/shared';
import type { NpcApi } from '@flagstone-engine/npc/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import {
  defineSystem,
  lineBetween,
  type MapInstance,
  Movement,
  OK,
  PlayerControlled,
  Position,
  reject,
  Sprite,
} from '@flagstone-engine/sim';
import { LeveledUp, type StatsApi } from '@flagstone-engine/stats/shared';
import {
  type ActiveStatusValue,
  CastInterrupted,
  Casting,
  CastStarted,
  type Effect,
  HotbarIntent,
  KnownSkills,
  SavedStatuses,
  type Skill,
  SkillLanded,
  SkillLearned,
  type SkillResult,
  type SkillsApi,
  type SkillTarget,
  SkillUsed,
  StatusApplied,
  StatusEnded,
  Statuses,
  shapeTiles,
  skillsModule,
  type Tile,
  UseIntent,
} from './shared.ts';

const fail = (code: string): SkillResult => ({ ok: false, code });
const distance = (a: Tile, b: Tile): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

/** Where a use lands: a tile, and the entity when one was targeted. */
interface Aim {
  readonly x: number;
  readonly y: number;
  readonly entity: EntityId | null;
}
interface Cast {
  readonly skill: string;
  readonly target: SkillTarget;
  readonly at: Tile;
  readonly endTick: number;
  readonly learned: boolean;
}
interface Projectile {
  readonly caster: EntityId;
  readonly skill: string;
  /** The tiles to fly through; re-aimed each tile while following a target. */
  path: readonly Tile[];
  /** Tiles of `path` already reached. */
  reached: number;
  /** An entity-targeted projectile follows its target, for at most `stepsLeft` more tiles. */
  readonly target: EntityId | null;
  stepsLeft: number;
  readonly stepTicks: number;
  readonly speedMs: number;
}

/** The tiles a line flies through from `from` to `to`, in flight order, `to` included. */
function flight(from: Tile, to: Tile): Tile[] {
  const between = lineBetween(from, to);
  const first = between[0];
  // lineBetween walks from the lexicographically smaller end: turn it round when it started at `to`.
  if (first !== undefined && distance(first, from) > 1) between.reverse();
  return [...between, { x: to.x, y: to.y }];
}

/** The skills module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const skills = defineServer(skillsModule, (ctx): SkillsApi => {
  const { config, world } = ctx;
  const content = ctx.content('skills');
  const statusDefs = ctx.content('statuses');
  const stats: StatsApi = ctx.use('stats');
  const combat: CombatApi = ctx.use('combat');
  const npc: NpcApi | undefined = ctx.has('npc') ? ctx.use('npc') : undefined;
  const msPerTick = 1000 / world.tickRate;

  /** Ticks each skill is ready again at, by caster; `''` is the global cooldown. */
  const ready = new Map<EntityId, Map<string, number>>();
  const casts = new Map<EntityId, Cast>();
  const projectiles = new Map<EntityId, Projectile>();

  const posOf = (instance: MapInstance, e: EntityId) => instance.entities.get(e, Position);
  const cooldownTicks = (caster: EntityId, skill: string): number => {
    const r = ready.get(caster);
    return Math.max(0, (r?.get(skill) ?? 0) - world.tick, (r?.get('') ?? 0) - world.tick);
  };

  // --- statuses -------------------------------------------------------------

  const statusList = (instance: MapInstance, e: EntityId): ActiveStatusValue[] => [
    ...(instance.entities.get(e, Statuses)?.list ?? []),
  ];
  const setStatuses = (instance: MapInstance, e: EntityId, list: ActiveStatusValue[]): void =>
    instance.entities.set(e, Statuses, { list });
  const applyModifiers = (e: EntityId, id: string, stacks: number): void => {
    stats.removeModifiers(e, `skills:${id}`);
    for (const m of statusDefs.get(id)?.modifiers ?? [])
      if (stacks > 0)
        stats.addModifier(e, { source: `skills:${id}`, target: m.target, add: m.add * stacks, mul: m.mul * stacks });
  };
  const prevented = (e: EntityId, what: 'move' | 'cast'): boolean => {
    const instance = world.instanceOf(e);
    if (instance === undefined) return false;
    return statusList(instance, e).some((s) => statusDefs.get(s.id)?.prevents.includes(what) === true);
  };

  const applyStatus = (
    e: EntityId,
    id: string,
    source: EntityId | null = null,
    leftMs?: number,
    stacks = 1,
  ): number => {
    const def = statusDefs.get(id);
    const instance = world.instanceOf(e);
    if (def === undefined || instance === undefined || !stats.has(e) || combat.isDead(e)) return 0;
    const list = statusList(instance, e);
    const i = list.findIndex((s) => s.id === id);
    const until = world.tick + world.ticksFor(leftMs ?? def.durationMs);
    const every = def.periodic === undefined ? 0 : world.ticksFor(def.periodic.everyMs);
    const old = list[i];
    let next: ActiveStatusValue;
    if (old === undefined)
      next = {
        id,
        stacks: Math.min(stacks, def.maxStacks),
        until,
        next: world.tick + every,
        source,
        leftMs: leftMs ?? def.durationMs,
      };
    else if (def.stacking === 'ignore') return old.stacks;
    else
      next = {
        ...old,
        stacks: def.stacking === 'stack' ? Math.min(def.maxStacks, old.stacks + 1) : old.stacks,
        until,
        source: source ?? old.source,
        leftMs: def.durationMs,
      };
    if (i < 0) list.push(next);
    else list[i] = next;
    setStatuses(instance, e, list);
    applyModifiers(e, id, next.stacks);
    if (def.prevents.includes('move')) {
      const mov = instance.entities.get(e, Movement);
      if (mov !== undefined && mov.path.length > 0) instance.entities.set(e, Movement, { ...mov, path: [] });
    }
    instance.events.emit(StatusApplied, { entity: e, status: id, stacks: next.stacks, source });
    return next.stacks;
  };

  const removeStatus = (e: EntityId, id: string): void => {
    const instance = world.instanceOf(e);
    if (instance === undefined) return;
    const list = statusList(instance, e);
    const left = list.filter((s) => s.id !== id);
    if (left.length === list.length) return;
    setStatuses(instance, e, left);
    applyModifiers(e, id, 0);
    instance.events.emit(StatusEnded, { entity: e, status: id });
  };

  // --- aiming ---------------------------------------------------------------

  const affected = (caster: EntityId, e: EntityId, skill: Skill): boolean => {
    if (!stats.has(e) || combat.isDead(e)) return false;
    if (skill.affects === 'all') return true;
    if (skill.affects === 'enemies') return combat.canAttack(caster, e);
    return e === caster || !combat.canAttack(caster, e);
  };

  const aim = (instance: MapInstance, caster: EntityId, skill: Skill, target: SkillTarget): Aim | SkillResult => {
    const me = posOf(instance, caster);
    if (me === undefined) return fail('no_target');
    if (skill.targeting === 'self') return { x: me.x, y: me.y, entity: caster };
    let point: Tile;
    let entity: EntityId | null = null;
    if (target !== null && 'entity' in target) {
      const p = posOf(instance, target.entity);
      if (p === undefined || p.floor !== me.floor) return fail('no_target');
      point = p;
      entity = target.entity;
    } else if (target !== null) point = { x: target.x, y: target.y };
    else return fail('no_target');
    if (skill.targeting === 'entity') {
      if (entity === null) return fail('no_target');
      if (!affected(caster, entity, skill)) return fail('bad_target');
    }
    if (!instance.grid.inBounds(point.x, point.y)) return fail('bad_target');
    if (skill.targeting !== 'direction') {
      if (distance(me, point) > skill.range) return fail('out_of_range');
      if (skill.needsSight && distance(me, point) > 1 && !instance.canSee(me, point)) return fail('no_sight');
    }
    return { x: point.x, y: point.y, entity };
  };

  const affordable = (caster: EntityId, skill: Skill): boolean =>
    Object.entries(skill.cost).every(([r, n]) => (stats.resource(caster, r)?.current ?? 0) >= n);

  /** The last problem logged for each skill's `requires` script. */
  const logged = new Map<string, string>();
  /**
   * Asks the skill's `requires` script; returns its refusal code, or undefined
   * when the skill may go off. A script that throws or answers with anything
   * but a code refuses (logged when the problem is new): a broken check never charges.
   */
  const refusal = (instance: MapInstance, caster: EntityId, id: string, skill: Skill, at: Aim): string | undefined => {
    if (skill.requires === undefined) return undefined;
    let problem: string;
    try {
      const code = ctx.runScript(skill.requires, instance, {
        caster,
        skill: id,
        x: at.x,
        y: at.y,
        floor: posOf(instance, caster)?.floor ?? 0,
        target: at.entity,
      });
      if (code === undefined || code === null) return undefined;
      if (typeof code === 'string' && code !== '') return code;
      problem = `returned ${code === '' ? 'an empty string' : `a ${typeof code}`}; return nothing to allow the skill, or a refusal code`;
    } catch (error) {
      problem = `threw: ${error instanceof Error ? error.message : String(error)}`;
    }
    const line = `Skill '${id}' was refused: its requires script '${skill.requires}' ${problem}.`;
    if (logged.get(id) !== line) {
      logged.set(id, line);
      ctx.log(line);
    }
    return 'requires_failed';
  };

  // --- effects --------------------------------------------------------------

  const amountOf = (caster: EntityId | null, e: { scale: number; stat?: string | undefined }, base: number): number =>
    base + (caster === null || e.scale === 0 ? 0 : e.scale * stats.value(caster, e.stat ?? config.powerStat));

  const hurt = (
    instance: MapInstance,
    caster: EntityId | null,
    target: EntityId,
    amount: number,
    skill: string | null,
  ): void => {
    const dmg = config.damage({
      caster,
      target,
      amount,
      skill,
      defense: stats.value(target, 'defense'),
      rng: world.rng,
    });
    const done = combat.damage(caster, target, dmg);
    instance.events.emit(Hit, { attacker: caster ?? target, target, damage: done, ranged: true });
  };

  const perEntity = (
    instance: MapInstance,
    caster: EntityId,
    skillId: string,
    effect: Effect,
    target: EntityId,
  ): void => {
    if ('damage' in effect) hurt(instance, caster, target, amountOf(caster, effect, effect.damage), skillId);
    else if ('heal' in effect) stats.heal(target, Math.round(amountOf(caster, effect, effect.heal)));
    else if ('status' in effect) {
      if (effect.chance >= 1 || world.rng.next() < effect.chance) applyStatus(target, effect.status, caster);
    } else if ('removeStatus' in effect) removeStatus(target, effect.removeStatus);
  };

  /** The tiles a shape reaches on the map: in bounds, not walls, and in sight of where it starts. */
  const reach = (instance: MapInstance, skill: Skill, origin: Tile, center: Tile, floor: number): Tile[] => {
    const from = skill.shape.type === 'line' || skill.shape.type === 'cone' ? origin : center;
    return shapeTiles(skill.shape, origin, center).filter(
      (t) =>
        instance.grid.inBounds(t.x, t.y) &&
        !instance.grid.blocksMove(t.x, t.y, floor) &&
        (distance(from, t) <= 1 || instance.canSee({ ...from, floor }, t)),
    );
  };

  /** The skill's shape lands at `center`: per-entity effects on everyone it may affect there, then the once-only ones. */
  const land = (
    instance: MapInstance,
    caster: EntityId,
    skillId: string,
    origin: Tile,
    center: Aim,
    floor: number,
  ): void => {
    const skill = content.get(skillId);
    if (skill === undefined) return;
    const tiles = reach(instance, skill, origin, center, floor);
    const targets: EntityId[] = [];
    if (skill.shape.type === 'single' && center.entity !== null) {
      if (instance.entities.exists(center.entity) && affected(caster, center.entity, skill))
        targets.push(center.entity);
    } else
      for (const t of tiles)
        for (const e of instance.index.at(t.x, t.y, floor)) {
          const p = posOf(instance, e);
          if (p?.x === t.x && p.y === t.y && !targets.includes(e) && affected(caster, e, skill)) targets.push(e);
        }
    for (const effect of skill.effects) for (const t of targets) perEntity(instance, caster, skillId, effect, t);
    for (const effect of skill.effects) {
      if ('teleport' in effect) {
        const me = posOf(instance, caster);
        if (me !== undefined && instance.isFree(center.x, center.y, floor, caster)) {
          instance.entities.set(caster, Position, { ...me, x: center.x, y: center.y });
          const mov = instance.entities.get(caster, Movement);
          if (mov !== undefined) instance.entities.set(caster, Movement, { ...mov, path: [], step: null });
        }
      } else if ('summon' in effect) {
        for (let i = 0; i < effect.count; i++) npc?.spawn(instance, effect.summon, { x: center.x, y: center.y, floor });
      } else if ('script' in effect)
        ctx.runScript(effect.script, instance, { caster, skill: skillId, x: center.x, y: center.y, floor, targets });
    }
    instance.events.emit(SkillLanded, { caster, skill: skillId, floor, tiles, targets });
  };

  /** Pays, starts the cooldowns and sends the effect on its way. */
  const fire = (instance: MapInstance, caster: EntityId, skillId: string, skill: Skill, at: Aim): void => {
    for (const [r, n] of Object.entries(skill.cost)) if (n > 0) stats.change(caster, r, -n);
    const r = ready.get(caster) ?? new Map<string, number>();
    r.set(skillId, world.tick + world.ticksFor(skill.cooldownMs));
    r.set('', world.tick + world.ticksFor(config.globalCooldownMs));
    ready.set(caster, r);
    const me = posOf(instance, caster);
    if (me === undefined) return;
    instance.events.emit(SkillUsed, {
      caster,
      skill: skillId,
      x: at.x,
      y: at.y,
      floor: me.floor,
      cooldownMs: skill.cooldownMs,
      globalMs: config.globalCooldownMs,
    });
    if (skill.projectile === undefined || (at.x === me.x && at.y === me.y)) {
      land(instance, caster, skillId, me, at, me.floor);
      return;
    }
    const p = skill.projectile;
    const path = flight(me, at);
    const stepTicks = world.ticksFor(p.speedMs);
    const id = instance.spawnTransient((path.length + 2) * p.speedMs);
    instance.entities.set(id, Position, { x: me.x, y: me.y, floor: me.floor, facing: me.facing });
    instance.entities.set(id, Sprite, { spriteId: p.sprite, animation: p.animation });
    instance.entities.set(id, Movement, { speedMs: p.speedMs, path: [], step: null });
    projectiles.set(id, {
      caster,
      skill: skillId,
      path,
      reached: 0,
      stepTicks,
      speedMs: p.speedMs,
      target: at.entity,
      stepsLeft: path.length + 4,
    });
    flyOn(instance, id);
  };

  /**
   * Moves a projectile on: on reaching a tile it hits the first entity there
   * it may affect; it lands before a wall, or at the end of its path.
   */
  const flyOn = (instance: MapInstance, id: EntityId): void => {
    const p = projectiles.get(id);
    const pos = posOf(instance, id);
    const mov = instance.entities.get(id, Movement);
    if (p === undefined || pos === undefined || mov === undefined || mov.step !== null) return;
    const skill = content.get(p.skill);
    const done = (entity: EntityId | null): void => {
      projectiles.delete(id);
      instance.entities.destroy(id);
      land(instance, p.caster, p.skill, pos, { x: pos.x, y: pos.y, entity }, pos.floor);
    };
    if (skill === undefined) {
      projectiles.delete(id);
      instance.entities.destroy(id);
      return;
    }
    if (p.reached > 0) {
      const hit = instance.index
        .at(pos.x, pos.y, pos.floor)
        .find(
          (e) =>
            e !== p.caster &&
            e !== id &&
            posOf(instance, e)?.x === pos.x &&
            posOf(instance, e)?.y === pos.y &&
            affected(p.caster, e, skill),
        );
      if (hit !== undefined) {
        done(hit);
        return;
      }
    }
    // Following a target that moved: aim again from here at where it is now.
    const t = p.target === null ? undefined : posOf(instance, p.target);
    if (t !== undefined && t.floor === pos.floor && p.stepsLeft > 0) {
      const last = p.path[p.path.length - 1];
      if (last === undefined || last.x !== t.x || last.y !== t.y) {
        p.path = t.x === pos.x && t.y === pos.y ? [] : flight(pos, t);
        p.reached = 0;
      }
    }
    const next = p.path[p.reached];
    p.stepsLeft--;
    if (next === undefined || instance.grid.blocksMove(next.x, next.y, pos.floor)) {
      done(null);
      return;
    }
    instance.entities.set(id, Movement, {
      ...mov,
      step: { from: { x: pos.x, y: pos.y }, to: next, startTick: world.tick, ticks: p.stepTicks },
    });
    p.reached++;
  };

  // --- using ----------------------------------------------------------------

  const knows = (e: EntityId, skill: string): boolean =>
    world.instanceOf(e)?.entities.get(e, KnownSkills)?.skills.includes(skill) ?? false;

  const use: SkillsApi['use'] = (caster, skillId, target, options = {}) => {
    const skill = content.get(skillId);
    const instance = world.instanceOf(caster);
    if (skill === undefined) return fail('unknown_skill');
    if (instance === undefined) return fail('no_target');
    if (combat.isDead(caster)) return fail('dead');
    if ((options.learned ?? true) && !knows(caster, skillId)) return fail('not_known');
    if (casts.has(caster)) return fail('casting');
    if (prevented(caster, 'cast')) return fail('prevented');
    if (cooldownTicks(caster, skillId) > 0) return fail('cooldown');
    if (!affordable(caster, skill)) return fail('cost');
    const at = aim(instance, caster, skill, target);
    if ('ok' in at) return at;
    const refused = refusal(instance, caster, skillId, skill, at);
    if (refused !== undefined) return fail(refused);
    if (skill.castMs > 0) {
      const me = posOf(instance, caster);
      const mov = instance.entities.get(caster, Movement);
      if (mov !== undefined && (mov.step !== null || mov.path.length > 0))
        instance.entities.set(caster, Movement, { ...mov, path: [] });
      const ticks = world.ticksFor(skill.castMs);
      casts.set(caster, {
        skill: skillId,
        target: target ?? null,
        at: me ?? { x: 0, y: 0 },
        endTick: world.tick + ticks,
        learned: options.learned ?? true,
      });
      instance.entities.set(caster, Casting, { skill: skillId, startTick: world.tick, ticks, ms: skill.castMs });
      instance.events.emit(CastStarted, { caster, skill: skillId, ms: skill.castMs });
      return OK;
    }
    fire(instance, caster, skillId, skill, at);
    return OK;
  };

  const interrupt = (instance: MapInstance, caster: EntityId, reason: string): void => {
    const c = casts.get(caster);
    if (c === undefined) return;
    casts.delete(caster);
    if (instance.entities.exists(caster)) instance.entities.set(caster, Casting, null);
    instance.events.emit(CastInterrupted, { caster, skill: c.skill, reason });
  };

  ctx.system(
    defineSystem({
      id: 'skills:casts',
      after: ['core:movement'],
      run: (instance) => {
        for (const [caster, c] of casts) {
          if (!instance.entities.exists(caster)) continue;
          const me = posOf(instance, caster);
          const mov = instance.entities.get(caster, Movement);
          if (me === undefined || me.x !== c.at.x || me.y !== c.at.y || (mov?.step ?? null) !== null) {
            interrupt(instance, caster, 'moved');
            continue;
          }
          if (combat.isDead(caster)) {
            interrupt(instance, caster, 'dead');
            continue;
          }
          if (prevented(caster, 'cast')) {
            interrupt(instance, caster, 'prevented');
            continue;
          }
          if (world.tick < c.endTick) continue;
          const skill = content.get(c.skill);
          const at = skill === undefined ? fail('unknown_skill') : aim(instance, caster, skill, c.target);
          if (skill === undefined || 'ok' in at) {
            interrupt(instance, caster, 'ok' in at && !at.ok ? at.code : 'unknown_skill');
            continue;
          }
          if (!affordable(caster, skill)) {
            interrupt(instance, caster, 'cost');
            continue;
          }
          const refused = refusal(instance, caster, c.skill, skill, at);
          if (refused !== undefined) {
            interrupt(instance, caster, refused);
            continue;
          }
          casts.delete(caster);
          instance.entities.set(caster, Casting, null);
          fire(instance, caster, c.skill, skill, at);
        }
        for (const id of [...projectiles.keys()]) if (instance.entities.exists(id)) flyOn(instance, id);
      },
    }),
  );

  // Statuses: periodic effects, expiry, and the time left clients show.
  const second = Math.max(1, world.ticksFor(1000));
  ctx.system(
    defineSystem({
      id: 'skills:statuses',
      before: ['core:movement'],
      run: (instance) => {
        for (const e of instance.entities.with(Statuses)) {
          const list = statusList(instance, e);
          if (list.length === 0) continue;
          let changed = false;
          const keep: ActiveStatusValue[] = [];
          for (const s of list) {
            const def = statusDefs.get(s.id);
            if (def === undefined || s.until <= world.tick) {
              applyModifiers(e, s.id, 0);
              instance.events.emit(StatusEnded, { entity: e, status: s.id });
              changed = true;
              continue;
            }
            let next = s;
            if (def.periodic !== undefined && s.next <= world.tick) {
              const every = world.ticksFor(def.periodic.everyMs);
              next = { ...next, next: s.next + every };
              changed = true;
              if (def.periodic.damage > 0)
                hurt(instance, s.source as EntityId | null, e, def.periodic.damage * s.stacks, null);
              if (def.periodic.heal > 0) stats.heal(e, def.periodic.heal * s.stacks);
            }
            if (world.tick % second === 0) {
              next = { ...next, leftMs: Math.round((s.until - world.tick) * msPerTick) };
              changed = true;
            }
            keep.push(next);
          }
          if (!instance.entities.exists(e) || combat.isDead(e)) continue; // a periodic hit can kill (death clears them)
          if (changed) setStatuses(instance, e, keep);
          if (keep.some((s) => statusDefs.get(s.id)?.prevents.includes('move') === true)) {
            const mov = instance.entities.get(e, Movement);
            if (mov !== undefined && mov.path.length > 0) instance.entities.set(e, Movement, { ...mov, path: [] });
          }
          if (world.tick % second === 0 && instance.entities.has(e, PlayerControlled)) save(instance, e);
        }
      },
    }),
  );
  const save = (instance: MapInstance, e: EntityId): void => {
    const list = statusList(instance, e)
      .filter((s) => statusDefs.get(s.id)?.persist === true && s.until > world.tick)
      .map((s) => ({ id: s.id, stacks: s.stacks, leftMs: Math.round((s.until - world.tick) * msPerTick) }));
    const before = instance.entities.get(e, SavedStatuses);
    if (before === undefined && list.length === 0) return;
    instance.entities.set(e, SavedStatuses, { list });
  };

  ctx.guard((instance, entity, intent) => {
    if ((intent === 'core:step' || intent === 'core:moveTo') && prevented(entity, 'move')) return 'prevented';
    return undefined;
  });

  // Death ends statuses and casts.
  ctx.on(Died, (instance, { entity }) => {
    const e = entity as EntityId;
    interrupt(instance, e, 'dead');
    for (const s of statusList(instance, e)) removeStatus(e, s.id);
  });

  // --- learning -------------------------------------------------------------

  const learn = (e: EntityId, skillId: string): boolean => {
    const instance = world.instanceOf(e);
    if (instance === undefined || !content.has(skillId)) return false;
    const k = instance.entities.get(e, KnownSkills) ?? { skills: [], hotbar: [] };
    if (k.skills.includes(skillId)) return false;
    const hotbar = Array.from({ length: config.hotbarSize }, (_, i) => k.hotbar[i] ?? null);
    const free = hotbar.indexOf(null);
    if (free >= 0) hotbar[free] = skillId;
    instance.entities.set(e, KnownSkills, { skills: [...k.skills, skillId], hotbar });
    instance.events.emit(SkillLearned, { entity: e, skill: skillId });
    return true;
  };
  const autoLearn = (e: EntityId, level = stats.level(e)): void => {
    for (const [id, s] of content) if (s.learnAtLevel !== undefined && s.learnAtLevel <= level) learn(e, id);
  };

  ctx.onPlayerEnter((instance, e) => {
    if (!instance.entities.has(e, KnownSkills)) {
      instance.entities.set(e, KnownSkills, {
        skills: [],
        hotbar: Array.from({ length: config.hotbarSize }, () => null),
      });
      for (const id of config.startingSkills) learn(e, id);
    }
    autoLearn(e);
    for (const s of instance.entities.get(e, SavedStatuses)?.list ?? []) applyStatus(e, s.id, null, s.leftMs, s.stacks);
  });
  ctx.onPlayerLeave((instance, e) => {
    save(instance, e);
    casts.delete(e);
    ready.delete(e);
  });
  // The event comes before stats saves the new level, so the level is taken from it.
  ctx.on(LeveledUp, (_instance, { entity, level }) => autoLearn(entity as EntityId, level));

  ctx.intent(UseIntent, (_instance, entity, { skill, entity: target, x, y }) => {
    const t: SkillTarget =
      target !== undefined ? { entity: target as EntityId } : x !== undefined && y !== undefined ? { x, y } : null;
    const r = use(entity, skill, t);
    return r.ok ? OK : reject(r.code);
  });
  ctx.intent(HotbarIntent, (instance, entity, { slot, skill }) => {
    const k = instance.entities.get(entity, KnownSkills);
    if (k === undefined || slot >= config.hotbarSize) return reject('bad_slot');
    if (skill !== null && !k.skills.includes(skill)) return reject('not_known');
    const hotbar = Array.from({ length: config.hotbarSize }, (_, i) =>
      k.hotbar[i] === skill ? null : (k.hotbar[i] ?? null),
    );
    hotbar[slot] = skill;
    instance.entities.set(entity, KnownSkills, { ...k, hotbar });
    return OK;
  });

  const api: SkillsApi = {
    config,
    skill: (id) => content.get(id),
    learn,
    forget: (e, skillId) => {
      const instance = world.instanceOf(e);
      const k = instance?.entities.get(e, KnownSkills);
      if (instance === undefined || k === undefined) return;
      instance.entities.set(e, KnownSkills, {
        skills: k.skills.filter((s) => s !== skillId),
        hotbar: k.hotbar.map((s) => (s === skillId ? null : s)),
      });
    },
    knows,
    known: (e) => world.instanceOf(e)?.entities.get(e, KnownSkills)?.skills ?? [],
    use,
    cooldown: (caster, skillId) => Math.round(cooldownTicks(caster, skillId) * msPerTick),
    applyStatus: (e, id, source = null) => applyStatus(e, id, source),
    removeStatus,
    statuses: (e) => {
      const instance = world.instanceOf(e);
      if (instance === undefined) return [];
      return statusList(instance, e).map((s) => ({
        id: s.id,
        stacks: s.stacks,
        leftMs: Math.max(0, Math.round((s.until - world.tick) * msPerTick)),
      }));
    },
    prevented,
  };

  const player = (name: string): EntityId | undefined => ctx.findPlayer(name)?.entity;
  ctx.command({
    name: 'skills:learn',
    role: 'admin',
    usage: '<player> <skill>',
    description: 'Teaches a character a skill.',
    run: ([who = '', id = '']) => {
      const e = player(who);
      if (e === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      return learn(e, id)
        ? { ok: true, output: `${who} learned ${id}.` }
        : { ok: false, output: `Could not teach '${id}': unknown skill, or already known.` };
    },
  });
  ctx.command({
    name: 'skills:show',
    role: 'moderator',
    usage: '<player>',
    description: "Lists a character's skills and statuses.",
    run: ([who = '']) => {
      const e = player(who);
      if (e === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const st = api.statuses(e).map((s) => `${s.id} x${s.stacks} (${Math.ceil(s.leftMs / 1000)} s)`);
      return {
        ok: true,
        output: `skills: ${api.known(e).join(', ') || '(none)'}\nstatuses: ${st.join(', ') || '(none)'}`,
      };
    },
  });
  ctx.command({
    name: 'skills:status',
    role: 'admin',
    usage: '<player> <status>',
    description: 'Applies a status effect to a character.',
    run: ([who = '', id = '']) => {
      const e = player(who);
      if (e === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const n = applyStatus(e, id);
      return n > 0 ? { ok: true, output: `${id} x${n} on ${who}.` } : { ok: false, output: `Unknown status '${id}'.` };
    },
  });

  return api;
});
