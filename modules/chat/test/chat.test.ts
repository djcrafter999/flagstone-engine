import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { chat } from '../src/server.ts';

// 30 tiles wide: (1,1) and (28,1) are out of local range of each other.
const ROOM = [
  '################################',
  '#..............................#',
  '################################',
];
const ADMIN = { accountId: null, name: 'console', role: 'admin' } as const;

async function game(config: Record<string, unknown> = {}) {
  const world = await startGame(
    asciiGame(ROOM, { config: { modules: [[chat, { localRange: 8, ...config }]], server: { lingerMs: 0 } } }),
  );
  return { world, api: world.server.modules.use('chat') };
}

describe('chat module', () => {
  it('delivers local lines in range, global lines to all, whispers to two', async () => {
    const { world } = await game();
    const [ada, bob, cyd] = await world.bots('ada', 'bob', 'cyd');
    if (ada === undefined || bob === undefined || cyd === undefined) throw new Error('bots');
    await cyd.moveTo(28, 1);
    expect(await ada.say('hello')).toEqual({ ok: true });
    expect(await ada.say('everyone', 'global')).toEqual({ ok: true });
    expect(await ada.say('psst', 'whisper', 'cyd')).toEqual({ ok: true });
    expect(await ada.say('?', 'whisper', 'nobody')).toEqual({ ok: false, code: 'no_such_player' });
    await world.advance({ ticks: 1 });
    expect(bob.heard()).toEqual([
      { channel: 'local', from: 'ada', text: 'hello' },
      { channel: 'global', from: 'ada', text: 'everyone' },
    ]);
    expect(cyd.heard()).toEqual([
      { channel: 'global', from: 'ada', text: 'everyone' },
      { channel: 'whisper', from: 'ada', text: 'psst', to: 'cyd' },
    ]);
    expect(ada.heard().map((l) => l.text)).toEqual(['hello', 'everyone', 'psst']);
    world.close();
  });

  it('enforces length, flood, filters and read-only channels', async () => {
    const { world, api } = await game({ maxLength: 10, flood: { messages: 3, perMs: 2000 }, blockedWords: ['darn'] });
    const ada = await world.bot('ada');
    expect(await ada.say('x'.repeat(11))).toMatchObject({ code: 'too_long' });
    expect(await ada.say('   ')).toMatchObject({ code: 'empty' });
    expect(await ada.say('hi', 'system')).toMatchObject({ code: 'read_only' });
    expect(await ada.say('hi', 'trade')).toMatchObject({ code: 'no_such_channel' });
    api.filter((text) => (text.includes('spam') ? null : text));
    expect(await ada.say('Darn it')).toEqual({ ok: true });
    expect(await ada.say('spam')).toMatchObject({ code: 'filtered' });
    expect(await ada.say('two')).toEqual({ ok: true });
    expect(await ada.say('three')).toEqual({ ok: true });
    expect(await ada.say('four')).toMatchObject({ code: 'flood' });
    await world.advance({ seconds: 2 });
    expect(await ada.say('five')).toEqual({ ok: true });
    expect(ada.heard().map((l) => l.text)).toEqual(['**** it', 'two', 'three', 'five']);
    world.close();
  });

  it('lets other modules add channels', async () => {
    const { world, api } = await game();
    const [ada, bob] = await world.bots('ada', 'bob');
    if (ada === undefined || bob === undefined) throw new Error('bots');
    api.channel({ id: 'party', label: 'Party', audience: (_i, sender) => [sender] });
    expect(await ada.say('just me', 'party')).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(ada.heard()).toEqual([{ channel: 'party', from: 'ada', text: 'just me' }]);
    expect(bob.heard()).toEqual([]);
    world.close();
  });

  it('mutes through commands, keeps mutes over a restart, and unmutes when time is up', async () => {
    const { world } = await game();
    const ada = await world.bot('ada');
    expect(world.server.runCommand('chat:mute ada 1 spamming', ADMIN)).toMatchObject({ ok: true });
    await world.advance({ ticks: 1 });
    expect(ada.heard().at(-1)).toMatchObject({ channel: 'system', text: 'You are muted for 1 minute(s): spamming.' });
    expect(await ada.say('hi')).toMatchObject({ code: 'muted' });
    expect(await ada.command('chat:mute ada 5')).toMatchObject({ ok: false });
    await world.advance({ seconds: 20 });
    world.restart();
    const again = await world.bot('ada');
    expect(world.server.modules.use('chat').muted('ada')).toBeGreaterThan(30_000);
    expect(await again.say('hi')).toMatchObject({ code: 'muted' });
    await world.advance({ seconds: 45 });
    expect(await again.say('hi')).toEqual({ ok: true });
    expect(world.server.runCommand('chat:announce Server restarts soon', ADMIN)).toMatchObject({ ok: true });
    await world.advance({ ticks: 1 });
    expect(again.heard().at(-1)).toEqual({ channel: 'system', from: '', text: 'Server restarts soon' });
    world.close();
  });

  it('runs slash commands through the shared command registry', async () => {
    const { world } = await game();
    const ada = await world.bot('ada');
    const help = await ada.command('/help');
    expect(help.ok).toBe(true);
    expect(help.output).not.toContain('chat:mute');
    world.close();
  });
});
