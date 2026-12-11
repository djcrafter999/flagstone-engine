import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import { defineSystem, type MapInstance, Name, OK, PlayerControlled, Position, reject } from '@flagstone-engine/sim';
import {
  type Audience,
  type ChannelDef,
  type ChatApi,
  type ChatFilter,
  ChatLine,
  chatModule,
  SayIntent,
} from './shared.ts';

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The chat module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const chat = defineServer(chatModule, (ctx): ChatApi => {
  const { config, world } = ctx;
  const channels = new Map<string, ChannelDef>();
  const filters: ChatFilter[] = [];
  /** Ticks of each sender's recent lines, for the flood limit. */
  const recent = new Map<EntityId, number[]>();
  /** Mutes by lower-case account name: the world tick they end at. */
  const mutes = new Map<string, number>();
  const msPerTick = 1000 / world.tickRate;
  const floodTicks = world.ticksFor(config.flood.perMs);

  // Mutes survive restarts as milliseconds left, in the module store.
  for (const key of ctx.store.keys('mute:')) {
    const left = ctx.store.get(key);
    if (typeof left === 'number' && left > 0) mutes.set(key.slice(5), world.tick + world.ticksFor(left));
  }
  const saveMutes = (): void => {
    for (const key of ctx.store.keys('mute:')) if (!mutes.has(key.slice(5))) ctx.store.delete(key);
    for (const [name, until] of mutes) ctx.store.set(`mute:${name}`, Math.max(0, (until - world.tick) * msPerTick));
  };
  const accountOf = (name: string): string => (ctx.findPlayer(name)?.account ?? name).toLowerCase();
  const leftMs = (account: string): number => {
    const until = mutes.get(account);
    return until === undefined ? 0 : Math.max(0, (until - world.tick) * msPerTick);
  };
  const playerOf = (entity: EntityId) => ctx.players().find((p) => p.entity === entity);
  const nameOf = (instance: MapInstance, entity: EntityId): string =>
    instance.entities.get(entity, Name)?.name ?? playerOf(entity)?.name ?? `#${entity}`;

  const send = (
    line: { channel: string; from: string; entity: EntityId | null; text: string; to?: string },
    to: Audience,
  ): void => {
    if (typeof to === 'object' && 'reject' in to) return;
    ctx.notify(ChatLine, line, to);
  };

  const builtIn: ChatFilter | undefined =
    config.blockedWords.length === 0
      ? undefined
      : (() => {
          const re = new RegExp(`\\b(${config.blockedWords.map(escapeRegExp).join('|')})\\b`, 'gi');
          return (text: string) => text.replace(re, (w) => '*'.repeat(w.length));
        })();

  const addChannel = (def: ChannelDef): void => {
    if (!/^[a-z][a-z0-9_:-]*$/.test(def.id)) throw new Error(`chat: bad channel ID '${def.id}'.`);
    if (channels.has(def.id)) throw new Error(`chat: channel '${def.id}' already exists.`);
    channels.set(def.id, def);
  };

  addChannel({
    id: 'local',
    label: 'Local',
    audience: (instance, sender) => {
      const pos = instance.entities.get(sender, Position);
      if (pos === undefined) return [sender];
      const r = config.localRange;
      return instance.index
        .inArea(pos.floor, pos.x - r, pos.y - r, pos.x + r, pos.y + r)
        .filter((id) => instance.entities.has(id, PlayerControlled));
    },
  });
  if (config.global) addChannel({ id: 'global', label: 'Global', audience: () => 'all' });
  if (config.whisper)
    addChannel({
      id: 'whisper',
      label: 'Whisper',
      audience: (_instance, sender, to) => {
        const target = to === undefined ? undefined : ctx.findPlayer(to);
        if (target === undefined || !target.online) return { reject: 'no_such_player' };
        return target.entity === sender ? [sender] : [sender, target.entity];
      },
    });
  addChannel({ id: 'system', label: 'System', writable: false, audience: () => ({ reject: 'read_only' }) });

  const say: ChatApi['say'] = (instance, sender, channelId, raw, to) => {
    const channel = channels.get(channelId);
    if (channel === undefined) return reject('no_such_channel');
    if (channel.writable === false) return reject('read_only');
    const player = playerOf(sender);
    if (player !== undefined && leftMs(player.account.toLowerCase()) > 0) return reject('muted');
    let text: string | null = raw.trim();
    if (text === '') return reject('empty');
    if (text.length > config.maxLength) return reject('too_long');
    const times = (recent.get(sender) ?? []).filter((t) => t > world.tick - floodTicks);
    if (times.length >= config.flood.messages) return reject('flood');
    for (const f of builtIn === undefined ? filters : [builtIn, ...filters]) {
      text = f(text, sender, channelId);
      if (text === null) return reject('filtered');
    }
    const audience = channel.audience(instance, sender, to);
    if (typeof audience === 'object' && 'reject' in audience) return reject(audience.reject);
    times.push(world.tick);
    recent.set(sender, times);
    const target = channelId === 'whisper' && to !== undefined ? (ctx.findPlayer(to)?.name ?? to) : undefined;
    send(
      {
        channel: channelId,
        from: nameOf(instance, sender),
        entity: sender,
        text,
        ...(target === undefined ? {} : { to: target }),
      },
      audience,
    );
    ctx.log(`[${channelId}] ${nameOf(instance, sender)}${target === undefined ? '' : ` -> ${target}`}: ${text}`);
    return OK;
  };

  ctx.intent(SayIntent, (instance, entity, { channel, text, to }) => say(instance, entity, channel, text, to));

  ctx.onPlayerLeave((_instance, entity) => {
    recent.delete(entity);
  });

  // Ends mutes and saves the time left every few seconds (once per world tick).
  let lastTick = -1;
  const saveEvery = world.ticksFor(5000);
  ctx.system(
    defineSystem({
      id: 'chat:mutes',
      run: () => {
        if (world.tick === lastTick) return;
        lastTick = world.tick;
        let changed = false;
        for (const [name, until] of mutes)
          if (until <= world.tick) {
            mutes.delete(name);
            changed = true;
          }
        if (changed || (mutes.size > 0 && world.tick % saveEvery === 0)) saveMutes();
      },
    }),
  );

  const api: ChatApi = {
    config,
    channel: addChannel,
    channels: () => [...channels.values()],
    say,
    system: (text, to) => send({ channel: 'system', from: '', entity: null, text }, to),
    mute: (name, ms) => {
      mutes.set(accountOf(name), world.tick + world.ticksFor(ms));
      saveMutes();
    },
    unmute: (name) => {
      const had = mutes.delete(accountOf(name));
      saveMutes();
      return had;
    },
    muted: (name) => leftMs(accountOf(name)),
    filter: (f) => {
      filters.push(f);
    },
  };

  ctx.command({
    name: 'chat:mute',
    role: 'moderator',
    usage: '<player> <minutes> [reason...]',
    description: 'Keeps an account from chatting for a while.',
    run: ([who = '', minutes = '', ...reason]) => {
      const m = Number(minutes);
      if (who === '' || !(m > 0)) return { ok: false, output: 'Usage: chat:mute <player> <minutes> [reason...]' };
      api.mute(who, m * 60_000);
      const p = ctx.findPlayer(who);
      if (p !== undefined)
        api.system(`You are muted for ${m} minute(s)${reason.length > 0 ? `: ${reason.join(' ')}` : ''}.`, [p.entity]);
      return { ok: true, output: `Muted ${who} for ${m} minute(s).` };
    },
  });
  ctx.command({
    name: 'chat:unmute',
    role: 'moderator',
    usage: '<player>',
    description: 'Lifts a mute.',
    run: ([who = '']) =>
      api.unmute(who) ? { ok: true, output: `Unmuted ${who}.` } : { ok: false, output: `${who} is not muted.` },
  });
  ctx.command({
    name: 'chat:announce',
    role: 'admin',
    usage: '<text...>',
    description: 'Sends a system line to every player.',
    run: (words) => {
      if (words.length === 0) return { ok: false, output: 'Usage: chat:announce <text...>' };
      api.system(words.join(' '), 'all');
      return { ok: true, output: 'Announced.' };
    },
  });

  return api;
});
