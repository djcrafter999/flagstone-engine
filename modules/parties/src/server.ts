import type { ChatApi } from '@flagstone-engine/chat/shared';
import type { NpcApi } from '@flagstone-engine/npc/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, OK, PlayerControlled, Position, reject } from '@flagstone-engine/sim';
import type { StatsApi } from '@flagstone-engine/stats/shared';
import {
  AnswerIntent,
  InviteIntent,
  KickIntent,
  LeaveIntent,
  type PartiesApi,
  PartyFrame,
  PartyInvited,
  PartyJoined,
  PartyLeft,
  type PartyResult,
  type PartyView,
  PromoteIntent,
  partiesModule,
} from './shared.ts';

interface Party {
  readonly id: number;
  /** Leader first. */
  members: EntityId[];
  /** Next round-robin loot turn. */
  turn: number;
}

const fail = (code: string): PartyResult => ({ ok: false, code });

/** The parties module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const parties = defineServer(partiesModule, (ctx): PartiesApi => {
  const { config, world } = ctx;
  const stats: StatsApi | undefined = ctx.has('stats') ? ctx.use('stats') : undefined;
  const chat: ChatApi | undefined = ctx.has('chat') ? ctx.use('chat') : undefined;
  const npc: NpcApi | undefined = ctx.has('npc') ? ctx.use('npc') : undefined;
  const byPlayer = new Map<EntityId, Party>();
  /** Invited player -> inviting player -> tick it expires. */
  const invites = new Map<EntityId, Map<EntityId, number>>();
  let nextId = 1;

  const nameOf = (e: EntityId): string => ctx.players().find((p) => p.entity === e)?.name ?? '?';
  const isPlayer = (e: EntityId): boolean => ctx.players().some((p) => p.entity === e);

  /** Every player's name; made once for all the frames of a pass. */
  const namesNow = (): ReadonlyMap<EntityId, string> => new Map(ctx.players().map((p) => [p.entity, p.name]));

  const view = (party: Party, self: EntityId, names: ReadonlyMap<EntityId, string>): PartyView => {
    const here = world.instanceOf(self);
    return {
      id: party.id,
      leader: party.members[0] ?? self,
      loot: config.loot,
      members: party.members.map((m) => {
        const hp = stats?.resource(m, 'health');
        return {
          entity: m,
          name: names.get(m) ?? '?',
          level: stats?.level(m) ?? 1,
          health: hp?.current ?? 0,
          maxHealth: hp?.max ?? 0,
          near: world.instanceOf(m) === here,
        };
      }),
    };
  };
  const show = (player: EntityId, names = namesNow()): void => {
    const instance = world.instanceOf(player);
    if (instance === undefined || !instance.entities.exists(player)) return;
    const party = byPlayer.get(player);
    const next = party === undefined ? null : view(party, player, names);
    if (JSON.stringify(instance.entities.get(player, PartyFrame) ?? null) !== JSON.stringify(next))
      instance.entities.set(player, PartyFrame, next);
  };
  const showAll = (party: Party): void => {
    const names = namesNow();
    for (const m of party.members) show(m, names);
  };
  const emit = (party: Party, entity: EntityId, reason: 'left' | 'kicked' | 'logout' | null): void => {
    const instance = world.instanceOf(entity) ?? world.instanceOf(party.members[0] ?? entity);
    if (reason === null) instance?.events.emit(PartyJoined, { party: party.id, entity });
    else instance?.events.emit(PartyLeft, { party: party.id, entity, reason });
  };

  const remove = (player: EntityId, reason: 'left' | 'kicked' | 'logout'): void => {
    const party = byPlayer.get(player);
    if (party === undefined) return;
    byPlayer.delete(player);
    party.members = party.members.filter((m) => m !== player);
    emit(party, player, reason);
    show(player);
    // A party of one is no party.
    if (party.members.length === 1) {
      const last = party.members[0];
      if (last !== undefined) {
        byPlayer.delete(last);
        emit(party, last, 'left');
        show(last);
      }
      party.members = [];
    }
    showAll(party);
  };

  const invite = (from: EntityId, to: EntityId): PartyResult => {
    if (from === to || !isPlayer(to)) return fail('not_a_player');
    if (byPlayer.has(to)) return fail('in_party');
    const party = byPlayer.get(from);
    if (party !== undefined && party.members[0] !== from) return fail('not_leader');
    if (party !== undefined && party.members.length >= config.maxSize) return fail('party_full');
    const pending = invites.get(to) ?? new Map<EntityId, number>();
    pending.set(from, world.tick + world.ticksFor(config.inviteMs));
    invites.set(to, pending);
    ctx.notify(PartyInvited, { from, name: nameOf(from), to }, [to]);
    return OK;
  };

  const answer = (player: EntityId, from: EntityId, accept: boolean): PartyResult => {
    const pending = invites.get(player);
    const until = pending?.get(from);
    if (until === undefined || until < world.tick) return fail('no_invite');
    pending?.delete(from);
    if (!accept) return OK;
    if (byPlayer.has(player)) return fail('in_party');
    if (!isPlayer(from)) return fail('not_a_player');
    let party = byPlayer.get(from);
    if (party !== undefined && party.members[0] !== from) return fail('not_leader');
    if (party === undefined) {
      party = { id: nextId++, members: [from], turn: 0 };
      byPlayer.set(from, party);
      emit(party, from, null);
    }
    if (party.members.length >= config.maxSize) return fail('party_full');
    party.members.push(player);
    byPlayer.set(player, party);
    invites.delete(player);
    emit(party, player, null);
    showAll(party);
    return OK;
  };

  const kick = (leader: EntityId, member: EntityId): PartyResult => {
    const party = byPlayer.get(leader);
    if (party === undefined) return fail('not_in_party');
    if (party.members[0] !== leader) return fail('not_leader');
    if (member === leader || !party.members.includes(member)) return fail('not_a_member');
    remove(member, 'kicked');
    return OK;
  };

  const promote = (leader: EntityId, member: EntityId): PartyResult => {
    const party = byPlayer.get(leader);
    if (party === undefined) return fail('not_in_party');
    if (party.members[0] !== leader) return fail('not_leader');
    if (!party.members.includes(member)) return fail('not_a_member');
    party.members = [member, ...party.members.filter((m) => m !== member)];
    showAll(party);
    return OK;
  };

  const result = (r: PartyResult) => (r.ok ? OK : reject(r.code));
  ctx.intent(InviteIntent, (_i, entity, { name }) => {
    const to = ctx.findPlayer(name)?.entity;
    return to === undefined ? reject('not_a_player') : result(invite(entity, to));
  });
  ctx.intent(AnswerIntent, (_i, entity, { entity: from, accept }) => result(answer(entity, from as EntityId, accept)));
  ctx.intent(LeaveIntent, (_i, entity) => {
    if (!byPlayer.has(entity)) return reject('not_in_party');
    remove(entity, 'left');
    return OK;
  });
  ctx.intent(KickIntent, (_i, entity, { entity: member }) => result(kick(entity, member as EntityId)));
  ctx.intent(PromoteIntent, (_i, entity, { entity: member }) => result(promote(entity, member as EntityId)));

  ctx.onPlayerLeave((_instance, entity) => {
    remove(entity, 'logout');
    invites.delete(entity);
    for (const pending of invites.values()) pending.delete(entity);
  });

  // Kills: members near the kill share the XP and the loot.
  npc?.rewards(({ instance, at, players, xp }) => {
    const out = new Map<EntityId, number>();
    const owners = new Set<EntityId>();
    const handled = new Set<Party>();
    for (const p of players) {
      const party = byPlayer.get(p);
      if (party === undefined) {
        out.set(p, (out.get(p) ?? 0) + xp);
        owners.add(p);
        continue;
      }
      if (handled.has(party)) continue;
      handled.add(party);
      const near = party.members.filter((m) => {
        if (players.includes(m)) return true;
        const pos = world.instanceOf(m) === instance ? instance.entities.get(m, Position) : undefined;
        return (
          pos !== undefined &&
          pos.floor === at.floor &&
          Math.max(Math.abs(pos.x - at.x), Math.abs(pos.y - at.y)) <= config.shareRange
        );
      });
      const share = xp <= 0 ? 0 : config.xp === 'full' ? xp : Math.max(1, Math.floor(xp / near.length));
      for (const m of near) out.set(m, (out.get(m) ?? 0) + share);
      if (config.loot === 'ffa') for (const m of near) owners.add(m);
      else {
        const m = near[party.turn % near.length];
        party.turn++;
        if (m !== undefined) owners.add(m);
      }
    }
    return { xp: [...out], owners: [...owners] };
  });

  chat?.channel({
    id: 'parties:party',
    label: 'Party',
    audience: (_instance, sender) => {
      const party = byPlayer.get(sender);
      return party === undefined ? { reject: 'not_in_party' } : [...party.members];
    },
  });

  // Keeps the member frames current (health, level, who is on your map); forgets old invitations.
  ctx.system(
    defineSystem({
      id: 'parties:frames',
      every: world.ticksFor(500),
      run: (instance) => {
        // By who is here, so that the work does not grow with parties in other copies.
        const here = instance.entities.with(PlayerControlled).filter((p) => byPlayer.has(p));
        const names = here.length > 0 ? namesNow() : undefined;
        for (const p of here) show(p, names);
        for (const [to, pending] of invites) {
          if (world.instanceOf(to) !== instance) continue;
          for (const [from, until] of pending) if (until < world.tick) pending.delete(from);
          if (pending.size === 0) invites.delete(to);
        }
      },
    }),
  );

  ctx.command({
    name: 'parties:show',
    role: 'moderator',
    usage: '',
    description: 'Lists the parties and their members (leader first).',
    run: () => {
      const seen = new Set<Party>();
      const lines: string[] = [];
      for (const party of byPlayer.values()) {
        if (seen.has(party)) continue;
        seen.add(party);
        lines.push(`#${party.id}: ${party.members.map(nameOf).join(', ')}`);
      }
      return { ok: true, output: lines.length === 0 ? 'No parties.' : lines.join('\n') };
    },
  });

  return {
    config,
    partyOf: (p) => byPlayer.get(p)?.id,
    members: (p) => [...(byPlayer.get(p)?.members ?? [p])],
    leader: (p) => byPlayer.get(p)?.members[0],
    together: (a, b) => {
      const party = byPlayer.get(a);
      return party !== undefined && party === byPlayer.get(b);
    },
    invite,
    answer,
    leave: (p) => remove(p, 'left'),
    kick,
    promote,
  };
});
