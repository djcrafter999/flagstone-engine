import type { ChatApi } from '@flagstone-engine/chat/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { OK, reject } from '@flagstone-engine/sim';
import {
  AnswerIntent,
  CreateIntent,
  DisbandIntent,
  GuildChanged,
  GuildInvited,
  type GuildRecord,
  GuildRecordSchema,
  type GuildResult,
  type GuildsApi,
  guildsModule,
  InviteIntent,
  KickIntent,
  LeaveIntent,
  Membership,
  MotdIntent,
  type Permission,
  Roster,
  SetRankIntent,
} from './shared.ts';

const fail = (code: string): GuildResult => ({ ok: false, code });
const lower = (s: string): string => s.toLowerCase();

/** The guilds module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const guilds = defineServer(guildsModule, (ctx): GuildsApi => {
  const { config, world, store } = ctx;
  const chat: ChatApi | undefined = ctx.has('chat') ? ctx.use('chat') : undefined;
  const ranks = config.ranks;
  const rankIndex = (id: string): number => ranks.findIndex((r) => r.id === id);
  const lowest = ranks[ranks.length - 1]?.id ?? 'member';
  const highest = ranks[0]?.id ?? 'leader';

  /** Guilds by ID, read once from the store and written through. */
  const records = new Map<string, GuildRecord>();
  /** Lowercase character name -> guild ID. */
  const memberOf = new Map<string, string>();
  for (const key of store.keys('guild:')) {
    const parsed = GuildRecordSchema.safeParse(store.get(key));
    if (!parsed.success) {
      ctx.log(`Skipped a guild record that does not parse: ${key}.`);
      continue;
    }
    records.set(parsed.data.id, parsed.data);
    for (const m of Object.keys(parsed.data.members)) memberOf.set(lower(m), parsed.data.id);
  }
  /** Invited player -> guild ID -> { tick it expires, who asked }. */
  const invites = new Map<EntityId, Map<string, number>>();

  const nameOf = (e: EntityId): string | undefined => ctx.players().find((p) => p.entity === e)?.name;
  const online = (charName: string): EntityId | undefined => ctx.findPlayer(charName)?.entity;
  const memberKey = (g: GuildRecord, charName: string): string | undefined =>
    Object.keys(g.members).find((m) => lower(m) === lower(charName));
  const recordOf = (player: EntityId): { g: GuildRecord; me: string; rank: string } | undefined => {
    const me = nameOf(player);
    const id = me === undefined ? undefined : memberOf.get(lower(me));
    const g = id === undefined ? undefined : records.get(id);
    const key = g === undefined || me === undefined ? undefined : memberKey(g, me);
    const rank = key === undefined ? undefined : g?.members[key];
    return g === undefined || key === undefined || rank === undefined ? undefined : { g, me: key, rank };
  };
  const can = (player: EntityId, permission: Permission): boolean => {
    const r = recordOf(player);
    return r !== undefined && (ranks[rankIndex(r.rank)]?.can.includes(permission) ?? false);
  };

  /** Sets a player's membership and roster components from the records. */
  const refresh = (player: EntityId): void => {
    const instance = world.instanceOf(player);
    if (instance === undefined || !instance.entities.exists(player)) return;
    const r = recordOf(player);
    const member = r === undefined ? null : { guild: r.g.id, name: r.g.name, rank: r.rank };
    if (JSON.stringify(instance.entities.get(player, Membership) ?? null) !== JSON.stringify(member))
      instance.entities.set(player, Membership, member);
    const roster =
      r === undefined
        ? null
        : {
            name: r.g.name,
            motd: r.g.motd,
            rank: r.rank,
            ranks: ranks.map((k) => ({ id: k.id, name: k.name, can: [...k.can] })),
            members: Object.entries(r.g.members)
              .map(([name, rank]) => ({ name, rank, online: online(name) !== undefined }))
              .sort((a, b) => rankIndex(a.rank) - rankIndex(b.rank) || a.name.localeCompare(b.name)),
          };
    if (JSON.stringify(instance.entities.get(player, Roster) ?? null) !== JSON.stringify(roster))
      instance.entities.set(player, Roster, roster);
  };
  const refreshGuild = (g: GuildRecord, also: readonly EntityId[] = []): void => {
    for (const m of Object.keys(g.members)) {
      const e = online(m);
      if (e !== undefined) refresh(e);
    }
    for (const e of also) refresh(e);
  };
  const changed = (g: GuildRecord, what: string, member: string | null): void => {
    const anyone = Object.keys(g.members)
      .map(online)
      .find((e) => e !== undefined);
    const instance = anyone === undefined ? world.instances.list()[0] : world.instanceOf(anyone);
    instance?.events.emit(GuildChanged, { guild: g.id, what, member });
  };
  const write = (g: GuildRecord): void => {
    records.set(g.id, g);
    store.set(`guild:${g.id}`, g);
  };

  const create = (player: EntityId, raw: string): GuildResult => {
    const me = nameOf(player);
    if (me === undefined) return fail('not_a_player');
    if (recordOf(player) !== undefined) return fail('in_guild');
    const name = raw.trim().replace(/\s+/g, ' ');
    if (
      name.length < config.nameLength.min ||
      name.length > config.nameLength.max ||
      !/^[\p{L}\p{N} '_-]+$/u.test(name)
    )
      return fail('bad_name');
    if ([...records.values()].some((g) => lower(g.name) === lower(name))) return fail('name_taken');
    const next = typeof store.get('next') === 'number' ? (store.get('next') as number) : 1;
    store.set('next', next + 1);
    const g: GuildRecord = { id: String(next), name, motd: '', members: { [me]: highest } };
    write(g);
    memberOf.set(lower(me), g.id);
    refresh(player);
    changed(g, 'created', me);
    return OK;
  };

  const invite = (player: EntityId, to: EntityId): GuildResult => {
    const r = recordOf(player);
    const them = nameOf(to);
    if (r === undefined) return fail('not_in_guild');
    if (!can(player, 'invite')) return fail('not_allowed');
    if (them === undefined || to === player) return fail('not_a_player');
    if (memberOf.has(lower(them))) return fail('in_guild');
    if (Object.keys(r.g.members).length >= config.maxMembers) return fail('guild_full');
    const pending = invites.get(to) ?? new Map<string, number>();
    pending.set(r.g.id, world.tick + world.ticksFor(config.inviteMs));
    invites.set(to, pending);
    ctx.notify(GuildInvited, { guild: r.g.id, name: r.g.name, from: r.me, to }, [to]);
    return OK;
  };

  const answer = (player: EntityId, id: string, accept: boolean): GuildResult => {
    const until = invites.get(player)?.get(id);
    const g = records.get(id);
    const me = nameOf(player);
    if (until === undefined || until < world.tick || g === undefined || me === undefined) return fail('no_invite');
    invites.get(player)?.delete(id);
    if (!accept) return OK;
    if (memberOf.has(lower(me))) return fail('in_guild');
    if (Object.keys(g.members).length >= config.maxMembers) return fail('guild_full');
    const next = { ...g, members: { ...g.members, [me]: lowest } };
    write(next);
    memberOf.set(lower(me), g.id);
    invites.delete(player);
    refreshGuild(next);
    changed(next, 'joined', me);
    return OK;
  };

  const drop = (g: GuildRecord, member: string, what: string): void => {
    const { [member]: _gone, ...members } = g.members;
    memberOf.delete(lower(member));
    const gone = online(member);
    if (Object.keys(members).length === 0) {
      records.delete(g.id);
      store.delete(`guild:${g.id}`);
      changed(g, 'disbanded', null);
      if (gone !== undefined) refresh(gone);
      return;
    }
    const next = { ...g, members };
    // The leader left: the highest-ranked member (then by name) leads.
    if (!Object.values(members).includes(highest)) {
      const heir = Object.entries(members).sort(
        ([a, ra], [b, rb]) => rankIndex(ra) - rankIndex(rb) || a.localeCompare(b),
      )[0]?.[0];
      if (heir !== undefined) next.members = { ...members, [heir]: highest };
    }
    write(next);
    refreshGuild(next, gone === undefined ? [] : [gone]);
    changed(next, what, member);
  };

  const leave = (player: EntityId): GuildResult => {
    const r = recordOf(player);
    if (r === undefined) return fail('not_in_guild');
    drop(r.g, r.me, 'left');
    return OK;
  };

  const kick = (player: EntityId, member: string): GuildResult => {
    const r = recordOf(player);
    if (r === undefined) return fail('not_in_guild');
    if (!can(player, 'kick')) return fail('not_allowed');
    const key = memberKey(r.g, member);
    const rank = key === undefined ? undefined : r.g.members[key];
    if (key === undefined || rank === undefined) return fail('not_a_member');
    if (rankIndex(rank) <= rankIndex(r.rank)) return fail('not_allowed');
    drop(r.g, key, 'kicked');
    return OK;
  };

  const setRank = (player: EntityId, member: string, rank: string): GuildResult => {
    const r = recordOf(player);
    if (r === undefined) return fail('not_in_guild');
    if (!can(player, 'promote')) return fail('not_allowed');
    const key = memberKey(r.g, member);
    const current = key === undefined ? undefined : r.g.members[key];
    const to = rankIndex(rank);
    if (key === undefined || current === undefined) return fail('not_a_member');
    if (to < 0) return fail('unknown_rank');
    const mine = rankIndex(r.rank);
    if (rankIndex(current) <= mine) return fail('not_allowed');
    const members = { ...r.g.members };
    if (to === 0 && mine === 0) {
      // Handing over the lead: the old leader takes the next rank.
      members[key] = highest;
      members[r.me] = ranks[1]?.id ?? lowest;
    } else if (to <= mine) return fail('not_allowed');
    else members[key] = rank;
    const next = { ...r.g, members };
    write(next);
    refreshGuild(next);
    changed(next, 'rank', key);
    return OK;
  };

  const motd = (player: EntityId, text: string): GuildResult => {
    const r = recordOf(player);
    if (r === undefined) return fail('not_in_guild');
    if (!can(player, 'motd')) return fail('not_allowed');
    const next = { ...r.g, motd: text.trim() };
    write(next);
    refreshGuild(next);
    changed(next, 'motd', null);
    return OK;
  };

  const disband = (player: EntityId): GuildResult => {
    const r = recordOf(player);
    if (r === undefined) return fail('not_in_guild');
    if (!can(player, 'disband')) return fail('not_allowed');
    const members = Object.keys(r.g.members);
    for (const m of members) memberOf.delete(lower(m));
    records.delete(r.g.id);
    store.delete(`guild:${r.g.id}`);
    for (const m of members) {
      const e = online(m);
      if (e !== undefined) refresh(e);
    }
    changed(r.g, 'disbanded', null);
    return OK;
  };

  const result = (r: GuildResult) => (r.ok ? OK : reject(r.code));
  ctx.intent(CreateIntent, (_i, entity, { name }) => result(create(entity, name)));
  ctx.intent(InviteIntent, (_i, entity, { name }) => {
    const to = online(name);
    return to === undefined ? reject('not_a_player') : result(invite(entity, to));
  });
  ctx.intent(AnswerIntent, (_i, entity, { guild, accept }) => result(answer(entity, guild, accept)));
  ctx.intent(LeaveIntent, (_i, entity) => result(leave(entity)));
  ctx.intent(KickIntent, (_i, entity, { name }) => result(kick(entity, name)));
  ctx.intent(SetRankIntent, (_i, entity, { name, rank }) => result(setRank(entity, name, rank)));
  ctx.intent(MotdIntent, (_i, entity, { text }) => result(motd(entity, text)));
  ctx.intent(DisbandIntent, (_i, entity) => result(disband(entity)));

  // The roster is the truth: a saved membership that no longer matches it (kicked while offline) is corrected.
  ctx.onPlayerEnter((_instance, entity) => {
    const r = recordOf(entity);
    if (r === undefined) refresh(entity);
    else refreshGuild(r.g);
  });
  ctx.onPlayerLeave((_instance, entity) => {
    invites.delete(entity);
  });

  chat?.channel({
    id: 'guilds:guild',
    label: 'Guild',
    audience: (_instance, sender) => {
      const r = recordOf(sender);
      if (r === undefined) return { reject: 'not_in_guild' };
      return Object.keys(r.g.members)
        .map(online)
        .filter((e): e is EntityId => e !== undefined);
    },
  });

  ctx.command({
    name: 'guilds:list',
    role: 'moderator',
    usage: '',
    description: 'Lists the guilds with their member counts.',
    run: () => {
      const lines = [...records.values()].map((g) => `${g.id}: ${g.name} (${Object.keys(g.members).length} members)`);
      return { ok: true, output: lines.length === 0 ? 'No guilds.' : lines.join('\n') };
    },
  });
  ctx.command({
    name: 'guilds:show',
    role: 'moderator',
    usage: '<guild id or name...>',
    description: "Lists a guild's members and ranks.",
    run: (args) => {
      const want = args.join(' ');
      const g = records.get(want) ?? [...records.values()].find((x) => lower(x.name) === lower(want));
      if (g === undefined) return { ok: false, output: `No guild '${want}'. guilds:list lists them.` };
      const lines = Object.entries(g.members)
        .sort(([a, ra], [b, rb]) => rankIndex(ra) - rankIndex(rb) || a.localeCompare(b))
        .map(([m, rank]) => `${m} (${rank})`);
      return { ok: true, output: `${g.name}: ${lines.join(', ')}` };
    },
  });

  return {
    config,
    guildOf: (player) => {
      const r = recordOf(player);
      return r === undefined ? undefined : { guild: r.g.id, name: r.g.name, rank: r.rank };
    },
    together: (a, b) => {
      const x = recordOf(a);
      return x !== undefined && x.g.id === recordOf(b)?.g.id;
    },
    guild: (id) => records.get(id),
    list: () => [...records.keys()],
    create,
    invite,
    answer,
    leave,
    kick,
    setRank,
    motd,
    disband,
    can,
  };
});
