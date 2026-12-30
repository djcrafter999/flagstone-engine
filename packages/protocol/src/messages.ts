import { z } from 'zod';

/** Bumped on any incompatible change to message shapes. */
export const PROTOCOL_VERSION = 4;
/** Largest inbound message the server accepts (04-protocol.md). */
export const MAX_INBOUND_BYTES = 64 * 1024;
/** Largest inbound message from an editor session (edits can carry whole maps). */
export const MAX_EDITOR_INBOUND_BYTES = 8 * 1024 * 1024;
/** Chunk edge in tiles. */
export const CHUNK_SIZE = 32;

const int = z.number().int();
const nonNegative = int.min(0);

/** A character name: 1-16 letters, digits or `_`; unique on the server without regard to case. */
export const CharacterNameSchema = z.string().regex(/^[A-Za-z0-9_]{1,16}$/, 'Use 1-16 letters, digits or _.');

/** A character as listed in `welcome` and `characters`. */
export const CharacterSummarySchema = z.strictObject({ id: int.positive(), name: z.string(), mapId: z.string() });
export type CharacterSummary = z.output<typeof CharacterSummarySchema>;

/** What an account may do, lowest first. */
export const RoleSchema = z.enum(['player', 'moderator', 'admin']);

/** An entity's replicated components by component ID. Values are checked by the receiver. */
export const ComponentsSchema = z.record(z.string(), z.unknown());
/** An entity's ID and the components sent for it, by component ID. */
export const EntitySnapshotSchema = z.strictObject({ id: int.positive(), c: ComponentsSchema });
export type EntitySnapshot = z.output<typeof EntitySnapshotSchema>;

/** A chunk of a floor (`cx`, `cy` count chunks, not tiles) and the hash of its tiles. */
export const ChunkRefSchema = z.strictObject({ floor: int, cx: nonNegative, cy: nonNegative, hash: z.string() });
export type ChunkRef = z.output<typeof ChunkRefSchema>;
/** Which chunk of a floor: `cx` and `cy` count chunks, not tiles. */
export const ChunkKeySchema = z.strictObject({ floor: int, cx: nonNegative, cy: nonNegative });
export type ChunkKey = z.output<typeof ChunkKeySchema>;

// Client -> server

/** The first message of a connection: the protocol version, the game and who is connecting. */
export const HelloSchema = z.strictObject({
  t: z.literal('hello'),
  protocol: int,
  gameId: z.string().max(64),
  /** From `POST /auth/login` or `/auth/register`. */
  token: z.string().min(1).max(256),
  /**
   * `editor`: a live editor or admin panel session (06-editor.md); needs a
   * moderator or admin account, has no character and does not replace the
   * account's other connections. Default `play`.
   */
  mode: z.enum(['play', 'editor']).optional(),
  /** Editor sessions: the browser tab, so undo history survives a reload of the page. */
  tab: z.string().min(1).max(64).optional(),
});
/** Create a character on this account; answered with `characters`. */
export const CreateCharacterSchema = z.strictObject({ t: z.literal('createCharacter'), name: z.string().max(64) });
/** Play this character; answered with `enter`. */
export const SelectCharacterSchema = z.strictObject({ t: z.literal('selectCharacter'), id: int.positive() });
/** Delete this character for good; answered with `characters`. */
export const DeleteCharacterSchema = z.strictObject({ t: z.literal('deleteCharacter'), id: int.positive() });
/**
 * What the player wants to do: an intent's name and data. Answered with `ack` or `reject` for the
 * same `seq`.
 */
export const IntentMessageSchema = z.strictObject({
  t: z.literal('intent'),
  seq: nonNegative,
  name: z.string().min(1).max(64),
  data: z.unknown(),
});
/** Ask for the tiles of a chunk in view; answered with `chunk`. */
export const NeedChunkSchema = z.strictObject({
  t: z.literal('needChunk'),
  floor: int,
  cx: nonNegative,
  cy: nonNegative,
});
/** Answered with `pong` for the same `id`. */
export const PingSchema = z.strictObject({ t: z.literal('ping'), id: nonNegative });
/** An admin command line, e.g. `kick bob spamming`; answered with `commandResult`. */
export const CommandSchema = z.strictObject({ t: z.literal('command'), id: nonNegative, line: z.string().max(500) });

// Editor sessions (06-editor.md, live mode)

