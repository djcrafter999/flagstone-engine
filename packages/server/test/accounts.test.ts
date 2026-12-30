import { GameConfigSchema } from '@flagstone-engine/schema';
import { asciiGame, projectOf } from '@flagstone-engine/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  Accounts,
  GameServer,
  hashToken,
  PERMANENT_BAN,
  passwordProvider,
  type RunningHost,
  SqliteStorage,
  startHost,
} from '../src/index.ts';

function config(server: Record<string, unknown> = {}) {
  return GameConfigSchema.parse({
    id: 'test',
    name: 'Test',
    tileSize: 32,
    startMap: 'test:m',
    startPosition: { x: 1, y: 1 },
    player: { sprite: 'test:hero' },
    server,
  });
}

function setup(server: Record<string, unknown> = {}) {
  const clock = { t: 1_000_000 };
  const storage = new SqliteStorage({ path: ':memory:' });
  const accounts = new Accounts({ storage, config: config(server), now: () => clock.t });
  return { clock, storage, accounts };
}

const creds = { username: 'ada', password: 'correct horse' };

describe('passwordProvider', () => {
  it('hashes with a fresh salt and verifies only the right password', async () => {
    const a = await passwordProvider.createCredential('secret pass');
    const b = await passwordProvider.createCredential('secret pass');
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(a).not.toBe(b);
    expect(await passwordProvider.verify(a, 'secret pass')).toBe(true);
    expect(await passwordProvider.verify(a, 'secret pasS')).toBe(false);
    expect(await passwordProvider.verify('garbage', 'secret pass')).toBe(false);
  });
});

