/**
 * Storage interface. Everything the server persists goes through it;
 * `SqliteStorage` is the implementation. Methods are synchronous: SQLite
 * runs in-process and every save is one short transaction.
 * Times are milliseconds since the epoch and are passed in by the caller.
 */

export type Role = 'player' | 'moderator' | 'admin';
/** Every role, lowest first. */
export const ROLES: readonly Role[] = ['player', 'moderator', 'admin'];

/** A stored account. */
export interface Account {
  readonly id: number;
  readonly username: string;
  /** Owned by the auth provider (for the password provider: a scrypt hash). */
  readonly credential: string;
  readonly role: Role;
  readonly createdAt: number;
  /** Ban end; `PERMANENT_BAN` for a ban without end; null if not banned. */
  readonly bannedUntil: number | null;
  readonly banReason: string | null;
}

/** A stored login session. */
export interface Session {
  /** SHA-256 of the token; the token itself is never stored. */
  readonly tokenHash: string;
  readonly accountId: number;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** Where an entity stands. */
export interface Place {
  readonly mapId: string;
  readonly instance: string;
  readonly x: number;
  readonly y: number;
  readonly floor: number;
}

/** A persisted component: its data and the schema version it was saved with. */
export interface SavedComponent {
  readonly version: number;
  readonly data: unknown;
}

/** An entity's persisted components, by component ID. */
export type SavedComponents = Readonly<Record<string, SavedComponent>>;

/** A stored character: whose it is, where it is and its components. */
export interface CharacterRecord extends Place {
  readonly id: number;
  readonly accountId: number;
  readonly name: string;
  readonly components: SavedComponents;
  readonly createdAt: number;
  readonly savedAt: number;
}

/** A character to store for the first time. */
export interface NewCharacter extends Place {
  readonly accountId: number;
  readonly name: string;
  readonly components: SavedComponents;
}

/** A character's place and components, as each save writes them. */
export interface CharacterSave extends Place {
  readonly id: number;
  readonly components: SavedComponents;
}

/** An entity saved with its map instance. */
export interface SavedEntity {
  /** Stable key within the instance (e.g. the entity's content ID). */
  readonly key: string;
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly components: SavedComponents;
}

/** A tile that differs from the map's own in a saved instance. */
export interface SavedTileOverride {
  readonly floor: number;
  readonly layer: string;
  readonly x: number;
  readonly y: number;
  readonly tile: number;
}

/** Which tile of an instance, without its value. */
export type SavedTileCell = Omit<SavedTileOverride, 'tile'>;

/**
 * What to write of an instance. `entities` and `tiles` hold the whole state;
 * `entityChanges` and `tileChanges` hold only what changed since the last
 * save, and are sent only to a storage that says `savesChanges`.
 */
export interface InstanceSave {
  readonly mapId: string;
  readonly instance: string;
  /** Replaces every saved entity of the instance; omit to leave them. */
  readonly entities?: readonly SavedEntity[];
  /** Replaces every saved tile override of the instance; omit to leave them. */
  readonly tiles?: readonly SavedTileOverride[];
  /** Saved entities to add or replace by key, and keys to remove; every other one stays. */
  readonly entityChanges?: { readonly set: readonly SavedEntity[]; readonly removed: readonly string[] };
  /** Tile overrides to add or replace, and cells whose override goes; every other one stays. */
  readonly tileChanges?: { readonly set: readonly SavedTileOverride[]; readonly removed: readonly SavedTileCell[] };
}

/** The saved state of one map instance. */
export interface InstanceRecord {
  readonly mapId: string;
  readonly instance: string;
  readonly savedAt: number;
  readonly entities: readonly SavedEntity[];
  readonly tiles: readonly SavedTileOverride[];
}

/** One admin command in the audit log. */
export interface AuditEntry {
  readonly id: number;
  readonly at: number;
  /** Null for the server console and the local admin endpoint. */
  readonly accountId: number | null;
  /** Who ran it, as shown in logs: a username, `console` or `cli`. */
  readonly actor: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly ok: boolean;
  readonly result: string;
}

/** An audit entry before the storage gives it an ID. */
export type NewAuditEntry = Omit<AuditEntry, 'id'>;

/** One applied live edit (06-editor.md): who, when, which instance (null: the template) and the operations. */
export interface EditLogEntry {
  readonly id: number;
  readonly at: number;
  readonly accountId: number | null;
  readonly actor: string;
  /** What the editor called the step (`Brush`, `Undo: Brush`, ...). */
  readonly label: string;
  /** `<map>#<instance>` for an instance edit; null for the template. */
  readonly target: string | null;
  readonly ops: readonly unknown[];
}

/** An edit log entry before the storage gives it an ID. */
export type NewEditLogEntry = Omit<EditLogEntry, 'id'>;

/**
 * Unsaved writes of the modules' key-value stores (`ctx.savedStore`), at
 * most one per key. Sent only to a storage that says `savesStore`.
 */
export interface ModuleStoreSave {
  /** Keys to add or replace, with their JSON values. */
  readonly set: readonly { readonly module: string; readonly key: string; readonly value: unknown }[];
  readonly removed: readonly { readonly module: string; readonly key: string }[];
}

/** One batch written in a single transaction: a save loses all or nothing. */
export interface SaveBatch {
  readonly characters?: readonly CharacterSave[];
  readonly instances?: readonly InstanceSave[];
  readonly store?: ModuleStoreSave;
}

/** Where the server keeps accounts, characters, saves and logs. `SqliteStorage` implements it. */
export interface Storage {
  // accounts
  createAccount(a: { username: string; credential: string; role: Role; now: number }): Account | 'name_taken';
  accountById(id: number): Account | undefined;
  accountByName(username: string): Account | undefined;
  setRole(accountId: number, role: Role): void;
  setCredential(accountId: number, credential: string): void;
  /** `until` null lifts the ban. */
  setBan(accountId: number, until: number | null, reason: string | null): void;
  accountCount(): number;

