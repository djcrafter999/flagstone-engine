import { PassThrough } from 'node:stream';
import type { EntityId } from '@flagstone-engine/schema';
import { defineModule } from '@flagstone-engine/sim';
import { asciiGame, startGame, type TestWorld } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { AdminCommands, attachConsole, defineServer, PERMANENT_BAN, parseDuration } from '../src/index.ts';

const ROOM = ['########', '#......#', '#......#', '#......#', '########'];

function promote(world: TestWorld, name: string, role: 'moderator' | 'admin'): void {
  world.tokenFor(name);
  const account = world.storage.accountByName(name);
  if (account === undefined) throw new Error('no account');
  world.storage.setRole(account.id, role);
}

describe('admin commands', () => {
  it('parses durations', () => {
    expect(parseDuration('30m')).toBe(1_800_000);
    expect(parseDuration('2h')).toBe(7_200_000);
    expect(parseDuration('7d')).toBe(604_800_000);
    expect(parseDuration('perm')).toBe(Number.POSITIVE_INFINITY);
    expect(parseDuration('soon')).toBeNull();
  });

  it('refuses commands above the role, lists only allowed ones in help, and audits every attempt', async () => {
    const world = await startGame(asciiGame(ROOM));
    promote(world, 'mod', 'moderator');
    const [player, mod] = await world.bots('alice', 'mod');
    if (player === undefined || mod === undefined) throw new Error('bots missing');
    expect(await player.command('kick mod')).toEqual({ ok: false, output: 'kick needs the moderator role.' });
    expect(await player.command('help')).toEqual({ ok: true, output: 'No commands.' });
    expect((await mod.command('/help')).output.split('\n').map((l) => l.split(' ')[0])).toEqual([
      'ban',
      'kick',
      'teleport',
      'unban',
    ]);
    expect(await mod.command('save')).toMatchObject({ ok: false });
    expect(await mod.command('frobnicate')).toEqual({ ok: false, output: "Unknown command 'frobnicate'. Try help." });
    expect(world.storage.listAudit().map((e) => [e.actor, e.command, e.ok])).toEqual([
      ['mod', 'frobnicate', false],
      ['mod', 'save', false],
      ['alice', 'kick', false],
    ]);
    world.close();
  });

  it('kicks, bans for a time or for good, unbans, and refuses to ban an equal role', async () => {
    const world = await startGame(asciiGame(ROOM), { now: () => 1_000_000 });
    promote(world, 'mod', 'moderator');
    promote(world, 'mod2', 'moderator');
    const [alice, mod] = await world.bots('alice', 'mod');
    if (alice === undefined || mod === undefined) throw new Error('bots missing');
    expect(await mod.command('kick alice spamming')).toEqual({ ok: true, output: 'Kicked alice.' });
    await alice.waitFor(() => alice.closedReason !== null);
    expect(alice.closedReason).toBe('kicked: spamming');
    expect(await mod.command('kick nobody')).toEqual({ ok: false, output: 'Nobody called nobody is online.' });

    const again = await world.bot('alice');
    expect(await mod.command('ban alice 2h cool off')).toEqual({
      ok: true,
      output: 'Banned alice until 1970-01-01T02:16:40.000Z: cool off.',
    });
    expect(again.closedReason).toBe('kicked: banned');
    expect(world.storage.accountByName('alice')).toMatchObject({
      bannedUntil: 1_000_000 + 7_200_000,
      banReason: 'cool off',
    });
    await expect(world.bot('alice')).rejects.toThrow(/bad_token|banned/);
    expect(await mod.command('ban alice griefing')).toMatchObject({
      ok: true,
      output: 'Banned alice permanently: griefing.',
    });
    expect(world.storage.accountByName('alice')?.bannedUntil).toBe(PERMANENT_BAN);
    expect(await mod.command('unban alice')).toEqual({ ok: true, output: 'Unbanned alice.' });
    expect(await mod.command('ban mod2')).toEqual({ ok: false, output: 'You cannot ban a moderator.' });
    world.close();
  });

  it('teleports on the map and across maps, and checks the target', async () => {
    const world = await startGame(asciiGame(ROOM, { maps: { cave: { rows: ['#####', '#...#', '#####'] } } }));
    promote(world, 'boss', 'admin');
    const [alice, boss] = await world.bots('alice', 'boss');
    if (alice === undefined || boss === undefined) throw new Error('bots missing');
    expect(await boss.command('teleport alice 5 3')).toMatchObject({ ok: true });
    await alice.waitFor(() => alice.self().x === 5 && alice.self().y === 3);
    expect(await boss.command('teleport alice 2 1 0 test:cave')).toMatchObject({ ok: true });
    await alice.waitFor(() => alice.mapId() === 'test:cave');
    expect(alice.self()).toMatchObject({ x: 2, y: 1 });
    expect(await boss.command('teleport alice 99 1')).toEqual({
      ok: false,
      output: '(99, 1) floor 0 is outside test:cave.',
    });
    expect(await boss.command('teleport alice 1 1 0 test:nowhere')).toEqual({
      ok: false,
      output: 'No map called test:nowhere.',
    });
    expect(await boss.command('teleport alice x y')).toEqual({
      ok: false,
      output: 'Usage: teleport <player> <x> <y> [floor] [map]',
    });
    world.close();
  });

  it('fails a teleport to a map that turns the character away or has no free tile', async () => {
    const asked: string[] = [];
    const doors = defineServer(
      defineModule({ id: 'doors', version: '1.0.0', instancePolicies: { closed: 'Nobody.', solo: 'One each.' } }),
      (ctx) => {
        ctx.instancePolicy('closed', () => null);
        ctx.instancePolicy('solo', (request) => {
          asked.push(request.reason);
          return `copy-${asked.length}`;
        });
        return {};
      },
    );
    const world = await startGame(
      asciiGame(ROOM, {
        config: { modules: [[doors, {}]] },
        maps: {
          forest: { rows: ROOM, instancePolicy: 'closed' },
          cave: { rows: ROOM, instancePolicy: 'solo' },
          wall: { rows: ['###', '###', '###'] },
        },
      }),
    );
    const alice = await world.bot('alice');
    expect(world.command('teleport alice 2 1 0 test:forest')).toEqual({
      ok: false,
      output: "test:forest has no room for alice right now: its instance policy 'closed' turned the character away.",
    });
    expect(world.command('teleport alice 1 1 0 test:wall')).toEqual({
      ok: false,
      output: 'test:wall has no free tile on floor 0.',
    });
    await world.advance({ ticks: 5 });
    expect(alice.mapId()).toBe('test:map');
    // The policy is asked once, and the character goes to the copy it named.
    expect(world.command('teleport alice 2 1 0 test:cave')).toMatchObject({ ok: true });
    await alice.waitFor(() => alice.mapId() === 'test:cave');
    expect(asked).toEqual(['portal']);
    expect(world.server.world.instanceOf(alice.self().id as EntityId)?.instanceKey).toBe('copy-1');
    world.close();
  });

  it('sets roles at once for online players, saves, and shuts down after answering', async () => {
    const world = await startGame(asciiGame(ROOM));
    promote(world, 'boss', 'admin');
    const [alice, boss] = await world.bots('alice', 'boss');
    if (alice === undefined || boss === undefined) throw new Error('bots missing');
    expect(await boss.command('setrole alice moderator')).toEqual({ ok: true, output: 'alice is now moderator.' });
    expect(await alice.command('kick boss')).toEqual({ ok: false, output: 'You cannot kick an admin.' });
    expect(await boss.command('setrole alice king')).toEqual({
      ok: false,
      output: 'Roles are player, moderator, admin.',
    });
    expect(await boss.command('save')).toEqual({ ok: true, output: 'Saved 2 record(s).' });
    const reasons: string[] = [];
    world.server.onShutdown = (reason) => {
      reasons.push(reason);
      world.server.close(reason);
    };
    expect(await boss.command('shutdown maintenance')).toEqual({ ok: true, output: 'Shutting down.' });
    expect(reasons).toEqual(['maintenance']);
    expect(alice.closedReason).toBe('kicked: maintenance');
    world.close();
  });

  it('runs console lines as the admin "console" and rejects duplicate registrations', async () => {
    const world = await startGame(asciiGame(ROOM));
    await world.bot('alice');
    const input = new PassThrough();
    const out: string[] = [];
    const detach = attachConsole(world.server, input, (t) => out.push(t));
    input.write('kick alice\n\nsetrole alice admin\n');
    await new Promise((done) => setImmediate(done));
    expect(out).toEqual(['Kicked alice.\n', 'alice is now admin.\n']);
    expect(world.storage.listAudit()[0]).toMatchObject({ actor: 'console', accountId: null, command: 'setrole' });
    detach();
    const commands = new AdminCommands();
    expect(() =>
      commands.register({
        name: 'kick',
        role: 'admin',
        usage: '',
        description: '',
        run: () => ({ ok: true, output: '' }),
      }),
    ).toThrow(/already registered/);
    world.close();
  });

  it('checks the aliases of a command when it is registered', () => {
    const command = (name: string, aliases: string[], role: 'player' | 'admin' = 'player') => ({
      name,
      role,
      usage: '',
      description: '',
      aliases,
      run: () => ({ ok: true, output: name }),
    });
    const commands = new AdminCommands();
    commands.register(command('loop:plan', ['plan', 'p2']));
    expect(commands.get('plan')?.name).toBe('loop:plan');
    expect(() => commands.register(command('other:plan', ['x', 'plan']))).toThrow(
      "Command 'other:plan' has the alias 'plan', which the command 'loop:plan' already uses. Choose another.",
    );
    // A refused command leaves nothing behind.
    expect(commands.get('other:plan')).toBeUndefined();
    expect(commands.get('x')).toBeUndefined();
    expect(() => commands.register(command('a:kick', ['kick']))).toThrow(/the command 'kick' already uses/);
    expect(() => commands.register(command('a:help', ['help']))).toThrow(/the command 'help' already uses/);
    expect(() => commands.register(command('plan', []))).toThrow(/already an alias of 'loop:plan'/);
    expect(() => commands.register(command('a:b', ['a:c']))).toThrow(/Use lowercase letters/);
    expect(() => commands.register(command('a:b', ['Plan']))).toThrow(/Use lowercase letters/);
    expect(() => commands.register(command('a:b', ['b'], 'admin'))).toThrow(/Only player commands take aliases/);
  });
});