describe('Accounts', () => {
  it('registers, logs in and resolves tokens; stores only token hashes', async () => {
    const { accounts, storage, clock } = setup({ sessionDays: 1 });
    const reg = await accounts.register(creds, '1.1.1.1');
    if (!reg.ok) throw new Error(reg.message);
    expect(storage.sessionByHash(reg.token)).toBeUndefined();
    expect(storage.sessionByHash(hashToken(reg.token))?.accountId).toBe(reg.account.id);
    const login = await accounts.login({ username: 'ADA', password: creds.password }, '1.1.1.1');
    if (!login.ok) throw new Error(login.message);
    expect(login.token).not.toBe(reg.token);
    expect(accounts.resolve(login.token)).toMatchObject({ ok: true, account: { username: 'ada' } });
    accounts.logout(login.token);
    expect(accounts.resolve(login.token)).toMatchObject({ ok: false, error: 'bad_token' });
    clock.t += 86_400_001;
    expect(accounts.resolve(reg.token)).toMatchObject({ ok: false, error: 'bad_token' });
    expect(accounts.sweep()).toBe(1);
  });

  it('rejects bad requests, taken names and closed registration', async () => {
    const { accounts } = setup();
    expect(await accounts.register({ username: 'a', password: 'long enough' }, 'ip')).toMatchObject({
      ok: false,
      error: 'bad_request',
      message: expect.stringContaining('username'),
    });
    expect(await accounts.register({ username: 'ada', password: 'short' }, 'ip')).toMatchObject({
      error: 'bad_request',
    });
    expect(await accounts.register('nope', 'ip')).toMatchObject({ error: 'bad_request' });
    await accounts.register(creds, 'ip');
    expect(await accounts.register({ ...creds, username: 'Ada' }, 'ip')).toMatchObject({ error: 'name_taken' });
    const closed = setup({ registration: 'closed' }).accounts;
    expect(await closed.register(creds, 'ip')).toMatchObject({ error: 'registration_closed' });
  });

  it('rejects a wrong password and an unknown name the same way', async () => {
    const { accounts } = setup();
    await accounts.register(creds, 'ip');
    const wrong = await accounts.login({ ...creds, password: 'wrong password' }, 'ip');
    const unknown = await accounts.login({ ...creds, username: 'nobody' }, 'ip');
    expect(wrong).toEqual({ ok: false, error: 'bad_credentials', message: 'Wrong username or password.' });
    expect(unknown).toEqual(wrong);
  });

  it('rate-limits failed logins per account and per IP, then lets them through after the window', async () => {
    const { accounts, clock } = setup({ loginLimit: { perAccount: 3, perIp: 5, windowMs: 60_000 } });
    await accounts.register(creds, 'ip');
    for (let i = 0; i < 3; i++) await accounts.login({ ...creds, password: 'wrong password' }, `ip${i}`);
    const limited = await accounts.login(creds, 'other');
    expect(limited).toMatchObject({ ok: false, error: 'rate_limited' });
    expect(limited.ok ? 0 : limited.retryAfterMs).toBe(60_000);
    for (let i = 0; i < 5; i++) await accounts.login({ username: `user${i}`, password: 'wrong password' }, 'bad');
    expect(await accounts.login({ username: 'fresh', password: 'whatever 1' }, 'bad')).toMatchObject({
      error: 'rate_limited',
    });
    clock.t += 60_001;
    expect(await accounts.login(creds, 'bad')).toMatchObject({ ok: true });
  });

  it('limits registrations per IP per hour', async () => {
    const { accounts, clock } = setup({ registerPerIpPerHour: 2 });
    await accounts.register({ ...creds, username: 'one' }, 'ip');
    await accounts.register({ ...creds, username: 'two' }, 'ip');
    expect(await accounts.register({ ...creds, username: 'three' }, 'ip')).toMatchObject({ error: 'rate_limited' });
    expect(await accounts.register({ ...creds, username: 'three' }, 'ip2')).toMatchObject({ ok: true });
    clock.t += 3_600_001;
    expect(await accounts.register({ ...creds, username: 'four' }, 'ip')).toMatchObject({ ok: true });
  });

  it('skips the registration limit when asked (a dev server and its own machine)', async () => {
    const { accounts } = setup({ registerPerIpPerHour: 1 });
    await accounts.register({ ...creds, username: 'one' }, 'ip');
    expect(await accounts.register({ ...creds, username: 'two' }, 'ip')).toMatchObject({ error: 'rate_limited' });
    expect(await accounts.register({ ...creds, username: 'two' }, 'ip', { rateLimit: false })).toMatchObject({
      ok: true,
    });
  });

  it('rejects banned accounts, ends their sessions, and lets them back after unban or expiry', async () => {
    const { accounts, clock } = setup();
    const reg = await accounts.register(creds, 'ip');
    if (!reg.ok) throw new Error(reg.message);
    accounts.ban(reg.account.id, PERMANENT_BAN, 'griefing');
    expect(accounts.resolve(reg.token)).toMatchObject({ ok: false, error: 'bad_token' });
    expect(await accounts.login(creds, 'ip')).toMatchObject({
      error: 'banned',
      message: 'This account is banned: griefing.',
    });
    accounts.unban(reg.account.id);
    expect(await accounts.login(creds, 'ip')).toMatchObject({ ok: true });
    accounts.ban(reg.account.id, clock.t + 1000, 'cool off');
    expect(await accounts.login(creds, 'ip')).toMatchObject({ error: 'banned' });
    clock.t += 1001;
    expect(await accounts.login(creds, 'ip')).toMatchObject({ ok: true });
  });
});

describe('auth endpoints', () => {
  const hosts: RunningHost[] = [];
  afterEach(async () => {
    for (const h of hosts.splice(0)) await h.close();
  });

  it('serve register, login and logout with status codes and stable error codes', async () => {
    const project = projectOf(asciiGame(['#####', '#...#', '#####']));
    const server = new GameServer({ project });
    const storage = new SqliteStorage({ path: ':memory:' });
    const accounts = new Accounts({ storage, config: server.config });
    const host = await startHost({ server, gameDir: '.', accounts });
    hosts.push(host);
    const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(`${host.url}${path}`, {
        method: 'POST',
        body: typeof body === 'string' ? body : JSON.stringify(body),
        headers,
      });

    const reg = await post('/auth/register', creds);
    expect(reg.status).toBe(200);
    const { token } = (await reg.json()) as { token: string };
    expect(token).toMatch(/^[\w-]{43}$/);
    expect((await post('/auth/register', creds)).status).toBe(409);
    const bad = await post('/auth/login', { ...creds, password: 'wrong password' });
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: 'bad_credentials', message: 'Wrong username or password.' });
    expect((await post('/auth/login', '{not json')).status).toBe(400);
    expect((await post('/auth/login', 'x'.repeat(5000))).status).toBe(400);
    expect((await post('/auth/login', creds)).status).toBe(200);
    expect((await post('/auth/logout', {}, { authorization: `Bearer ${token}` })).status).toBe(200);
    expect(accounts.resolve(token).ok).toBe(false);
    storage.close();
  });
});
