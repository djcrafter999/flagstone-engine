import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { backup, DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { z } from 'zod';
import { MIGRATIONS, type Migration } from './migrations.ts';
import {
  type Account,
  type AuditEntry,
  type CharacterRecord,
  type CharacterSave,
  type EditLogEntry,
  type InstanceRecord,
  type InstanceSave,
  type NewAuditEntry,
  type NewCharacter,
  type NewEditLogEntry,
  ROLES,
  type Role,
  type SaveBatch,
  type SavedComponents,
  type SavedEntity,
  type SavedTileOverride,
  type Session,
  type Storage,
} from './storage.ts';

/** A storage failure with a stable code, what went wrong and how to fix it. */
export class StorageError extends Error {
  readonly code: string;
  readonly fix: string;
  constructor(code: string, message: string, fix: string) {
    super(`${code} ${message}\n  Fix: ${fix}`);
    this.name = 'StorageError';
    this.code = code;
    this.fix = fix;
  }
}

/** Which database to open, and what to do about pending migrations. */
export interface SqliteStorageOptions {
  /** File path, or `:memory:` for tests. Missing folders are created. */
  readonly path: string;
  /** Apply pending migrations on open (default true). `false` fails if any are pending. */
  readonly migrate?: boolean;
  /** Override the migration list (tests of the migration runner). */
  readonly migrations?: readonly Migration[];
}

/** A database's schema version, the newest one, and the migrations between them. */
export interface MigrationStatus {
  readonly current: number;
  readonly latest: number;
  readonly pending: readonly Migration[];
}

type Row = Record<string, unknown>;

const SavedComponentsSchema = z.record(z.string(), z.object({ version: z.number().int().min(1), data: z.unknown() }));
const ArgsSchema = z.array(z.string());
const OpsSchema = z.array(z.unknown());

function int(row: Row, key: string): number {
  const v = row[key];
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  throw new StorageError('TW1102', `column ${key} is not a number`, 'Restore the database from a backup.');
}

function intOrNull(row: Row, key: string): number | null {
  return row[key] === null || row[key] === undefined ? null : int(row, key);
}

function text(row: Row, key: string): string {
  const v = row[key];
  if (typeof v === 'string') return v;
  throw new StorageError('TW1102', `column ${key} is not text`, 'Restore the database from a backup.');
}

function textOrNull(row: Row, key: string): string | null {
  return row[key] === null || row[key] === undefined ? null : text(row, key);
}

function parseJson<T>(schema: z.ZodType<T>, raw: string, where: string): T {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new StorageError('TW1102', `${where} holds invalid JSON`, 'Restore the database from a backup.');
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new StorageError('TW1102', `${where} has an unexpected shape`, 'Restore the database from a backup.');
  }
  return parsed.data;
}

function role(raw: string): Role {
  return (ROLES as readonly string[]).includes(raw) ? (raw as Role) : 'player';
}

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && /UNIQUE constraint failed/.test(e.message);
}