  // sessions
  createSession(s: Session): void;
  sessionByHash(tokenHash: string): Session | undefined;
  deleteSession(tokenHash: string): void;
  deleteAccountSessions(accountId: number): void;
  /** Removes expired sessions; returns how many. */
  deleteExpiredSessions(now: number): number;

  // characters
  listCharacters(accountId: number): readonly CharacterRecord[];
  characterById(id: number): CharacterRecord | undefined;
  characterByName(name: string): CharacterRecord | undefined;
  createCharacter(c: NewCharacter, now: number): CharacterRecord | 'name_taken';
  deleteCharacter(id: number): void;

  // world saves
  /**
   * True if `save` applies `entityChanges` and `tileChanges`. Without it the
   * server sends the whole state of every changed instance.
   */
  readonly savesChanges?: boolean;
  /**
   * True if `save` writes the batch's `store`. Without it the server writes
   * `ctx.savedStore` at once with `kvSet` and `kvDelete`, as `ctx.store`.
   */
  readonly savesStore?: boolean;
  /** Writes the batch's records in order, all of them or none. */
  save(batch: SaveBatch, now: number): void;
  loadInstance(mapId: string, instance: string): InstanceRecord | undefined;
  listInstances(): readonly { mapId: string; instance: string; savedAt: number }[];
  /** Forgets an instance's saved tiles and entities. Returns false if nothing was saved. */
  deleteInstance(mapId: string, instance: string): boolean;

  // module key-value store
  kvGet(module: string, key: string): unknown;
  kvSet(module: string, key: string, value: unknown): void;
  kvDelete(module: string, key: string): void;
  kvKeys(module: string, prefix?: string): readonly string[];

  // audit log
  appendAudit(e: NewAuditEntry): AuditEntry;
  /** Newest first; `before` (an entry ID) pages back. */
  listAudit(options?: { limit?: number; command?: string; before?: number }): readonly AuditEntry[];

  // edit log
  appendEdit(e: NewEditLogEntry): EditLogEntry;
  /** Newest first; `before` (an entry ID) pages back. */
  listEdits(options?: { limit?: number; before?: number }): readonly EditLogEntry[];

  /** Copies the database to `path` while it stays usable. */
  backup(path: string): Promise<void>;
  close(): void;
}

/** `bannedUntil` of a ban without an end. */
export const PERMANENT_BAN = Number.MAX_SAFE_INTEGER;
