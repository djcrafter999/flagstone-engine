import { type CombatApi, Died } from '@flagstone-engine/combat/shared';
import type { GuildsApi } from '@flagstone-engine/guilds/shared';
import type { InventoryApi } from '@flagstone-engine/inventory/shared';
import type { PartiesApi } from '@flagstone-engine/parties/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, OK, PlayerControlled, Position, reject } from '@flagstone-engine/sim';
import {
  AnswerIntent,
  ChallengeIntent,
  DuelChallenged,
  DuelEnded,
  DuelStarted,
  PlayerKilled,
  type PvpApi,
  type PvpMode,
  type PvpResult,
  PvpStatus,
  pvpModule,
  YieldIntent,
} from './shared.ts';

interface Duel {
  readonly a: EntityId;
  readonly b: EntityId;
  readonly until: number;
}

const RANK: Record<PvpMode, number> = { off: 0, duel: 1, on: 2 };
const fail = (code: string): PvpResult => ({ ok: false, code });

/** The pvp module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const pvp = defineServer(pvpModule, (ctx): PvpApi => {
  const { config, world } = ctx;
  const combat: CombatApi = ctx.use('combat');
  const parties: PartiesApi | undefined = ctx.has('parties') ? ctx.use('parties') : undefined;
  const guilds: GuildsApi | undefined = ctx.has('guilds') ? ctx.use('guilds') : undefined;
  const inventory: InventoryApi | undefined = ctx.has('inventory') ? ctx.use('inventory') : undefined;
  const zones = ctx.placed('pvp_zone');
  const duels = new Map<EntityId, Duel>();
  /** Challenged player -> challenger -> tick it expires. */
  const challenges = new Map<EntityId, Map<EntityId, number>>();

  const nameOf = (e: EntityId): string => ctx.players().find((p) => p.entity === e)?.name ?? '?';
  const isPlayer = (e: EntityId): boolean => world.instanceOf(e)?.entities.has(e, PlayerControlled) === true;

  const modeAt = (entity: EntityId): PvpMode => {
    const instance = world.instanceOf(entity);
    const pos = instance?.entities.get(entity, Position);
    if (instance === undefined || pos === undefined) return 'off';
    // The last zone placed on the map that holds the tile wins.
    for (let i = zones.length - 1; i >= 0; i--) {
      const z = zones[i];
      if (z === undefined || z.mapId !== instance.mapId) continue;
      const { x, y } = z.entity;
      if (pos.x >= x && pos.y >= y && pos.x < x + z.props.width && pos.y < y + z.props.height) return z.props.mode;
    }
    return config.maps[instance.mapId] ?? config.mode;
  };
  const distance = (a: EntityId, b: EntityId): number => {
    const instance = world.instanceOf(a);
    if (instance === undefined || world.instanceOf(b) !== instance) return Number.POSITIVE_INFINITY;
    const p = instance.entities.get(a, Position);
    const q = instance.entities.get(b, Position);
    if (p === undefined || q === undefined || p.floor !== q.floor) return Number.POSITIVE_INFINITY;
    return Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y));
  };

  const dueling = (a: EntityId, b: EntityId): boolean => duels.get(a)?.b === b || duels.get(a)?.a === b;
  /** The stricter of the two players' places decides. */
  const allowed = (a: EntityId, t: EntityId): boolean => {
    const ma = modeAt(a);
    const mt = modeAt(t);
    const mode = RANK[ma] < RANK[mt] ? ma : mt;
    if (mode === 'off') return false;
    if (dueling(a, t)) return true;
    if (mode !== 'on') return false;
    if (config.protectParty && parties?.together(a, t) === true) return false;
    if (config.protectGuild && guilds?.together(a, t) === true) return false;
    return true;
  };
  combat.pvpRule(allowed);

  const status = (player: EntityId): void => {
    const instance = world.instanceOf(player);
    if (instance === undefined || !instance.entities.exists(player)) return;
    const d = duels.get(player);
    const next = { mode: modeAt(player), duel: d === undefined ? null : d.a === player ? d.b : d.a };
    const now = instance.entities.get(player, PvpStatus);
    if (now?.mode !== next.mode || now.duel !== next.duel) instance.entities.set(player, PvpStatus, next);
  };

  const endDuel = (
    d: Duel,
    winner: EntityId | null,
    reason: 'death' | 'yield' | 'distance' | 'time' | 'left',
  ): void => {
    duels.delete(d.a);
    duels.delete(d.b);
    for (const p of [d.a, d.b]) {
      // Stop fighting each other: targets set during the duel are no longer allowed.
      if (combat.target(p) === d.a || combat.target(p) === d.b) combat.setTarget(p, null);
      status(p);
    }
    world.instanceOf(d.a)?.events.emit(DuelEnded, { a: d.a, b: d.b, winner, reason });
  };

  const challenge = (from: EntityId, to: EntityId): PvpResult => {
    if (from === to || !isPlayer(to)) return fail('not_a_player');
    if (duels.has(from) || duels.has(to)) return fail('busy');
    if (modeAt(from) === 'off' || modeAt(to) === 'off') return fail('no_pvp_here');
    if (distance(from, to) > config.duel.range) return fail('too_far');
    if (challenges.get(from)?.has(to)) return answer(from, to, true);
    const pending = challenges.get(to) ?? new Map<EntityId, number>();
    pending.set(from, world.tick + world.ticksFor(config.duel.requestMs));
    challenges.set(to, pending);
    ctx.notify(DuelChallenged, { from, name: nameOf(from), to }, [to]);
    return OK;
  };

  const answer = (player: EntityId, from: EntityId, accept: boolean): PvpResult => {
    const until = challenges.get(player)?.get(from);
    if (until === undefined || until < world.tick) return fail('no_challenge');
    challenges.get(player)?.delete(from);
    if (!accept) return OK;
    if (duels.has(from) || duels.has(player)) return fail('busy');
    if (modeAt(from) === 'off' || modeAt(player) === 'off') return fail('no_pvp_here');
    if (distance(from, player) > config.duel.range * 2) return fail('too_far');
    const d: Duel = { a: from, b: player, until: world.tick + world.ticksFor(config.duel.maxMs) };
    duels.set(from, d);
    duels.set(player, d);
    status(from);
    status(player);
    world.instanceOf(from)?.events.emit(DuelStarted, { a: from, b: player });
    return OK;
  };

  const yieldDuel = (player: EntityId): PvpResult => {
    const d = duels.get(player);
    if (d === undefined) return fail('not_dueling');
    endDuel(d, d.a === player ? d.b : d.a, 'yield');
    return OK;
  };

  const result = (r: PvpResult) => (r.ok ? OK : reject(r.code));
  ctx.intent(ChallengeIntent, (_i, entity, { entity: to }) => result(challenge(entity, to as EntityId)));
  ctx.intent(AnswerIntent, (_i, entity, { entity: from, accept }) => result(answer(entity, from as EntityId, accept)));
  ctx.intent(YieldIntent, (_i, entity) => result(yieldDuel(entity)));

  ctx.on(Died, (instance, d) => {
    const victim = d.entity as EntityId;
    if (!isPlayer(victim)) return;
    const duel = duels.get(victim);
    if (duel !== undefined) {
      endDuel(duel, duel.a === victim ? duel.b : duel.a, 'death');
      return;
    }
    const killer = d.killer === null ? undefined : (d.killer as EntityId);
    if (killer === undefined || killer === victim || !isPlayer(killer)) return;
    let dropped = 0;
    if (inventory !== undefined && config.dropCurrency > 0) {
      dropped = Math.floor(inventory.currency(victim) * config.dropCurrency);
      if (dropped > 0 && inventory.addCurrency(victim, -dropped))
        inventory.spawnGround(
          instance,
          { x: d.x, y: d.y, floor: d.floor },
          inventory.config.currency.item ?? null,
          dropped,
          [nameOf(killer)],
        );
      else dropped = 0;
    }
    instance.events.emit(PlayerKilled, { killer, victim, dropped });
  });

  ctx.onPlayerEnter((_instance, entity) => status(entity));
  ctx.onPlayerLeave((_instance, entity) => {
    const d = duels.get(entity);
    if (d !== undefined) endDuel(d, null, 'left');
    challenges.delete(entity);
    for (const pending of challenges.values()) pending.delete(entity);
  });

  // Keeps each player's mode current, ends duels that drifted apart or ran out, forgets old challenges.
  ctx.system(
    defineSystem({
      id: 'pvp:status',
      every: world.ticksFor(250),
      run: (instance) => {
        for (const p of instance.entities.with(PlayerControlled)) status(p);
        for (const [p, d] of duels) {
          if (p !== d.a || world.instanceOf(p) !== instance) continue;
          if (world.tick >= d.until) endDuel(d, null, 'time');
          else if (distance(d.a, d.b) > config.duel.range * 2) endDuel(d, null, 'distance');
        }
        for (const [to, pending] of challenges) {
          if (world.instanceOf(to) !== instance) continue;
          for (const [from, until] of pending) if (until < world.tick) pending.delete(from);
          if (pending.size === 0) challenges.delete(to);
        }
      },
    }),
  );

  ctx.command({
    name: 'pvp:mode',
    role: 'moderator',
    usage: '<player>',
    description: 'Shows the PvP mode where a player stands, and their duel.',
    run: ([who = '']) => {
      const p = ctx.findPlayer(who)?.entity;
      if (p === undefined) return { ok: false, output: `No player '${who}' in the world.` };
      const d = duels.get(p);
      const duel = d === undefined ? '' : `; dueling ${nameOf(d.a === p ? d.b : d.a)}`;
      return { ok: true, output: `${who}: ${modeAt(p)}${duel}` };
    },
  });

  return {
    config,
    modeAt,
    allowed,
    duelOf: (p) => {
      const d = duels.get(p);
      return d === undefined ? undefined : d.a === p ? d.b : d.a;
    },
    challenge,
    answer,
    yieldDuel,
  };
});
