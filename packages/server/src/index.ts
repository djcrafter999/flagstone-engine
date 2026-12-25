/**
 * Node host: sockets, sessions, replication, interest management and
 * storage. Accounts and admin arrive during M3.
 */

export {
  Accounts,
  type AccountsOptions,
  type AuthProvider,
  type AuthResult,
  hashToken,
  passwordProvider,
  type SessionResult,
} from './accounts.ts';
export {
  type Actor,
  type AdminCommand,
  AdminCommands,
  type AdminHost,
  CORE_COMMANDS,
  type CommandResult,
  parseDuration,
} from './admin.ts';
export { chunksInView, InstanceChunks } from './chunks.ts';
export { attachConsole } from './console.ts';
export { clientContent, servableAssets } from './content.ts';
export type { EditorHostOptions, PlayHereResult } from './editor-http.ts';
export {
  type ConnectionHandle,
  GameServer,
  type GameServerOptions,
  type InspectResult,
  type PlayerInfo,
  type ServerConnection,
} from './game-server.ts';
export { type HostOptions, type RunningHost, startHost } from './host.ts';
export {
  type EditOutcome,
  type EditorRef,
  type EditorSchemas,
  LiveEditing,
  type LiveEditingOptions,
  type ProjectWriter,
} from './live-editing.ts';
export { CONFIG_FILE } from './load.ts';
export {
  type CharacterInfo,
  defineServer,
  ModuleHost,
  type ModuleHostOptions,
  ModuleSetupError,
  type PlacedChange,
  type PlacedOf,
  type ServerContext,
  type ServerModule,
} from './module-host.ts';
export type { ModuleStore } from './module-stores.ts';
export { followPlaced } from './placed-markers.ts';
export {
  folderWriter,
  gameValidateOptions,
  loadGame,
  loadScripts,
  type OpenProjectResult,
  openProject,
  pngSize,
  readProjectSource,
  writeProjectFiles,
} from './project-files.ts';
export {
  type ApplyProjectResult,
  applyProject,
  type ReloadResult,
  reloadGame,
  type TemplateCell,
  worldSync,
} from './reload.ts';
export { MIGRATIONS, type Migration } from './storage/migrations.ts';
export { type MigrationStatus, SqliteStorage, type SqliteStorageOptions, StorageError } from './storage/sqlite.ts';
export {
  type Account,
  type AuditEntry,
  type CharacterRecord,
  type CharacterSave,
  type EditLogEntry,
  type InstanceRecord,
  type InstanceSave,
  type ModuleStoreSave,
  type NewAuditEntry,
  type NewCharacter,
  type NewEditLogEntry,
  PERMANENT_BAN,
  type Place,
  ROLES,
  type Role,
  type SaveBatch,
  type SavedComponent,
  type SavedComponents,
  type SavedEntity,
  type SavedTileCell,
  type SavedTileOverride,
  type Session,
  type Storage,
} from './storage/storage.ts';
export { type TickStats, TickTimes } from './tick-stats.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/server';
