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
];