const RectSchema = z.strictObject({ x: nonNegative, y: nonNegative, w: int.positive(), h: int.positive() });
/** Where an edit goes: the map template (default) or one running instance's tile overrides. */
export const EditTargetSchema = z.strictObject({ instance: z.string().min(1).max(128) });
export type EditTarget = z.output<typeof EditTargetSchema>;
/** One undoable step of edit operations (`@flagstone-engine/schema` `EditOp`s, checked by the server). */
export const EditSchema = z.strictObject({
  t: z.literal('edit'),
  id: nonNegative,
  ops: z.array(z.unknown()).min(1).max(100_000),
  label: z.string().max(80).optional(),
  target: EditTargetSchema.optional(),
});
/** Undoes (or redoes) this editor's last step. */
export const EditStepSchema = z.strictObject({ t: z.literal('editStep'), id: nonNegative, redo: z.boolean() });
/** Where this editor's pointer and selection are, shown to the other editors; null: off the map. */
export const EditCursorSchema = z.strictObject({
  t: z.literal('editCursor'),
  cursor: z
    .strictObject({
      map: z.string().max(128),
      floor: int,
      x: int,
      y: int,
      selection: RectSchema.nullable(),
    })
    .nullable(),
});
/** What an admin panel can ask for. */
export const AdminQueryKindSchema = z.enum(['players', 'instances', 'audit', 'edits', 'stats']);
/** Admin panel data; answered with `adminInfo`. `before` pages the audit and edit logs (an entry ID). */
export const AdminQuerySchema = z.strictObject({
  t: z.literal('adminQuery'),
  id: nonNegative,
  what: AdminQueryKindSchema,
  before: int.positive().optional(),
});

/** Every message a client can send. The server checks each one against it. */
export const ClientMessageSchema = z.discriminatedUnion('t', [
  EditSchema,
  EditStepSchema,
  EditCursorSchema,
  AdminQuerySchema,
  HelloSchema,
  CreateCharacterSchema,
  SelectCharacterSchema,
  DeleteCharacterSchema,
  IntentMessageSchema,
  NeedChunkSchema,
  PingSchema,
  CommandSchema,
]);
export type ClientMessage = z.output<typeof ClientMessageSchema>;

// Server -> client

/** The answer to `hello`: the server's tick rate, the account and its characters. */
export const WelcomeSchema = z.strictObject({
  t: z.literal('welcome'),
  protocol: int,
  gameId: z.string(),
  tickRate: int.positive(),
  serverTick: nonNegative,
  account: z.strictObject({ name: z.string(), role: RoleSchema }),
  characters: z.array(CharacterSummarySchema),
  /** A character still in the world from an earlier connection: `enter` follows without `selectCharacter`. */
  resumed: int.positive().nullable(),
  modules: z.array(z.strictObject({ id: z.string(), version: z.string() })),
});
/** The account's characters after a create or delete. */
export const CharactersSchema = z.strictObject({
  t: z.literal('characters'),
  characters: z.array(CharacterSummarySchema),
});
/** Something went wrong. After a `fatal` one the server closes the connection. */
export const ErrorMessageSchema = z.strictObject({
  t: z.literal('error'),
  code: z.string(),
  message: z.string(),
  fatal: z.boolean(),
});
/**
 * The player is on a map now: the map, everything in view, and which chunks to draw. `self` is
 * their entity.
 */
export const EnterSchema = z.strictObject({
  t: z.literal('enter'),
  mapId: z.string(),
  instance: z.string(),
  self: int.positive(),
  tick: nonNegative,
  map: z.strictObject({
    width: int.positive(),
    height: int.positive(),
    tileSize: int.positive(),
    floors: z.array(int).min(1),
    /** Tileset IDs in order; chunk tiles are global IDs through this list, as in map files. */
    tilesets: z.array(z.string()),
    layers: z.array(z.strictObject({ id: z.string(), pass: z.enum(['ground', 'sorted', 'overhead']) })),
    /** The map's `properties` (lighting, weather and music settings for client modules). */
    properties: z.record(z.string(), z.unknown()).default({}),
  }),
  entities: z.array(EntitySnapshotSchema),
  chunkRefs: z.array(ChunkRefSchema),
});
/** What changed in view during a tick: entities that came, changed or left. */
export const DeltaSchema = z.strictObject({
  t: z.literal('delta'),
  tick: nonNegative,
  enter: z.array(EntitySnapshotSchema),
  /** Changed components only, each replaced whole. */
  update: z.array(EntitySnapshotSchema),
  leave: z.array(int.positive()),
});
/** The tiles of one chunk. */
export const ChunkSchema = z.strictObject({
  t: z.literal('chunk'),
  floor: int,
  cx: nonNegative,
  cy: nonNegative,
  hash: z.string(),
  /** Per layer, CHUNK_SIZE * CHUNK_SIZE global tile IDs, row-major; 0 is empty or outside the map. */
  layers: z.array(z.strictObject({ id: z.string(), tiles: z.array(nonNegative) })),
});
/** Chunks that came into or left the player's view. Fetch new ones with `needChunk` unless cached by hash. */
export const ChunkRefsSchema = z.strictObject({
  t: z.literal('chunkRefs'),
  add: z.array(ChunkRefSchema),
  drop: z.array(ChunkKeySchema),
});
/** The current map's `properties` changed (a live edit or hot reload). */
export const MapPropertiesSchema = z.strictObject({
  t: z.literal('mapProperties'),
  properties: z.record(z.string(), z.unknown()),
});
/** Tile changes inside one chunk in view; `hash` is the chunk's hash after them. Tiles are as in `chunk`. */
export const TilesSchema = z.strictObject({
  t: z.literal('tiles'),
  floor: int,
  cx: nonNegative,
  cy: nonNegative,
  hash: z.string(),
  tiles: z.array(z.strictObject({ x: nonNegative, y: nonNegative, layer: z.string(), tile: nonNegative })),
});
/** Something happened in view, or was sent to this player: an event's name and data. */
export const EventMessageSchema = z.strictObject({ t: z.literal('event'), name: z.string(), data: z.unknown() });
/** The intent `seq` was accepted. */
export const AckSchema = z.strictObject({ t: z.literal('ack'), seq: nonNegative });
/** The intent `seq` was refused. `code` is a stable reason, such as `blocked`. */
export const RejectSchema = z.strictObject({ t: z.literal('reject'), seq: nonNegative, code: z.string() });
/** The answer to `ping`, with the server's tick. */
export const PongSchema = z.strictObject({ t: z.literal('pong'), id: nonNegative, serverTick: nonNegative });
/** The server ends the session, and why. */
export const KickSchema = z.strictObject({ t: z.literal('kick'), reason: z.string() });
/** The answer to `command`: what the command printed. */
export const CommandResultSchema = z.strictObject({
  t: z.literal('commandResult'),
  id: nonNegative,
  ok: z.boolean(),
  output: z.string(),
});

