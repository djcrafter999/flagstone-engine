import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, type Migration, PERMANENT_BAN, SqliteStorage, StorageError } from '../src/index.ts';

const open: SqliteStorage[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

function storage(path = ':memory:', migrations?: readonly Migration[]): SqliteStorage {
  const s = new SqliteStorage({ path, ...(migrations ? { migrations } : {}) });
  open.push(s);
  return s;
}

const tmp = () => mkdtempSync(join(tmpdir(), 'tw-db-'));
const place = { mapId: 'town', instance: 'main', x: 3, y: 4, floor: 0 };

describe('SqliteStorage', () => {
  it('creates accounts with case-insensitive unique names, roles and bans', () => {
    const s = storage();
    const a = s.createAccount({ username: 'Ada', credential: 'h', role: 'player', now: 1 });
    expect(a).toMatchObject({ username: 'Ada', role: 'player', bannedUntil: null });
    expect(s.createAccount({ username: 'ada', credential: 'h', role: 'player', now: 2 })).toBe('name_taken');
    if (a === 'name_taken') throw new Error('unreachable');
    expect(s.accountByName('ADA')?.id).toBe(a.id);
    s.setRole(a.id, 'admin');
    s.setBan(a.id, PERMANENT_BAN, 'griefing');
    expect(s.accountById(a.id)).toMatchObject({ role: 'admin', bannedUntil: PERMANENT_BAN, banReason: 'griefing' });
    s.setBan(a.id, null, 'ignored');
    expect(s.accountById(a.id)).toMatchObject({ bannedUntil: null, banReason: null });
    expect(s.accountCount()).toBe(1);
  });

  it('stores sessions by hash and expires them', () => {
    const s = storage();
    const a = s.createAccount({ username: 'bo', credential: 'h', role: 'player', now: 1 });
    if (a === 'name_taken') throw new Error('unreachable');
    s.createSession({ tokenHash: 'x', accountId: a.id, createdAt: 1, expiresAt: 100 });
    s.createSession({ tokenHash: 'y', accountId: a.id, createdAt: 1, expiresAt: 200 });
    expect(s.sessionByHash('x')?.accountId).toBe(a.id);
    expect(s.deleteExpiredSessions(150)).toBe(1);
    expect(s.sessionByHash('x')).toBeUndefined();
    s.deleteAccountSessions(a.id);
    expect(s.sessionByHash('y')).toBeUndefined();
  });

  it('creates, saves, lists and deletes characters', () => {
    const s = storage();
    const a = s.createAccount({ username: 'cy', credential: 'h', role: 'player', now: 1 });
    if (a === 'name_taken') throw new Error('unreachable');
    const c = s.createCharacter({ accountId: a.id, name: 'Hero', components: {}, ...place }, 5);
    if (c === 'name_taken') throw new Error('unreachable');
    expect(s.createCharacter({ accountId: a.id, name: 'hero', components: {}, ...place }, 5)).toBe('name_taken');
    s.save({ characters: [{ id: c.id, ...place, x: 9, components: { hp: { version: 2, data: { hp: 7 } } } }] }, 10);
    expect(s.characterByName('HERO')).toMatchObject({
      x: 9,
      savedAt: 10,
      components: { hp: { version: 2, data: { hp: 7 } } },
    });
    expect(s.listCharacters(a.id)).toHaveLength(1);
    s.deleteCharacter(c.id);
    expect(s.listCharacters(a.id)).toHaveLength(0);
  });

  it("never gives a deleted character's ID to a new one, also in a database from before", () => {
    const path = join(tmp(), 'game.db');
    const old = new SqliteStorage({ path, migrations: MIGRATIONS.slice(0, 2) });
    const a = old.createAccount({ username: 'cy', credential: 'h', role: 'player', now: 1 });
    if (a === 'name_taken') throw new Error('unreachable');
    const create = (s: SqliteStorage, name: string): number => {
      const c = s.createCharacter({ accountId: a.id, name, components: {}, ...place }, 5);
      if (c === 'name_taken') throw new Error(`${name} is taken`);
      return c.id;
    };
    const ids = ['One', 'Two', 'Three'].map((name) => create(old, name));
    old.deleteCharacter(create(old, 'Gone'));
    const before = old.listCharacters(a.id);
    old.close();

    const s = storage(path);
    expect(s.listCharacters(a.id)).toEqual(before);
    expect(s.createCharacter({ accountId: a.id, name: 'two', components: {}, ...place }, 5)).toBe('name_taken');
    // Not the ID of `Gone` either, which was deleted before the migration.
    const next = create(s, 'Four');
    expect(next).toBeGreaterThan((ids[2] ?? 0) + 1);
    s.deleteCharacter(next);
    s.close();
    open.splice(open.indexOf(s), 1);
    expect(create(storage(path), 'Five')).toBeGreaterThan(next);
  });

  it('starts character IDs at 1 in a new database', () => {
    const s = storage();
    const a = s.createAccount({ username: 'cy', credential: 'h', role: 'player', now: 1 });
    if (a === 'name_taken') throw new Error('unreachable');
    expect(s.createCharacter({ accountId: a.id, name: 'One', components: {}, ...place }, 5)).toMatchObject({ id: 1 });
  });

  it('saves instance entities and tile overrides, replacing only what is given', () => {
    const s = storage();
    const entities = [{ key: 'chest', x: 1, y: 2, floor: 0, components: { loot: { version: 1, data: [] } } }];
    const tiles = [{ floor: 0, layer: 'ground', x: 1, y: 1, tile: 5 }];
    s.save({ instances: [{ mapId: 'town', instance: 'main', entities, tiles }] }, 1);
    s.save({ instances: [{ mapId: 'town', instance: 'main', tiles: [] }] }, 2);
    expect(s.loadInstance('town', 'main')).toEqual({
      mapId: 'town',
      instance: 'main',
      savedAt: 2,
      entities,
      tiles: [],
    });
    expect(s.loadInstance('town', 'other')).toBeUndefined();
    expect(s.listInstances()).toEqual([{ mapId: 'town', instance: 'main', savedAt: 2 }]);
  });

  it('rolls back a save batch that fails part way', () => {
    const s = storage();
    const a = s.createAccount({ username: 'dee', credential: 'h', role: 'player', now: 1 });
    if (a === 'name_taken') throw new Error('unreachable');
    const c = s.createCharacter({ accountId: a.id, name: 'D', components: {}, ...place }, 1);
    if (c === 'name_taken') throw new Error('unreachable');
    const dup = { floor: 0, layer: 'g', x: 0, y: 0, tile: 1 };
    expect(() =>
      s.save(
        {
          characters: [{ id: c.id, ...place, x: 20, components: {} }],
          instances: [{ mapId: 'm', instance: 'i', tiles: [dup, dup] }],
        },
        2,
      ),
    ).toThrow();
    expect(s.characterById(c.id)?.x).toBe(3);
    expect(s.loadInstance('m', 'i')).toBeUndefined();
  });

  it('keeps module key-values and the audit log', () => {
    const s = storage();
    s.kvSet('bank', 'gold:1', { amount: 5 });
    s.kvSet('bank', 'gold:2', 7);
    s.kvSet('bank', 'other', true);
    expect(s.kvGet('bank', 'gold:1')).toEqual({ amount: 5 });
    expect(s.kvKeys('bank', 'gold:')).toEqual(['gold:1', 'gold:2']);
    s.kvDelete('bank', 'gold:1');
    expect(s.kvGet('bank', 'gold:1')).toBeUndefined();
    s.appendAudit({
      at: 1,
      accountId: null,
      actor: 'console',
      command: 'kick',
      args: ['bo'],
      ok: true,
      result: 'kicked bo',
    });
    s.appendAudit({
      at: 2,
      accountId: 1,
      actor: 'ada',
      command: 'ban',
      args: ['bo'],
      ok: false,
      result: 'no such account',
    });
    expect(s.listAudit().map((e) => e.command)).toEqual(['ban', 'kick']);
    expect(s.listAudit({ command: 'kick' })[0]).toMatchObject({ actor: 'console', args: ['bo'], ok: true });
  });

  it('opens in WAL mode, migrates once and reports status', () => {
    const path = join(tmp(), 'game.db');
    storage(path).close();
    expect(SqliteStorage.status(path)).toEqual({ current: MIGRATIONS.length, latest: MIGRATIONS.length, pending: [] });
    const extra: Migration = { version: MIGRATIONS.length + 1, name: 'extra', sql: 'CREATE TABLE extra (x INTEGER)' };
    expect(SqliteStorage.status(path, [...MIGRATIONS, extra]).pending).toEqual([extra]);
    expect(() => new SqliteStorage({ path, migrations: [...MIGRATIONS, extra], migrate: false })).toThrow(/TW1103/);
    storage(path, [...MIGRATIONS, extra]).close();
    expect(() => new SqliteStorage({ path })).toThrow(StorageError);
    expect(() => new SqliteStorage({ path })).toThrow(/TW1101.*newer/);
  });

  it('rolls back a failing migration and reports it', () => {
    const path = join(tmp(), 'game.db');
    const bad: Migration = { version: MIGRATIONS.length + 1, name: 'bad', sql: 'CREATE TABLE t (x); NOT SQL' };
    expect(() => new SqliteStorage({ path, migrations: [...MIGRATIONS, bad] })).toThrow(
      new RegExp(`TW1104 migration ${MIGRATIONS.length + 1} \\(bad\\)`),
    );
    expect(SqliteStorage.status(path, [...MIGRATIONS, bad]).current).toBe(MIGRATIONS.length);
  });

  it('backs up a live database', async () => {
    const dir = tmp();
    const s = storage(join(dir, 'game.db'));
    s.kvSet('m', 'k', 1);
    await s.backup(join(dir, 'backups/copy.db'));
    expect(storage(join(dir, 'backups/copy.db')).kvGet('m', 'k')).toBe(1);
  });
});