/** Opens (and by default migrates) a SQLite database in WAL mode. */
export class SqliteStorage implements Storage {
  readonly path: string;
  readonly savesChanges: boolean = true;
  readonly savesStore: boolean = true;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(options: SqliteStorageOptions) {
    this.path = options.path;
    if (options.path !== ':memory:') mkdirSync(dirname(options.path), { recursive: true });
    try {
      this.db = new DatabaseSync(options.path, { timeout: 5000 });
    } catch (e) {
      throw new StorageError(
        'TW1100',
        `cannot open database ${options.path}: ${e instanceof Error ? e.message : String(e)}`,
        'Check the path and its permissions, or restore the file from a backup.',
      );
    }
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;');
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)',
    );
    const migrations = options.migrations ?? MIGRATIONS;
    const status = migrationStatus(this.db, migrations);
    if (status.current > status.latest) {
      this.db.close();
      throw new StorageError(
        'TW1101',
        `database ${options.path} is at schema version ${status.current}, newer than this engine knows (${status.latest})`,
        'Upgrade Flagstone, or restore a backup made with this version.',
      );
    }
    if (status.pending.length > 0) {
      if (options.migrate === false) {
        this.db.close();
        throw new StorageError(
          'TW1103',
          `database ${options.path} has ${status.pending.length} pending migration(s)`,
          'Run `flagstone db migrate`, or start the server, which migrates on open.',
        );
      }
      applyMigrations(this.db, status.pending, Date.now());
    }
  }

  /** The schema version and pending migrations of a database, without changing it. */
  static status(path: string, migrations: readonly Migration[] = MIGRATIONS): MigrationStatus {
    if (!existsSync(path)) return { current: 0, latest: latest(migrations), pending: migrations };
    const db = new DatabaseSync(path, { timeout: 5000, readOnly: true });
    try {
      const exists = db
        .prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
        .get();
      if (!exists) return { current: 0, latest: latest(migrations), pending: migrations };
      return migrationStatus(db, migrations);
    } finally {
      db.close();
    }
  }

  /** Copies a database file, live or not, without migrating it (`flagstone db backup`). */
  static async backupFile(path: string, to: string): Promise<void> {
    if (!existsSync(path))
      throw new StorageError('TW1100', `cannot open database ${path}: no such file`, 'Check the path, or pass --db.');
    const db = new DatabaseSync(path, { timeout: 5000, readOnly: true });
    try {
      mkdirSync(dirname(to), { recursive: true });
      await backup(db, to);
    } finally {
      db.close();
    }
  }

  private stmt(sql: string): StatementSync {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.statements.set(sql, s);
    }
    return s;
  }

  private get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.stmt(sql).get(...params) as Row | undefined;
  }

  private all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.stmt(sql).all(...params) as Row[];
  }

  private run(sql: string, ...params: SQLInputValue[]): { changes: number; lastId: number } {
    const r = this.stmt(sql).run(...params);
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // accounts

  createAccount(a: { username: string; credential: string; role: Role; now: number }): Account | 'name_taken' {
    try {
      const { lastId } = this.run(
        'INSERT INTO accounts (username, credential, role, created_at) VALUES (?, ?, ?, ?)',
        a.username,
        a.credential,
        a.role,
        a.now,
      );
      return this.accountById(lastId) as Account;
    } catch (e) {
      if (isUniqueViolation(e)) return 'name_taken';
      throw e;
    }
  }

  accountById(id: number): Account | undefined {
    const row = this.get('SELECT * FROM accounts WHERE id = ?', id);
    return row && toAccount(row);
  }

  accountByName(username: string): Account | undefined {
    const row = this.get('SELECT * FROM accounts WHERE username = ?', username);
    return row && toAccount(row);
  }

  setRole(accountId: number, r: Role): void {
    this.run('UPDATE accounts SET role = ? WHERE id = ?', r, accountId);
  }

  setCredential(accountId: number, credential: string): void {
    this.run('UPDATE accounts SET credential = ? WHERE id = ?', credential, accountId);
  }

  setBan(accountId: number, until: number | null, reason: string | null): void {
    this.run(
      'UPDATE accounts SET banned_until = ?, ban_reason = ? WHERE id = ?',
      until,
      until === null ? null : reason,
      accountId,
    );
  }

  accountCount(): number {
    return int(this.get('SELECT COUNT(*) AS n FROM accounts') ?? { n: 0 }, 'n');
  }

  // sessions

  createSession(s: Session): void {
    this.run(
      'INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      s.tokenHash,
      s.accountId,
      s.createdAt,
      s.expiresAt,
    );
  }

  sessionByHash(tokenHash: string): Session | undefined {
    const row = this.get('SELECT * FROM sessions WHERE token_hash = ?', tokenHash);
    return (
      row && {
        tokenHash: text(row, 'token_hash'),
        accountId: int(row, 'account_id'),
        createdAt: int(row, 'created_at'),
        expiresAt: int(row, 'expires_at'),
      }
    );
  }

  deleteSession(tokenHash: string): void {
    this.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash);
  }

  deleteAccountSessions(accountId: number): void {
    this.run('DELETE FROM sessions WHERE account_id = ?', accountId);
  }

  deleteExpiredSessions(now: number): number {
    return this.run('DELETE FROM sessions WHERE expires_at <= ?', now).changes;
  }

  // characters

  listCharacters(accountId: number): readonly CharacterRecord[] {
    return this.all('SELECT * FROM characters WHERE account_id = ? ORDER BY id', accountId).map(toCharacter);
  }

  characterById(id: number): CharacterRecord | undefined {
    const row = this.get('SELECT * FROM characters WHERE id = ?', id);
    return row && toCharacter(row);
  }

  characterByName(name: string): CharacterRecord | undefined {
    const row = this.get('SELECT * FROM characters WHERE name = ?', name);
    return row && toCharacter(row);
  }

  createCharacter(c: NewCharacter, now: number): CharacterRecord | 'name_taken' {
    try {
      const { lastId } = this.run(
        `INSERT INTO characters (account_id, name, map_id, instance, x, y, floor, components, created_at, saved_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        c.accountId,
        c.name,
        c.mapId,
        c.instance,
        c.x,
        c.y,
        c.floor,
        JSON.stringify(c.components),
        now,
        now,
      );
      return this.characterById(lastId) as CharacterRecord;
    } catch (e) {
      if (isUniqueViolation(e)) return 'name_taken';
      throw e;
    }
  }

  deleteCharacter(id: number): void {
    this.run('DELETE FROM characters WHERE id = ?', id);
  }

  // world saves

  save(batch: SaveBatch, now: number): void {
    this.transaction(() => {
      for (const c of batch.characters ?? []) this.saveCharacter(c, now);
      for (const i of batch.instances ?? []) this.saveInstance(i, now);
      for (const { module, key } of batch.store?.removed ?? []) this.kvDelete(module, key);
      for (const { module, key, value } of batch.store?.set ?? []) this.kvSet(module, key, value);
    });
  }

  private saveCharacter(c: CharacterSave, now: number): void {
    this.run(
      'UPDATE characters SET map_id = ?, instance = ?, x = ?, y = ?, floor = ?, components = ?, saved_at = ? WHERE id = ?',
      c.mapId,
      c.instance,
      c.x,
      c.y,
      c.floor,
      JSON.stringify(c.components),
      now,
      c.id,
    );
  }

  private saveInstance(i: InstanceSave, now: number): void {
    this.run(
      `INSERT INTO instances (map_id, instance, saved_at) VALUES (?, ?, ?)
       ON CONFLICT (map_id, instance) DO UPDATE SET saved_at = excluded.saved_at`,
      i.mapId,
      i.instance,
      now,
    );
    if (i.entities) {
      this.run('DELETE FROM instance_entities WHERE map_id = ? AND instance = ?', i.mapId, i.instance);
      for (const e of i.entities) {
        this.run(
          `INSERT INTO instance_entities (map_id, instance, entity_key, x, y, floor, components)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          i.mapId,
          i.instance,
          e.key,
          e.x,
          e.y,
          e.floor,
          JSON.stringify(e.components),
        );
      }
    }
    if (i.tiles) {
      this.run('DELETE FROM instance_tile_overrides WHERE map_id = ? AND instance = ?', i.mapId, i.instance);
      for (const t of i.tiles) {
        this.run(
          `INSERT INTO instance_tile_overrides (map_id, instance, floor, layer, x, y, tile)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          i.mapId,
          i.instance,
          t.floor,
          t.layer,
          t.x,
          t.y,
          t.tile,
        );
      }
    }
    if (i.entityChanges) {
      for (const key of i.entityChanges.removed)
        this.run(
          'DELETE FROM instance_entities WHERE map_id = ? AND instance = ? AND entity_key = ?',
          i.mapId,
          i.instance,
          key,
        );
      for (const e of i.entityChanges.set)
        this.run(
          `INSERT INTO instance_entities (map_id, instance, entity_key, x, y, floor, components)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (map_id, instance, entity_key) DO UPDATE
           SET x = excluded.x, y = excluded.y, floor = excluded.floor, components = excluded.components`,
          i.mapId,
          i.instance,
          e.key,
          e.x,
          e.y,
          e.floor,
          JSON.stringify(e.components),
        );
    }
    if (i.tileChanges) {
      for (const t of i.tileChanges.removed)
        this.run(
          `DELETE FROM instance_tile_overrides
           WHERE map_id = ? AND instance = ? AND floor = ? AND layer = ? AND x = ? AND y = ?`,
          i.mapId,
          i.instance,
          t.floor,
          t.layer,
          t.x,
          t.y,
        );
      for (const t of i.tileChanges.set)
        this.run(
          `INSERT INTO instance_tile_overrides (map_id, instance, floor, layer, x, y, tile)
           VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (map_id, instance, floor, layer, x, y) DO UPDATE SET tile = excluded.tile`,
          i.mapId,
          i.instance,
          t.floor,
          t.layer,
          t.x,
          t.y,
          t.tile,
        );
    }
  }

  loadInstance(mapId: string, instance: string): InstanceRecord | undefined {
    const row = this.get('SELECT * FROM instances WHERE map_id = ? AND instance = ?', mapId, instance);
    if (!row) return undefined;
    const entities: SavedEntity[] = this.all(
      'SELECT * FROM instance_entities WHERE map_id = ? AND instance = ? ORDER BY entity_key',
      mapId,
      instance,
    ).map((r) => ({
      key: text(r, 'entity_key'),
      x: int(r, 'x'),
      y: int(r, 'y'),
      floor: int(r, 'floor'),
      components: parseJson(SavedComponentsSchema, text(r, 'components'), `entity ${text(r, 'entity_key')}`),
    }));
    const tiles: SavedTileOverride[] = this.all(
      'SELECT * FROM instance_tile_overrides WHERE map_id = ? AND instance = ? ORDER BY floor, layer, y, x',
      mapId,
      instance,
    ).map((r) => ({
      floor: int(r, 'floor'),
      layer: text(r, 'layer'),
      x: int(r, 'x'),
      y: int(r, 'y'),
      tile: int(r, 'tile'),
    }));
    return { mapId, instance, savedAt: int(row, 'saved_at'), entities, tiles };
  }

  listInstances(): readonly { mapId: string; instance: string; savedAt: number }[] {
    return this.all('SELECT * FROM instances ORDER BY map_id, instance').map((r) => ({
      mapId: text(r, 'map_id'),
      instance: text(r, 'instance'),
      savedAt: int(r, 'saved_at'),
    }));
  }

  deleteInstance(mapId: string, instance: string): boolean {
    return this.transaction(() => {
      this.run('DELETE FROM instance_entities WHERE map_id = ? AND instance = ?', mapId, instance);
      this.run('DELETE FROM instance_tile_overrides WHERE map_id = ? AND instance = ?', mapId, instance);
      return this.run('DELETE FROM instances WHERE map_id = ? AND instance = ?', mapId, instance).changes > 0;
    });
  }

  // module key-value store

  kvGet(module: string, key: string): unknown {
    const row = this.get('SELECT value FROM module_kv WHERE module = ? AND key = ?', module, key);
    return row ? parseJson(z.unknown(), text(row, 'value'), `module_kv ${module}/${key}`) : undefined;
  }

  kvSet(module: string, key: string, value: unknown): void {
    this.run(
      `INSERT INTO module_kv (module, key, value) VALUES (?, ?, ?)
       ON CONFLICT (module, key) DO UPDATE SET value = excluded.value`,
      module,
      key,
      JSON.stringify(value),
    );
  }

  kvDelete(module: string, key: string): void {
    this.run('DELETE FROM module_kv WHERE module = ? AND key = ?', module, key);
  }

  kvKeys(module: string, prefix = ''): readonly string[] {
    return this.all(
      'SELECT key FROM module_kv WHERE module = ? AND substr(key, 1, ?) = ? ORDER BY key',
      module,
      prefix.length,
      prefix,
    ).map((r) => text(r, 'key'));
  }

  // audit log

  appendAudit(e: NewAuditEntry): AuditEntry {
    const { lastId } = this.run(
      'INSERT INTO audit_log (at, account_id, actor, command, args, ok, result) VALUES (?, ?, ?, ?, ?, ?, ?)',
      e.at,
      e.accountId,
      e.actor,
      e.command,
      JSON.stringify(e.args),
      e.ok ? 1 : 0,
      e.result,
    );
    return { id: lastId, ...e };
  }

  listAudit(options: { limit?: number; command?: string; before?: number } = {}): readonly AuditEntry[] {
    const limit = options.limit ?? 100;
    const before = options.before ?? Number.MAX_SAFE_INTEGER;
    const rows =
      options.command === undefined
        ? this.all('SELECT * FROM audit_log WHERE id < ? ORDER BY id DESC LIMIT ?', before, limit)
        : this.all(
            'SELECT * FROM audit_log WHERE command = ? AND id < ? ORDER BY id DESC LIMIT ?',
            options.command,
            before,
            limit,
          );
    return rows.map((r) => ({
      id: int(r, 'id'),
      at: int(r, 'at'),
      accountId: intOrNull(r, 'account_id'),
      actor: text(r, 'actor'),
      command: text(r, 'command'),
      args: parseJson(ArgsSchema, text(r, 'args'), `audit entry ${int(r, 'id')}`),
      ok: int(r, 'ok') === 1,
      result: text(r, 'result'),
    }));
  }

  // edit log

  appendEdit(e: NewEditLogEntry): EditLogEntry {
    const { lastId } = this.run(
      'INSERT INTO edit_log (at, account_id, actor, label, target, ops) VALUES (?, ?, ?, ?, ?, ?)',
      e.at,
      e.accountId,
      e.actor,
      e.label,
      e.target,
      JSON.stringify(e.ops),
    );
    return { id: lastId, ...e };
  }

  listEdits(options: { limit?: number; before?: number } = {}): readonly EditLogEntry[] {
    const rows = this.all(
      'SELECT * FROM edit_log WHERE id < ? ORDER BY id DESC LIMIT ?',
      options.before ?? Number.MAX_SAFE_INTEGER,
      options.limit ?? 100,
    );
    return rows.map((r) => ({
      id: int(r, 'id'),
      at: int(r, 'at'),
      accountId: intOrNull(r, 'account_id'),
      actor: text(r, 'actor'),
      label: text(r, 'label'),
      target: r['target'] === null ? null : text(r, 'target'),
      ops: parseJson(OpsSchema, text(r, 'ops'), `edit ${int(r, 'id')}`),
    }));
  }

  async backup(path: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true });
    await backup(this.db, path);
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

function toAccount(row: Row): Account {
  return {
    id: int(row, 'id'),
    username: text(row, 'username'),
    credential: text(row, 'credential'),
    role: role(text(row, 'role')),
    createdAt: int(row, 'created_at'),
    bannedUntil: intOrNull(row, 'banned_until'),
    banReason: textOrNull(row, 'ban_reason'),
  };
}

function toCharacter(row: Row): CharacterRecord {
  const components: SavedComponents = parseJson(
    SavedComponentsSchema,
    text(row, 'components'),
    `character ${int(row, 'id')}`,
  );
  return {
    id: int(row, 'id'),
    accountId: int(row, 'account_id'),
    name: text(row, 'name'),
    mapId: text(row, 'map_id'),
    instance: text(row, 'instance'),
    x: int(row, 'x'),
    y: int(row, 'y'),
    floor: int(row, 'floor'),
    components,
    createdAt: int(row, 'created_at'),
    savedAt: int(row, 'saved_at'),
  };
}

function latest(migrations: readonly Migration[]): number {
  return migrations.reduce((m, x) => Math.max(m, x.version), 0);
}

function migrationStatus(db: DatabaseSync, migrations: readonly Migration[]): MigrationStatus {
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Row[]).map((r) => int(r, 'version')),
  );
  const current = Math.max(0, ...applied);
  return {
    current,
    latest: latest(migrations),
    pending: [...migrations].sort((a, b) => a.version - b.version).filter((m) => !applied.has(m.version)),
  };
}

function applyMigrations(db: DatabaseSync, pending: readonly Migration[], now: number): void {
  for (const m of pending) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        now,
      );
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw new StorageError(
        'TW1104',
        `migration ${m.version} (${m.name}) failed: ${e instanceof Error ? e.message : String(e)}`,
        'Restore the database from a backup and report the problem.',
      );
    }
  }
}