const ProblemSchema = z.strictObject({
  code: z.string(),
  severity: z.enum(['error', 'warning']),
  file: z.string().optional(),
  line: z.number().optional(),
  path: z.string(),
  message: z.string(),
  fix: z.string(),
});
/** The answer to `edit` or `editStep`. `version` counts applied changes to the project. */
export const EditResultSchema = z.strictObject({
  t: z.literal('editResult'),
  id: nonNegative,
  ok: z.boolean(),
  /** Refused: why. Applied: the project's problems now. */
  problems: z.array(ProblemSchema),
  /** Files written to the game folder (none when the server has no folder or for instance edits). */
  files: z.array(z.string()),
  version: nonNegative,
  canUndo: z.boolean(),
  canRedo: z.boolean(),
});
/** Another editor's applied step, in server order. */
export const EditsSchema = z.strictObject({
  t: z.literal('edits'),
  by: z.string(),
  ops: z.array(z.unknown()),
  target: EditTargetSchema.nullable(),
  version: nonNegative,
});
/** One editor at work: their session, name, colour and cursor (null: not over a map). */
export const EditorPresenceSchema = z.strictObject({
  session: int.positive(),
  name: z.string(),
  color: z.string(),
  cursor: EditCursorSchema.shape.cursor,
});
/** Everyone editing now, with their cursors; sent to editors whenever it changes. */
export const EditPresenceSchema = z.strictObject({
  t: z.literal('editPresence'),
  self: int.positive(),
  editors: z.array(EditorPresenceSchema),
});
/** The project changed outside the editors (files on disk, a world rebuild): fetch it again. */
export const ProjectChangedSchema = z.strictObject({
  t: z.literal('projectChanged'),
  version: nonNegative,
  /** Files changed by something other than the editors. */
  external: z.array(z.string()),
  /** Undo steps dropped because their files changed. */
  droppedSteps: nonNegative,
});
/** The answer to `adminQuery`. The shape of `data` depends on `what`. */
export const AdminInfoSchema = z.strictObject({
  t: z.literal('adminInfo'),
  id: nonNegative,
  what: AdminQueryKindSchema,
  data: z.unknown(),
});

/** Every message the server can send. */
export const ServerMessageSchema = z.discriminatedUnion('t', [
  EditResultSchema,
  EditsSchema,
  EditPresenceSchema,
  ProjectChangedSchema,
  AdminInfoSchema,
  WelcomeSchema,
  CharactersSchema,
  ErrorMessageSchema,
  EnterSchema,
  DeltaSchema,
  ChunkSchema,
  ChunkRefsSchema,
  TilesSchema,
  MapPropertiesSchema,
  EventMessageSchema,
  AckSchema,
  RejectSchema,
  PongSchema,
  KickSchema,
  CommandResultSchema,
]);
export type ServerMessage = z.output<typeof ServerMessageSchema>;

/** The message with type `T`. */
export type MessageOf<M extends { t: string }, T extends M['t']> = Extract<M, { t: T }>;
