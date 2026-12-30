/** One schema change. Versions start at 1 and never change once released. */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

/**
 * The database schema, as an ordered list of migrations (02-architecture.md,
 * "Storage tables"). Add new migrations at the end; never edit a released one.
 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial tables',
    sql: `
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  credential TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'player',
  created_at INTEGER NOT NULL,
  banned_until INTEGER,
  ban_reason TEXT
);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_account ON sessions(account_id);
CREATE TABLE characters (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  map_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  floor INTEGER NOT NULL,
  components TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  saved_at INTEGER NOT NULL
);
CREATE INDEX characters_account ON characters(account_id);
CREATE TABLE instances (
  map_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (map_id, instance)
);
CREATE TABLE instance_entities (
  map_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  floor INTEGER NOT NULL,
  components TEXT NOT NULL,
  PRIMARY KEY (map_id, instance, entity_key),
  FOREIGN KEY (map_id, instance) REFERENCES instances(map_id, instance) ON DELETE CASCADE
);
CREATE TABLE instance_tile_overrides (
  map_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  floor INTEGER NOT NULL,
  layer TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  tile INTEGER NOT NULL,
  PRIMARY KEY (map_id, instance, floor, layer, x, y),
  FOREIGN KEY (map_id, instance) REFERENCES instances(map_id, instance) ON DELETE CASCADE
);
CREATE TABLE module_kv (
  module TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (module, key)
);
CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  account_id INTEGER,
  actor TEXT NOT NULL,
  command TEXT NOT NULL,
  args TEXT NOT NULL,
  ok INTEGER NOT NULL,
  result TEXT NOT NULL
);
CREATE INDEX audit_log_at ON audit_log(at);
`,
  },
  {
    version: 2,
    name: 'edit log',
    sql: `
CREATE TABLE edit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  account_id INTEGER,
  actor TEXT NOT NULL,
  label TEXT NOT NULL,
  target TEXT,
  ops TEXT NOT NULL
);
CREATE INDEX edit_log_at ON edit_log(at);
`,
  },
  {
    // AUTOINCREMENT: SQLite else gives a new character the ID of the newest one once that is deleted, and
    // with it every module record kept under `char:<id>`. It can only be set on a new table.
    // The gap of 1,000 is for characters deleted before: how high their IDs went is not known.
    // A database without accounts never had any.
    version: 3,
    name: 'character IDs are never used again',
    sql: `
CREATE TABLE characters_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  map_id TEXT NOT NULL,
  instance TEXT NOT NULL,
  x INTEGER NOT NULL,
  y INTEGER NOT NULL,
  floor INTEGER NOT NULL,
  components TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  saved_at INTEGER NOT NULL
);
INSERT INTO characters_new (id, account_id, name, map_id, instance, x, y, floor, components, created_at, saved_at)
  SELECT id, account_id, name, map_id, instance, x, y, floor, components, created_at, saved_at FROM characters;
DROP TABLE characters;
ALTER TABLE characters_new RENAME TO characters;
UPDATE sqlite_sequence SET seq = seq + 1000 WHERE name = 'characters' AND EXISTS (SELECT 1 FROM accounts);
CREATE INDEX characters_account ON characters(account_id);
`,
  },
];
