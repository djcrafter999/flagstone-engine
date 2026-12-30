import { PERMANENT_BAN } from '@flagstone-engine/server';
import { describe, expect } from 'vitest';
import { asciiGame, scenario } from '../src/index.ts';

const ROOM = ['########', '#......#', '#......#', '#......#', '########'];
const creds = { username: 'alice', password: 'correct horse battery' };

describe('accounts and saved characters', () => {
  scenario('register, create character, walk, world.restart(), log in again: same position', async (t) => {
    const world = await t.startGame(asciiGame(ROOM));
    const reg = await world.server.accounts.register(creds, '10.0.0.1');
    if (!reg.ok) throw new Error(reg.message);
    const alice = await world.bot('Hero', { token: reg.token });
    expect(alice.self()).toMatchObject({ x: 1, y: 1, floor: 0 });
    expect(await alice.moveTo(5, 3)).toEqual({ ok: true });
    await alice.waitFor(() => !alice.self().moving);

    world.restart();
    expect(world.tick).toBe(0);

    const login = await world.server.accounts.login(creds, '10.0.0.1');
    if (!login.ok) throw new Error(login.message);
    const back = await world.bot('Hero', { token: login.token });
    expect(back.welcome?.characters.map((c) => c.name)).toEqual(['Hero']);
    expect(back.self()).toMatchObject({ x: 5, y: 3, floor: 0, facing: 'south' });
  });

  scenario('wrong password rejected; banned account rejected; repeated failures rate-limited', async (t) => {
    const world = await t.startGame(asciiGame(ROOM));
    const { accounts } = world.server;
    const reg = await accounts.register(creds, '10.0.0.2');
    if (!reg.ok) throw new Error(reg.message);

    expect(await accounts.login({ ...creds, password: 'wrong password' }, '10.0.0.2')).toMatchObject({
      ok: false,
      error: 'bad_credentials',
    });

    accounts.ban(reg.account.id, PERMANENT_BAN, 'testing');
    expect(await accounts.login(creds, '10.0.0.2')).toMatchObject({ ok: false, error: 'banned' });
    // The old token stops working too: hello is refused.
    await expect(world.bot('Hero', { token: reg.token })).rejects.toThrow(/bad_token/);
    accounts.unban(reg.account.id);

    for (let i = 0; i < 5; i++) await accounts.login({ ...creds, password: `wrong ${i} password` }, '10.0.0.3');
    // Five failures within five minutes: even the right password is refused for now.
    expect(await accounts.login(creds, '10.0.0.4')).toMatchObject({ ok: false, error: 'rate_limited' });
  });

  scenario('player role cannot run admin commands; admin can; audit log has the entry', async (t) => {
    const world = await t.startGame(asciiGame(ROOM));
    world.tokenFor('boss');
    const boss = world.storage.accountByName('boss');
    if (boss === undefined) throw new Error('no account');
    world.storage.setRole(boss.id, 'admin');
    const [player, admin, victim] = await world.bots('alice', 'boss', 'carol');
    if (player === undefined || admin === undefined || victim === undefined) throw new Error('bots missing');

    expect(await player.command('kick carol')).toEqual({ ok: false, output: 'kick needs the moderator role.' });
    expect(victim.closedReason).toBeNull();

    expect(await admin.command('kick carol being rude')).toEqual({ ok: true, output: 'Kicked carol.' });
    await victim.waitFor(() => victim.closedReason !== null);

    const audit = world.storage.listAudit();
    expect(audit[0]).toMatchObject({
      actor: 'boss',
      accountId: boss.id,
      command: 'kick',
      args: ['carol', 'being', 'rude'],
      ok: true,
    });
    expect(audit[1]).toMatchObject({ actor: 'alice', command: 'kick', ok: false });
  });
});
