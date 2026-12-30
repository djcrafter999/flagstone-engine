import {
  CHUNK_SIZE,
  CharacterNameSchema,
  type CharacterSummary,
  type ChunkKey,
  type ClientMessage,
  type CodecName,
  type EntitySnapshot,
  type Frame,
  type MessageOf,
  PROTOCOL_VERSION,
  type ServerMessage,
  serverCodecs,
} from '@flagstone-engine/protocol';
import type { EntityId, GameConfig, MapId, Project } from '@flagstone-engine/schema';
import {
  type AnyScriptDef,
  createWorld,
  type GuardFailure,
  type MapInstance,
  PlayerControlled,
  Position,
  spawnCharacter,
  TileChangedEvent,
  Transient,
  Unsaved,
  type World,
  type WorldTickResult,
} from '@flagstone-engine/sim';
import { Accounts } from './accounts.ts';
import { type Actor, AdminCommands, type AdminHost, type CommandResult } from './admin.ts';
import { chunkKeyString, chunksInView, InstanceChunks } from './chunks.ts';
import { InstanceSaves, withSaves } from './instance-saves.ts';
import { type EditorRef, LiveEditing, type ProjectWriter } from './live-editing.ts';
import { ModuleHost } from './module-host.ts';
import { ModuleStores } from './module-stores.ts';
import { captureComponents, restoreComponents } from './persistence.ts';
import { SqliteStorage } from './storage/sqlite.ts';
import type { CharacterRecord, CharacterSave, InstanceSave, Role, SavedComponent, Storage } from './storage/storage.ts';
import { type TickStats, TickTimes } from './tick-stats.ts';

/** The server's view of one transport connection. */
export interface ServerConnection {
  send(frame: Frame): void;
  close(reason: string): void;
  /** The codec the client asked for (`/ws?codec=`). Default: JSON. */
  readonly codec?: CodecName;
}

/** What a transport calls into for one connection. */
export interface ConnectionHandle {
  receive(frame: Frame): void;
  closed(): void;
}

/** What a game server runs with. Only `project` is needed. */
export interface GameServerOptions {
  /** A loaded project without validation errors (`openProject`). */
  readonly project: Project;
  readonly seed?: number;
  /** The game's scripts (`openProject(...).scripts`). */
  readonly scripts?: readonly AnyScriptDef[];
  /** Invalid messages tolerated before the connection is dropped. */
  readonly maxInvalidMessages?: number;
  readonly idleTimeoutMs?: number;
  /** Intent token bucket per connection (04-protocol.md: 30/s, burst 60). */
  readonly intentsPerSecond?: number;
  readonly intentBurst?: number;
  /**
   * Message bucket per connection for every message type:
   * a connection that empties it is kicked with `flooding`. Default 100/s, burst 200.
   */
  readonly messagesPerSecond?: number;
  readonly messageBurst?: number;
  /** Where accounts, characters and saves live. Default: a new in-memory database. */
  readonly storage?: Storage;
  /** Default: `new Accounts({storage, config})`. */
  readonly accounts?: Accounts;
  /** Wall clock in ms for save times and sessions; tests pass their own. */
  readonly now?: () => number;
  /** Called with one line per notable event (saves, load problems). */
  readonly log?: (line: string) => void;
  /** Where live edits are written back (the game folder in `flagstone dev`). Without one, edits stay in memory. */
  readonly writer?: ProjectWriter;
  /** A live edit changed definitions the client draws with (tilesets, sprites): pages need new content. */
  readonly onContentChanged?: () => void;
  /** A live edit changed a map's shape or added or removed a map: the world needs a rebuild. */
  readonly onRestartNeeded?: (reasons: readonly string[]) => void;
}

/** How often a failing guard is logged, per intent. */
const GUARD_FAILURE_LOG_MS = 60_000;

/** Colours for editors' cursors, by session. */
const EDITOR_COLORS = ['#e6194b', '#3cb44b', '#4363d8', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#bfef45'];

interface Session {
  readonly id: number;
  readonly conn: ServerConnection;
  readonly codecs: ReturnType<typeof serverCodecs>;
  /**
   * `lingering`: the connection is gone but the character waits for a
   * reconnect until `lingerUntil`. `editing`: a live editor or admin panel
   * session (no character).
   */
  state: 'handshake' | 'lobby' | 'playing' | 'lingering' | 'editing' | 'closed';
  /** Editor sessions: the browser tab and where its pointer is. */
  tab: string;
  cursor: MessageOf<ClientMessage, 'editCursor'>['cursor'];
  lingerUntil: number;
  /** The character's name while playing, else the account's. */
  name: string;
  accountId: number | null;
  accountName: string;
  role: Role;
  characterId: number | null;
  /** Saved components this server could not use, written back on save. */
  kept: Record<string, SavedComponent>;
  /** A persisted component changed since the last save. */
  dirty: boolean;
  entity: EntityId | null;
  instance: MapInstance | null;
  readonly known: Set<number>;
  /** Chunks in view, by `floor/cx/cy`. */
  readonly view: Map<string, ChunkKey>;
  invalid: number;
  tokens: number;
  /** Message bucket for all message types. */
  messages: number;
  lastSeenTick: number;
}

/** What `flagstone inspect` gets back. */
export type InspectResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: string; readonly fix: string };

/** Public facts about a connected player. */
export interface PlayerInfo {
  /** False while the character lingers after a disconnect. */
  readonly online: boolean;
  readonly name: string;
  readonly account: string;
  readonly role: Role;
  readonly characterId: number;
  readonly entity: EntityId;
  readonly mapId: string;
  /** The instance key, `<map>#<instance>`. */
  readonly instance: string;
}

/**
 * The authoritative game host, independent of the transport. A transport
 * (WebSocket, or testkit's in-memory pipe) opens connections and calls
 * `tick()` on its own clock.
 */
export class GameServer {
  readonly world: World;
  readonly project: Project;
  readonly config: GameConfig;
  readonly storage: Storage;
  readonly accounts: Accounts;
  /** Admin commands; modules add theirs. */
  readonly commands = new AdminCommands();
  /** The config's modules, set up in dependency order. */
  readonly modules: ModuleHost;
  /** Live editing (06-editor.md): edits from editor sessions. */
  readonly live: LiveEditing;
  /** When the server started, on the wall clock (for the admin panel). */
  private readonly startedAt: number;
  /**
   * Called by the `shutdown` command after everything is saved. The host
   * sets it to stop the process; by default the server just closes.
   */
  onShutdown: (reason: string) => void = (reason) => this.close(reason);
  private pendingShutdown: string | null = null;
  private readonly adminHost: AdminHost;
  private readonly ownsStorage: boolean;
  private readonly now: () => number;
  private readonly tickTimes = new TickTimes();
  private readonly log: (line: string) => void;
  /** When a failing guard was last logged, by intent name. */
  private readonly guardFailures = new Map<string, number>();
  private readonly saveTicks: number;
  private readonly lingerTicks: number;
  /** What each running instance has to save, by instance key. */
  private readonly instanceSaves = new Map<string, InstanceSaves>();
  /** Records of characters that left and instances that closed, written with the next save. */
  private readonly pendingCharacters = new Map<number, CharacterSave>();
  private readonly pendingInstances = new Map<string, InstanceSave[]>();
  /** The modules' key-value stores, with the `savedStore` writes the next save commits. */
  private readonly stores: ModuleStores;
  /**
   * A tick is running, or the server is starting: saves asked for now wait
   * for the end of the (first) tick, when every change is tracked.
   */
  private ticking = true;
  private saveAtTickEnd = false;
  private readonly sessions = new Map<number, Session>();
  private readonly byEntity = new Map<EntityId, Session>();
  private readonly chunks = new Map<string, InstanceChunks>();
  private readonly viewRadius: number;
  private nextSession = 1;
  private readonly maxInvalid: number;
  private readonly idleTicks: number;
  private readonly refillPerTick: number;
  private readonly burst: number;
  private readonly messageRefillPerTick: number;
  private readonly messageBurst: number;

  constructor(options: GameServerOptions) {
    this.project = options.project;
    this.config = options.project.config;
    this.world = createWorld({ project: options.project, seed: options.seed ?? 1 });
    this.world.intents.onGuardFailed((failure) => this.logGuardFailure(failure));
    this.viewRadius = this.config.viewRadius;
    this.maxInvalid = options.maxInvalidMessages ?? 10;
    this.idleTicks = this.world.ticksFor(options.idleTimeoutMs ?? 60_000);
    this.refillPerTick = (options.intentsPerSecond ?? 30) / this.world.tickRate;
    this.burst = options.intentBurst ?? 60;
    this.messageRefillPerTick = (options.messagesPerSecond ?? 100) / this.world.tickRate;
    this.messageBurst = options.messageBurst ?? 200;
    this.ownsStorage = options.storage === undefined;
    this.storage = options.storage ?? new SqliteStorage({ path: ':memory:' });
    this.stores = new ModuleStores(this.storage);
    this.now = options.now ?? Date.now;
    this.log = options.log ?? (() => {});
    this.accounts = options.accounts ?? new Accounts({ storage: this.storage, config: this.config, now: this.now });
    this.saveTicks = this.world.ticksFor(this.config.server.saveIntervalMs);
    this.lingerTicks = this.config.server.lingerMs === 0 ? 0 : this.world.ticksFor(this.config.server.lingerMs);
    this.adminHost = this.makeAdminHost();
    for (const script of options.scripts ?? []) this.world.scripts.register(script);
    // Before the modules' listeners: they find the saved state of a new copy in place. Copies that
    // exist by the end of the modules' setup are restored then, once every component is known.
    let booted = false;
    this.world.instances.onCreated((instance) => {
      if (booted) this.restoreInstance(instance);
    });
    this.modules = new ModuleHost(this.config.modules, {
      project: this.project,
      world: this.world,
      storage: this.storage,
      stores: this.stores,
      commands: this.commands,
      log: this.log,
      configFile: this.project.configFile,
      players: () => this.players(),
      notify: (name, data, to) => {
        const targets = new Set(to === 'all' ? [] : to);
        for (const session of this.sessions.values())
          if (session.state === 'playing' && (to === 'all' || (session.entity !== null && targets.has(session.entity))))
            this.send(session, { t: 'event', name, data });
      },
      saveNow: (entities) => this.saveCharacters(entities),
    });
    this.live = new LiveEditing(this, {
      ...(options.writer === undefined ? {} : { writer: options.writer }),
      now: this.now,
      log: this.log,
      ...(options.onContentChanged === undefined ? {} : { onContentChanged: options.onContentChanged }),
      ...(options.onRestartNeeded === undefined ? {} : { onRestartNeeded: options.onRestartNeeded }),
    });
    this.startedAt = this.now();
    for (const instance of this.world.instances.list()) this.restoreInstance(instance);
    booted = true;
    this.world.instances.onReleased((instance) => this.instanceReleased(instance));
    this.ticking = false;
  }

  /**
   * Runs an admin command line as `actor` (the console, the local admin
   * endpoint) and writes it to the audit log, allowed or not. After
   * `shutdown` the server is closed when this returns.
   */
  runCommand(line: string, actor: Actor): CommandResult {
    const result = this.execute(line, actor);
    this.flushShutdown();
    return result;
  }

  private execute(line: string, actor: Actor): CommandResult {
    const result = this.commands.run(line, actor, this.adminHost);
    if (result.command !== 'help') {
      try {
        this.storage.appendAudit({
          at: this.now(),
          accountId: actor.accountId,
          actor: actor.name,
          command: result.command,
          args: result.args,
          ok: result.ok,
          result: result.output,
        });
      } catch (e) {
        this.log(`audit log write failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.log(`${actor.name}: ${line.trim()} -> ${result.ok ? 'ok' : 'refused'}: ${result.output}`);
    return { ok: result.ok, output: result.output };
  }

  /**
   * Read-only queries for `flagstone inspect`: `players`, `instances`,
   * `ticks`, `at <x> <y> [floor] [map]`, `entity <id>`.
   */
  inspect(args: readonly string[]): InspectResult {
    const [what, ...rest] = args;
    const componentsOf = (instance: MapInstance, id: EntityId): Record<string, unknown> =>
      Object.fromEntries(instance.entities.componentsOf(id).map(([def, value]) => [def.id, value]));
    switch (what) {
      case 'players':
        return {
          ok: true,
          result: this.players().map((p) => {
            const instance = this.byEntity.get(p.entity)?.instance;
            const pos = instance?.entities.get(p.entity, Position);
            return { ...p, x: pos?.x, y: pos?.y, floor: pos?.floor };
          }),
        };
      case 'instances':
        return {
          ok: true,
          result: this.world.instances.list().map((i) => ({
            key: i.key,
            mapId: i.mapId,
            instance: i.instanceKey,
            policy: i.map.meta.instancePolicy,
            persistence: i.map.meta.persistence,
            entities: i.entities.ids().length,
            tileOverrides: i.tileOverrides().length,
          })),
        };
      case 'at': {
        const [xs, ys, fs, map] = rest;
        const num = (v: string | undefined): number | null => (v !== undefined && /^-?\d+$/.test(v) ? Number(v) : null);
        const x = num(xs);
        const y = num(ys);
        const floor = fs === undefined ? 0 : num(fs);
        if (x === null || y === null || floor === null)
          return {
            ok: false,
            error: 'at needs <x> <y> [floor] [map].',
            fix: 'For example: inspect at 5 3 0 starter:town',
          };
        const mapId = (map ?? this.config.startMap) as MapId;
        const instance = this.world.instance(mapId);
        if (instance === undefined)
          return { ok: false, error: `No running instance of ${mapId}.`, fix: '`inspect instances` lists them.' };
        return {
          ok: true,
          result: {
            mapId,
            x,
            y,
            floor,
            tiles: instance.map.meta.layers.map((l) => ({ layer: l.id, tile: instance.tileAt(x, y, floor, l.id) })),
            entities: instance.index.at(x, y, floor).map((id) => ({ id, components: componentsOf(instance, id) })),
          },
        };
      }
      case 'entity': {
        const id = Number(rest[0]);
        const instance = this.world.instances.list().find((i) => i.entities.exists(id as EntityId));
        if (!Number.isInteger(id) || instance === undefined)
          return {
            ok: false,
            error: `No entity ${rest[0] ?? ''}.`,
            fix: '`inspect players` or `inspect at x y` show IDs.',
          };
        return {
          ok: true,
          result: {
            id,
            mapId: instance.mapId,
            instance: instance.instanceKey,
            components: componentsOf(instance, id as EntityId),
          },
        };
      }
      case 'ticks':
        return { ok: true, result: { tickRate: this.world.tickRate, ...this.tickStats() } };
      default:
        return {
          ok: false,
          error: `Unknown query '${what ?? ''}'.`,
          fix: 'Queries: players, instances, ticks, at <x> <y> [floor] [map], entity <id>.',
        };
    }
  }

  /** Performs a shutdown the `shutdown` command asked for. */
  private flushShutdown(): void {
    const reason = this.pendingShutdown;
    if (reason === null) return;
    this.pendingShutdown = null;
    this.save(true);
    this.onShutdown(reason);
  }

  /** Logs a guard's error, at most once a minute per intent. */
  private logGuardFailure({ intent, error }: GuardFailure): void {
    const now = this.now();
    if (now - (this.guardFailures.get(intent) ?? Number.NEGATIVE_INFINITY) < GUARD_FAILURE_LOG_MS) return;
    this.guardFailures.set(intent, now);
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    this.log(`a guard failed on intent '${intent}', which was refused: ${detail}`);
  }

  /** Tells the players on a map that its `properties` changed (a live edit or hot reload). */
  mapPropertiesChanged(mapId: string): void {
    const map = this.project.maps.get(mapId);
    if (map === undefined) return;
    for (const session of this.sessions.values())
      if (session.state === 'playing' && session.instance?.mapId === mapId)
        this.send(session, { t: 'mapProperties', properties: map.meta.properties });
  }

  private findPlaying(name: string): Session | undefined {
    const lower = name.toLowerCase();
    return [...this.sessions.values()].find(
      (s) => (s.state === 'playing' || s.state === 'lingering') && s.name.toLowerCase() === lower,
    );
  }

  private makeAdminHost(): AdminHost {
    return {
      kickPlayer: (name, reason) => {
        const lower = name.toLowerCase();
        const matches = [...this.sessions.values()].filter(
          (s) => s.state !== 'closed' && (s.name.toLowerCase() === lower || s.accountName.toLowerCase() === lower),
        );
        for (const s of matches) this.kick(s, reason);
        return matches.length > 0;
      },
      onlineRole: (name) => {
        const lower = name.toLowerCase();
        return [...this.sessions.values()].find(
          (s) => s.state !== 'closed' && (s.name.toLowerCase() === lower || s.accountName.toLowerCase() === lower),
        )?.role;
      },
      accountByName: (name) => this.storage.accountByName(name),
      ban: (id, until, reason) => this.accounts.ban(id, until, reason),
      unban: (id) => this.accounts.unban(id),
      setRole: (id, role) => {
        this.accounts.setRole(id, role);
        for (const s of this.sessions.values()) if (s.accountId === id) s.role = role;
      },
      teleport: (name, to) => {
        const session = this.findPlaying(name);
        if (session?.instance == null || session.entity === null) return `Nobody called ${name} is playing.`;
        const mapId = to.map ?? session.instance.mapId;
        const map = this.project.maps.get(mapId);
        if (map === undefined) return `No map called ${mapId}.`;
        const floor = to.floor ?? session.instance.entities.get(session.entity, Position)?.floor ?? 0;
        if (
          to.x < 0 ||
          to.y < 0 ||
          to.x >= map.meta.width ||
          to.y >= map.meta.height ||
          !map.meta.floors.includes(floor)
        )
          return `(${to.x}, ${to.y}) floor ${floor} is outside ${mapId}.`;
        // Asked here, not at the end of the tick, so that the answer says whether the character moves.
        const target =
          mapId === session.instance.mapId
            ? session.instance
            : this.world.instances.resolve({
                map: mapId,
                entity: session.entity,
                character: session.instance.entities.get(session.entity, PlayerControlled)?.characterId ?? null,
                from: session.instance.instanceKey,
                reason: 'portal',
              });
        if (target === undefined)
          return `${mapId} has no room for ${name} right now: its instance policy '${map.meta.instancePolicy}' turned the character away.`;
        if (target.findFreeTile({ x: to.x, y: to.y, floor }) === null)
          return `${mapId} has no free tile on floor ${floor}.`;
        session.instance.requestTransfer(session.entity, { map: mapId, x: to.x, y: to.y, floor, instance: target });
        return true;
      },
      save: () => this.save(true),
      resetInstance: (mapId, key) => this.resetInstance(mapId, key),
      shutdown: (reason) => {
        this.pendingShutdown = reason;
      },
      now: () => this.now(),
    };
  }

  /**
   * Forgets an instance's saved state and puts the running instance back
   * to its template: tile overrides go, and so do saved entities (ground
   * items, placed objects). Players and NPCs stay.
   */
  resetInstance(mapId: string, key: string): true | string {
    if (!this.project.maps.has(mapId)) return `No map called ${mapId}.`;
    const instance = this.world.instance(mapId as MapId, key);
    const saved = this.storage.deleteInstance(mapId, key);
    this.pendingInstances.delete(`${mapId}#${key}`);
    if (instance === undefined) return saved ? true : `No instance ${mapId}#${key} is running or saved.`;
    for (const t of instance.tileOverrides()) instance.clearTile(t.x, t.y, t.floor, t.layer);
    for (const id of instance.entities.ids()) {
      if (instance.entities.has(id, PlayerControlled) || instance.entities.has(id, Transient)) continue;
      if (instance.entities.has(id, Unsaved)) continue;
      if (Object.keys(captureComponents(instance.entities, id)).length > 0) instance.entities.destroy(id);
    }
    this.instanceSaves.get(instance.key)?.reset();
    return true;
  }

  /** Connected players, by entity ID. */
  players(): PlayerInfo[] {
    return [...this.sessions.values()]
      .filter((s) => (s.state === 'playing' || s.state === 'lingering') && s.entity !== null && s.instance !== null)
      .map((s) => ({
        online: s.state === 'playing',
        name: s.name,
        account: s.accountName,
        role: s.role,
        characterId: s.characterId ?? 0,
        entity: s.entity as EntityId,
        mapId: s.instance?.mapId ?? '',
        instance: s.instance?.key ?? '',
      }))
      .sort((a, b) => a.entity - b.entity);
  }

  openConnection(conn: ServerConnection): ConnectionHandle {
    const session: Session = {
      id: this.nextSession++,
      conn,
      codecs: serverCodecs(conn.codec ?? 'json'),
      state: 'handshake',
      lingerUntil: 0,
      name: '',
      accountId: null,
      accountName: '',
      role: 'player',
      characterId: null,
      kept: {},
      dirty: false,
      entity: null,
      instance: null,
      known: new Set(),
      view: new Map(),
      invalid: 0,
      tokens: this.burst,
      messages: this.messageBurst,
      lastSeenTick: this.world.tick,
      tab: '',
      cursor: null,
    };
    this.sessions.set(session.id, session);
    return {
      receive: (frame) => this.receive(session, frame),
      closed: () => this.disconnected(session),
    };
  }

  /** Advances the world one tick and sends map changes, deltas, events, acks and rejects. */
  tick(): WorldTickResult {
    const started = performance.now();
    this.ticking = true;
    try {
      return this.runTick();
    } finally {
      this.ticking = false;
      this.tickTimes.record(performance.now() - started);
    }
  }

  /** Tick-time percentiles (ms) over the last minute or so of ticks. */
  /** Open connections (sessions in any state but lingering). */
  connectionCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.state !== 'lingering' && s.state !== 'closed') n++;
    return n;
  }

  tickStats(): TickStats {
    return this.tickTimes.stats();
  }

  private runTick(): WorldTickResult {
    // Live edits first, in arrival order; their tile changes go out with this tick.
    this.runEdits();
    const result = this.world.step();
    // A player who took a portal gets the new map first; the old map's observers see it leave in their delta.
    for (const t of result.transfers) {
      const session = this.byEntity.get(t.entity);
      if (session === undefined) continue;
      session.instance = t.to;
      session.dirty = true;
      if (session.state !== 'playing') continue;
      session.known.clear();
      this.sendEnter(session, t.to);
    }
    for (const r of result.instances) {
      this.trackDirty(r);
      const updated = new Map(r.changes.updated.map((u) => [u.id as number, u.components]));
      const tiles = this.tileMessages(r.instance, r.events);
      // Entities without a position are seen by everyone; find them once per instance.
      const unplaced = r.instance.entities.ids().filter((id) => !r.instance.entities.has(id, Position));
      // What observers see change on each entity, built once and shared by every session.
      const observed = new Map<number, Record<string, unknown> | null>();
      for (const session of this.sessions.values()) {
        if (session.state !== 'playing' || session.instance !== r.instance) continue;
        for (const m of tiles) if (session.view.has(chunkKeyString(m))) this.send(session, m);
        this.updateView(session, r.instance);
        this.sendDelta(session, r.instance, updated, result.tick, unplaced, observed);
        for (const event of r.events)
          if (event.broadcast && event.name !== TileChangedEvent.name)
            this.send(session, { t: 'event', name: event.name, data: event.data });
      }
      // Acks go after the delta, so a client that sees an ack already has the state it led to.
      for (const outcome of r.outcomes) {
        const session = this.byEntity.get(outcome.entity);
        if (session === undefined || session.state !== 'playing') continue;
        this.send(
          session,
          outcome.result.ok
            ? { t: 'ack', seq: outcome.seq }
            : { t: 'reject', seq: outcome.seq, code: outcome.result.code },
        );
      }
    }
    for (const session of this.sessions.values()) {
      session.tokens = Math.min(this.burst, session.tokens + this.refillPerTick);
      session.messages = Math.min(this.messageBurst, session.messages + this.messageRefillPerTick);
      if (session.state === 'lingering') {
        if (result.tick >= session.lingerUntil) this.drop(session);
      } else if (session.state !== 'closed' && result.tick - session.lastSeenTick > this.idleTicks)
        this.kick(session, 'idle');
    }
    if (this.saveAtTickEnd || result.tick % this.saveTicks === 0) {
      this.saveAtTickEnd = false;
      this.save();
    }
    return result;
  }

  /**
   * Writes unsaved characters and persistent instances in one transaction
   * (`all`: every playing character), with the records of characters that
   * left and instances that closed since the last save, and the modules'
   * `ctx.savedStore` writes. Returns how many
   * records were written. A failed save is logged and retried at the next
   * interval.
   *
   * Every save writes all unsaved changes, never some of them: an item that
   * moved between a character and the ground, or between two characters, is
   * saved on both sides or on neither, so a crash cannot lose or duplicate
   * it (docs/deploy.md, "What a crash loses").
   */
  save(all = false): number {
    return this.flush(all) ?? 0;
  }

  /** `save`, with null when the write failed. */
  private flush(all: boolean): number | null {
    const characters = new Map<number, CharacterSave>();
    const saved: Session[] = [];
    for (const session of this.sessions.values()) {
      if ((session.state !== 'playing' && session.state !== 'lingering') || !(all || session.dirty)) continue;
      const c = this.characterSave(session);
      if (c !== null) {
        characters.set(c.id, c);
        saved.push(session);
      }
    }
    // A character that left and came back is saved from its new session, never from the old record.
    const playing = new Set<number>();
    for (const session of this.sessions.values())
      if (session.characterId !== null && (session.state === 'playing' || session.state === 'lingering'))
        playing.add(session.characterId);
    for (const [id, c] of this.pendingCharacters) if (!playing.has(id) && !characters.has(id)) characters.set(id, c);
    // Closed instances first: one that opened again builds on what it left.
    const instances = [...this.pendingInstances.values()].flat();
    const trackers = [...this.instanceSaves.values()];
    for (const t of trackers) {
      const save = t.next(this.storage.savesChanges !== true);
      if (save !== null) instances.push(save);
    }
    const store = this.stores.next();
    const records = characters.size + instances.length + (store === null ? 0 : store.set.length + store.removed.length);
    if (records === 0) {
      for (const t of trackers) t.saved();
      return 0;
    }
    try {
      this.storage.save(
        { characters: [...characters.values()], instances, ...(store === null ? {} : { store }) },
        this.now(),
      );
    } catch (e) {
      this.log(`save failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    for (const session of saved) session.dirty = false;
    for (const t of trackers) t.saved();
    this.pendingCharacters.clear();
    this.pendingInstances.clear();
    this.stores.saved();
    return records;
  }

  /**
   * Saves some players' characters soon, with every other unsaved change
   * (`save`): at the end of the running tick, or now between ticks. Returns
   * false if a save between ticks failed (it is logged and retried at the
   * next interval).
   */
  saveCharacters(entities: readonly EntityId[]): boolean {
    for (const entity of entities) {
      const session = this.byEntity.get(entity);
      if (session !== undefined) session.dirty = true;
    }
    return this.saveSoon();
  }

  /** At the end of the running tick, or now between ticks; false if a save now failed. */
  private saveSoon(): boolean {
    if (this.ticking) {
      this.saveAtTickEnd = true;
      return true;
    }
    return this.flush(false) !== null;
  }

  /** Saves everything, then kicks every connection. Closes the storage if the server created it. */
  close(reason = 'shutdown'): void {
    this.save(true);
    for (const session of [...this.sessions.values()]) this.kick(session, reason);
    if (this.ownsStorage) this.storage.close();
  }

  /** Marks sessions whose character's persisted state changed this tick. Instances track their own (`InstanceSaves`). */
  private trackDirty(r: WorldTickResult['instances'][number]): void {
    const persisted = (ids: readonly string[]): boolean =>
      ids.some((id) => this.world.components.get(id)?.persist === true);
    for (const u of r.changes.updated) {
      const session = this.byEntity.get(u.id);
      if (session !== undefined && persisted(u.components)) session.dirty = true;
    }
  }

  private characterSave(session: Session): CharacterSave | null {
    const { instance, entity, characterId } = session;
    if (instance === null || entity === null || characterId === null) return null;
    const pos = instance.entities.get(entity, Position);
    if (pos === undefined) return null;
    return {
      id: characterId,
      mapId: instance.mapId,
      instance: instance.instanceKey,
      x: pos.x,
      y: pos.y,
      floor: pos.floor,
      components: captureComponents(instance.entities, entity, session.kept),
    };
  }

  /** Restores the saved tiles and entities of a new instance, if its map persists them, and tracks its changes. */
  private restoreInstance(instance: MapInstance): void {
    const saves = new InstanceSaves(instance);
    this.instanceSaves.set(instance.key, saves);
    // A character's change counts at once too, so a save between ticks has both sides of a moved item.
    instance.entities.watchChanges((id, def) => {
      const session = def.persist ? this.byEntity.get(id) : undefined;
      if (session !== undefined) session.dirty = true;
    });
    const { persistence } = instance.map.meta;
    if (!(persistence.tiles || persistence.entities)) return;
    const stored = this.storage.loadInstance(instance.mapId, instance.instanceKey);
    // It may have closed moments ago, with a save that is not written yet.
    saves.restore(withSaves(stored, this.pendingInstances.get(instance.key) ?? []), this.log);
  }

  /** An instance is going away: a persistent one saves its changes first. */
  private instanceReleased(instance: MapInstance): void {
    this.chunks.delete(instance.key);
    const save = this.instanceSaves.get(instance.key)?.next(this.storage.savesChanges !== true) ?? null;
    this.instanceSaves.delete(instance.key);
    if (save === null) return;
    this.pendingInstances.set(instance.key, [...(this.pendingInstances.get(instance.key) ?? []), save]);
    this.saveSoon();
  }

  /** This instance's chunks, created when first needed. */
  private chunksOf(instance: MapInstance): InstanceChunks {
    let chunks = this.chunks.get(instance.key);
    if (chunks === undefined) {
      chunks = new InstanceChunks(instance);
      this.chunks.set(instance.key, chunks);
    }
    return chunks;
  }

  /** One `tiles` message per chunk whose tiles changed this tick, with the chunk's new hash. */
  private tileMessages(
    instance: MapInstance,
    events: readonly { name: string; data: unknown }[],
  ): MessageOf<ServerMessage, 'tiles'>[] {
    const changed = events.flatMap((e) => {
      if (e.name !== TileChangedEvent.name) return [];
      const parsed = TileChangedEvent.schema.safeParse(e.data);
      return parsed.success ? [parsed.data] : [];
    });
    if (changed.length === 0) return [];
    const chunks = this.chunksOf(instance);
    return chunks.invalidate(changed).map((k) => ({
      t: 'tiles',
      ...k,
      hash: chunks.ref(k.floor, k.cx, k.cy)?.hash ?? '',
      tiles: changed
        .filter(
          (c) => c.floor === k.floor && Math.floor(c.x / CHUNK_SIZE) === k.cx && Math.floor(c.y / CHUNK_SIZE) === k.cy,
        )
        .map((c) => ({ x: c.x, y: c.y, layer: c.layer, tile: c.tile })),
    }));
  }

  /** The chunks a session should see now; replaces its view and returns what came in and went out. */
  private refreshView(session: Session, instance: MapInstance): { add: ChunkKey[]; drop: ChunkKey[] } {
    const pos = session.entity === null ? undefined : instance.entities.get(session.entity, Position);
    if (pos === undefined) return { add: [], drop: [] };
    const next = new Map(chunksInView(instance, pos, this.viewRadius).map((k) => [chunkKeyString(k), k]));
    const add = [...next].filter(([k]) => !session.view.has(k)).map(([, v]) => v);
    const drop = [...session.view].filter(([k]) => !next.has(k)).map(([, v]) => v);
    session.view.clear();
    for (const [k, v] of next) session.view.set(k, v);
    return { add, drop };
  }

  /** Sends `chunkRefs` when the player's chunks in view changed. */
  private updateView(session: Session, instance: MapInstance): void {
    const { add, drop } = this.refreshView(session, instance);
    if (add.length === 0 && drop.length === 0) return;
    const chunks = this.chunksOf(instance);
    this.send(session, {
      t: 'chunkRefs',
      add: add.flatMap((k) => chunks.ref(k.floor, k.cx, k.cy) ?? []),
      drop,
    });
  }

  private sendDelta(
    session: Session,
    instance: MapInstance,
    updated: Map<number, readonly string[]>,
    tick: number,
    unplaced: readonly EntityId[],
    observed: Map<number, Record<string, unknown> | null>,
  ): void {
    const enter: EntitySnapshot[] = [];
    const update: EntitySnapshot[] = [];
    const leave: number[] = [];
    const alive = this.visibleIds(session, instance, unplaced);
    const aliveSet = new Set<number>(alive);
    for (const id of alive) {
      if (!session.known.has(id)) {
        enter.push(this.snapshot(session, instance, id));
        session.known.add(id);
        continue;
      }
      const components = updated.get(id);
      if (components === undefined) continue;
      const own = id === session.entity;
      let c = own ? undefined : observed.get(id);
      if (c === undefined) {
        const built: Record<string, unknown> = {};
        for (const [def, value] of instance.entities.componentsOf(id)) {
          if (components.includes(def.id) && this.visible(session, id, def.sync))
            built[def.id] = own || def.observerView === undefined ? value : def.observerView(value);
        }
        c = Object.keys(built).length > 0 ? built : null;
        if (!own) observed.set(id, c);
      }
      if (c !== null) update.push({ id, c });
    }
    for (const id of session.known) if (!aliveSet.has(id)) leave.push(id);
    leave.sort((a, b) => a - b);
    for (const id of leave) session.known.delete(id);
    if (enter.length + update.length + leave.length > 0) this.send(session, { t: 'delta', tick, enter, update, leave });
  }

  /**
   * The entities a player observes: its own, those without a position, and
   * those on its floor within `viewRadius` tiles in both directions. Ascending.
   */
  private visibleIds(
    session: Session,
    instance: MapInstance,
    unplaced: readonly EntityId[] = instance.entities.ids().filter((id) => !instance.entities.has(id, Position)),
  ): EntityId[] {
    const self = session.entity === null ? undefined : instance.entities.get(session.entity, Position);
    if (self === undefined) return instance.entities.ids();
    const r = this.viewRadius;
    const near = instance.index.inArea(self.floor, self.x - r, self.y - r, self.x + r, self.y + r);
    // Usual case: the player is in its own area and everything has a position.
    if (unplaced.length === 0 && session.entity !== null && near.includes(session.entity)) return near;
    const ids = new Set<EntityId>(near);
    ids.add(session.entity as EntityId);
    for (const id of unplaced) ids.add(id);
    return [...ids].sort((a, b) => a - b);
  }

  private sendEnter(session: Session, instance: MapInstance): void {
    if (session.entity === null) return;
    const ids = this.visibleIds(session, instance);
    for (const id of ids) session.known.add(id);
    session.view.clear();
    this.refreshView(session, instance);
    const chunks = this.chunksOf(instance);
    this.send(session, {
      t: 'enter',
      mapId: instance.mapId,
      instance: instance.instanceKey,
      self: session.entity,
      tick: this.world.tick,
      map: {
        width: instance.map.meta.width,
        height: instance.map.meta.height,
        tileSize: this.config.tileSize,
        floors: [...instance.map.meta.floors],
        tilesets: [...instance.map.meta.tilesets],
        layers: instance.map.meta.layers.map((l) => ({ id: l.id, pass: l.pass })),
        properties: instance.map.meta.properties,
      },
      entities: ids.map((id) => this.snapshot(session, instance, id)),
      chunkRefs: [...session.view.values()].flatMap((k) => chunks.ref(k.floor, k.cx, k.cy) ?? []),
    });
    this.modules.playerArrived(instance, session.entity as EntityId);
  }

  private visible(session: Session, entity: number, sync: string): boolean {
    return sync === 'observers' || (sync === 'owner' && session.entity === entity);
  }

  private snapshot(session: Session, instance: MapInstance, id: EntityId): EntitySnapshot {
    const c: Record<string, unknown> = {};
    const own = id === session.entity;
    for (const [def, value] of instance.entities.componentsOf(id))
      if (this.visible(session, id, def.sync))
        c[def.id] = own || def.observerView === undefined ? value : def.observerView(value);
    return { id, c };
  }

  private receive(session: Session, frame: Frame): void {
    if (session.state === 'closed') return;
    if (session.messages < 1) {
      this.kick(session, 'flooding');
      return;
    }
    session.messages -= 1;
    const decoded = (session.state === 'editing' ? session.codecs.editor : session.codecs.player).decode(frame);
    if (!decoded.ok) {
      if (decoded.error === 'too_large') {
        this.kick(session, 'message_too_large');
        return;
      }
      this.invalid(session, decoded.error, 'The message does not match the protocol schema.');
      return;
    }
    session.lastSeenTick = this.world.tick;
    const message = decoded.message;
    if (session.state === 'handshake') {
      if (message.t !== 'hello') {
        this.invalid(session, 'not_ready', 'Send hello first.');
        return;
      }
      this.hello(session, message);
      return;
    }
    switch (message.t) {
      case 'hello':
        this.invalid(session, 'already_joined', 'hello was already accepted.');
        return;
      case 'createCharacter':
      case 'selectCharacter':
      case 'deleteCharacter':
        if (session.state !== 'lobby') {
          this.invalid(session, 'already_playing', 'Characters are chosen before playing.');
          return;
        }
        if (message.t === 'createCharacter') this.createCharacter(session, message.name);
        else if (message.t === 'deleteCharacter') this.deleteCharacter(session, message.id);
        else this.selectCharacter(session, message.id);
        return;
      case 'intent':
        if (session.state !== 'playing') {
          this.invalid(session, 'not_playing', 'Select a character first.');
          return;
        }
        this.intent(session, message);
        return;
      case 'needChunk': {
        if (session.instance === null) {
          this.invalid(session, 'not_playing', 'Select a character first.');
          return;
        }
        const chunks = this.chunksOf(session.instance);
        if (!chunks.has(message.floor, message.cx, message.cy)) {
          this.invalid(session, 'no_chunk', 'That chunk does not exist on this map.');
          return;
        }
        // A request can cross a view change in flight; answer without counting it as a violation.
        if (!session.view.has(chunkKeyString(message))) {
          this.send(session, {
            t: 'error',
            code: 'chunk_not_in_view',
            message: 'Only chunks within viewRadius are served.',
            fatal: false,
          });
          return;
        }
        const chunk = chunks.get(message.floor, message.cx, message.cy);
        if (chunk !== undefined) this.send(session, chunk);
        return;
      }
      case 'ping':
        this.send(session, { t: 'pong', id: message.id, serverTick: this.world.tick });
        return;
      case 'edit':
      case 'editStep':
      case 'editCursor':
      case 'adminQuery':
        if (session.state !== 'editing') {
          this.invalid(session, 'not_editor', 'Connect with hello mode "editor" first.');
          return;
        }
        this.editorMessage(session, message);
        return;
      case 'command': {
        const result = this.execute(message.line, {
          accountId: session.accountId,
          name: session.accountName,
          role: session.role,
        });
        this.send(session, { t: 'commandResult', id: message.id, ...result });
        this.flushShutdown();
        return;
      }
    }
  }

  private hello(session: Session, message: MessageOf<ClientMessage, 'hello'>): void {
    if (message.protocol !== PROTOCOL_VERSION) {
      this.fatal(session, 'protocol_mismatch', `Server speaks protocol ${PROTOCOL_VERSION}.`);
      return;
    }
    if (message.gameId !== this.config.id) {
      this.fatal(session, 'wrong_game', `This server runs '${this.config.id}'.`);
      return;
    }
    const resolved = this.accounts.resolve(message.token);
    if (!resolved.ok) {
      this.fatal(session, resolved.error, resolved.message);
      return;
    }
    const { account } = resolved;
    if (message.mode === 'editor') {
      this.helloEditor(session, account, message.tab ?? 'default');
      return;
    }
    session.state = 'lobby';
    session.accountId = account.id;
    session.accountName = account.username;
    session.name = account.username;
    session.role = account.role;
    // One connection per account: a new login replaces the old one, and
    // takes over its character if it is still in the world (reconnect).
    let resumed: Session | undefined;
    for (const other of [...this.sessions.values()]) {
      if (other === session || other.accountId !== account.id || other.state === 'editing') continue;
      if ((other.state === 'playing' || other.state === 'lingering') && other.entity !== null) {
        resumed = other;
        this.takeOver(session, other);
      } else this.kick(other, 'logged_in_elsewhere');
    }
    this.send(session, {
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      gameId: this.config.id,
      tickRate: this.world.tickRate,
      serverTick: this.world.tick,
      account: { name: account.username, role: account.role },
      characters: this.characterList(account.id),
      resumed: resumed === undefined ? null : session.characterId,
      modules: [...this.modules.enabled],
    });
    if (resumed !== undefined && session.instance !== null) this.sendEnter(session, session.instance);
  }

  private helloEditor(session: Session, account: { id: number; username: string; role: Role }, tab: string): void {
    if (account.role === 'player') {
      this.fatal(session, 'forbidden', 'The editor and admin panel need a moderator or admin account.');
      return;
    }
    session.state = 'editing';
    session.accountId = account.id;
    session.accountName = account.username;
    session.name = account.username;
    session.role = account.role;
    session.tab = tab;
    this.send(session, {
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      gameId: this.config.id,
      tickRate: this.world.tickRate,
      serverTick: this.world.tick,
      account: { name: account.username, role: account.role },
      characters: [],
      resumed: null,
      modules: [...this.modules.enabled],
    });
    this.sendPresence();
  }

  private editorRef(session: Session): EditorRef {
    return { session: session.id, accountId: session.accountId, name: session.accountName, tab: session.tab };
  }

  private editors(): Session[] {
    return [...this.sessions.values()].filter((s) => s.state === 'editing');
  }

  /** Everyone editing, with their cursors, to every editor. */
  private sendPresence(): void {
    const editors = this.editors().map((s) => ({
      session: s.id,
      name: s.accountName,
      color: EDITOR_COLORS[(s.id - 1) % EDITOR_COLORS.length] ?? '#fff',
      cursor: s.cursor,
    }));
    for (const s of this.editors()) this.send(s, { t: 'editPresence', self: s.id, editors });
  }

  private editorMessage(
    session: Session,
    message: MessageOf<ClientMessage, 'edit' | 'editStep' | 'editCursor' | 'adminQuery'>,
  ): void {
    switch (message.t) {
      case 'editCursor':
        session.cursor = message.cursor;
        this.sendPresence();
        return;
      case 'adminQuery':
        this.send(session, { t: 'adminInfo', id: message.id, what: message.what, data: this.adminData(message) });
        return;
      case 'edit':
      case 'editStep': {
        if (session.role !== 'admin') {
          this.send(session, {
            t: 'editResult',
            id: message.id,
            ok: false,
            problems: [
              {
                code: 'TW1073',
                severity: 'error',
                path: '/',
                message: `${session.accountName} is a ${session.role}; only admins edit.`,
                fix: 'Ask an admin to run `setrole <account> admin`.',
              },
            ],
            files: [],
            version: this.live.version,
            ...this.live.canStep(this.editorRef(session)),
          });
          return;
        }
        const ref = this.editorRef(session);
        if (message.t === 'edit')
          this.live.edit(ref, message.id, message.ops, message.label ?? 'Edit', message.target ?? null);
        else this.live.step(ref, message.id, message.redo);
        return;
      }
    }
  }

  /** Applies queued live edits and tells the editors. */
  private runEdits(): void {
    const outcomes = this.live.run();
    for (const o of outcomes) {
      const session = this.sessions.get(o.editor.session);
      if (session !== undefined)
        this.send(session, {
          t: 'editResult',
          id: o.id,
          ok: o.ok,
          problems: o.ok ? [...o.notes, ...this.live.currentProblems()] : o.problems,
          files: o.ok ? o.files : [],
          version: this.live.version,
          ...this.live.canStep(o.editor),
        });
      if (!o.ok) continue;
      for (const other of this.editors())
        if (other.id !== o.editor.session)
          this.send(other, { t: 'edits', by: o.editor.name, ops: o.ops, target: o.target, version: this.live.version });
    }
  }

  /**
   * Files of the game folder changed and were reloaded (`flagstone dev`):
   * editors fetch the project again; undo steps for files someone else
   * changed are dropped.
   */
  filesChanged(files: readonly string[]): { external: string[]; droppedSteps: number } {
    const result = this.live.filesChanged(files);
    if (result.external.length > 0)
      for (const s of this.editors()) this.send(s, { t: 'projectChanged', version: this.live.version, ...result });
    return result;
  }

  /** Data for the admin panel. */
  private adminData(q: MessageOf<ClientMessage, 'adminQuery'>): unknown {
    switch (q.what) {
      case 'players':
        return this.players().map((p) => {
          const session = this.byEntity.get(p.entity);
          const pos = session?.instance?.entities.get(p.entity, Position);
          return {
            ...p,
            x: pos?.x ?? null,
            y: pos?.y ?? null,
            floor: pos?.floor ?? null,
            idleSeconds:
              session === undefined ? 0 : Math.floor((this.world.tick - session.lastSeenTick) / this.world.tickRate),
          };
        });
      case 'instances':
        return this.world.instances.list().map((i) => ({
          key: i.key,
          mapId: i.mapId,
          instance: i.instanceKey,
          policy: i.map.meta.instancePolicy,
          persistence: i.map.meta.persistence,
          players: this.players().filter((p) => p.instance === i.key).length,
          entities: i.entities.ids().length,
          tileOverrides: i.tileOverrides().length,
        }));
      case 'audit':
        return this.storage.listAudit({ limit: 50, ...(q.before === undefined ? {} : { before: q.before }) });
      case 'edits':
        return this.storage
          .listEdits({ limit: 50, ...(q.before === undefined ? {} : { before: q.before }) })
          .map((e) => ({ ...e, ops: e.ops.length }));
      case 'stats':
        return {
          tickRate: this.world.tickRate,
          tick: this.world.tick,
          uptimeSeconds: Math.floor((this.now() - this.startedAt) / 1000),
          ticks: this.tickStats(),
          players: this.players().filter((p) => p.online).length,
          lingering: this.players().filter((p) => !p.online).length,
          editors: this.editors().length,
          instances: this.world.instances.list().length,
          entities: this.world.instances.list().reduce((n, i) => n + i.entities.ids().length, 0),
          version: this.live.version,
        };
    }
  }

  /** Moves a character from an old session (lingering, or a connection being replaced) to a new one. */
  private takeOver(session: Session, old: Session): void {
    session.state = 'playing';
    session.name = old.name;
    session.characterId = old.characterId;
    session.kept = old.kept;
    session.dirty = old.dirty;
    session.entity = old.entity;
    session.instance = old.instance;
    if (session.entity !== null) this.byEntity.set(session.entity, session);
    if (old.state === 'playing') {
      this.send(old, { t: 'kick', reason: 'logged_in_elsewhere' });
      old.state = 'closed';
      old.conn.close('logged_in_elsewhere');
    }
    old.state = 'closed';
    old.entity = null;
    this.sessions.delete(old.id);
  }

  private characterList(accountId: number): CharacterSummary[] {
    return this.storage.listCharacters(accountId).map((c) => ({ id: c.id, name: c.name, mapId: c.mapId }));
  }

  private userError(session: Session, code: string, text: string): void {
    this.send(session, { t: 'error', code, message: text, fatal: false });
  }

  private createCharacter(session: Session, rawName: string): void {
    if (session.accountId === null) return;
    const name = CharacterNameSchema.safeParse(rawName);
    if (!name.success) {
      this.userError(session, 'bad_name', 'Use 1-16 letters, digits or _.');
      return;
    }
    const max = this.config.server.maxCharacters;
    if (this.storage.listCharacters(session.accountId).length >= max) {
      this.userError(session, 'too_many_characters', `An account can have ${max} characters. Delete one first.`);
      return;
    }
    const start = this.config.startPosition;
    const created = this.storage.createCharacter(
      {
        accountId: session.accountId,
        name: name.data,
        mapId: this.config.startMap,
        instance: 'shared',
        x: start.x,
        y: start.y,
        floor: start.floor,
        components: {},
      },
      this.now(),
    );
    if (created === 'name_taken') {
      this.userError(session, 'name_taken', `The name ${name.data} is taken.`);
      return;
    }
    this.send(session, { t: 'characters', characters: this.characterList(session.accountId) });
  }

  private ownCharacter(session: Session, id: number): CharacterRecord | undefined {
    const c = this.storage.characterById(id);
    if (c === undefined || c.accountId !== session.accountId) {
      this.userError(session, 'no_character', 'That character is not on this account.');
      return undefined;
    }
    return c;
  }

  private deleteCharacter(session: Session, id: number): void {
    if (session.accountId === null || this.ownCharacter(session, id) === undefined) return;
    this.storage.deleteCharacter(id);
    this.send(session, { t: 'characters', characters: this.characterList(session.accountId) });
  }

  private selectCharacter(session: Session, id: number): void {
    const record = this.ownCharacter(session, id);
    if (record === undefined) return;
    // The map's instance policy decides where the character comes back (it knows the saved key).
    const placing = (map: string, from: string | null) =>
      this.world.instances.resolve({
        map: map as MapId,
        entity: null,
        character: `char:${record.id}`,
        from,
        reason: 'login',
      });
    let instance = placing(record.mapId, record.instance);
    let near = { x: record.x, y: record.y, floor: record.floor };
    if (instance === undefined) {
      this.log(
        `${record.name}: ${this.project.maps.has(record.mapId as MapId) ? `no instance of ${record.mapId} has room` : `map ${record.mapId} is gone`}; placed at the start`,
      );
      instance = placing(this.config.startMap, null);
      near = this.config.startPosition;
    }
    if (instance === undefined) {
      this.fatal(session, 'no_map', 'The start map is not running.');
      return;
    }
    const entity = spawnCharacter(instance, {
      name: record.name,
      characterId: `char:${record.id}`,
      spriteId: this.config.player.sprite,
      speedMs: this.config.player.speedMs,
      near,
    });
    if (entity === null) {
      this.userError(session, 'world_full', 'There is no free tile to stand on.');
      return;
    }
    const restored = restoreComponents(record.components, this.world.components);
    for (const line of restored.problems) this.log(`${record.name}: ${line}`);
    for (const [def, value] of restored.values) {
      if (def.id === Position.id) {
        // The spawn picked a free tile near the saved one; keep only the facing.
        const pos = instance.entities.get(entity, Position);
        const saved = Position.schema.safeParse(value);
        if (pos !== undefined && saved.success)
          instance.entities.set(entity, Position, { ...pos, facing: saved.data.facing });
        continue;
      }
      instance.entities.set(entity, def, value);
    }
    session.state = 'playing';
    session.name = record.name;
    session.characterId = record.id;
    session.kept = restored.kept;
    session.dirty = false;
    session.entity = entity;
    session.instance = instance;
    this.byEntity.set(entity, session);
    this.modules.playerEntered(instance, entity);
    this.sendEnter(session, instance);
  }

  private intent(session: Session, message: MessageOf<ClientMessage, 'intent'>): void {
    if (session.entity === null || session.instance === null) return;
    if (session.tokens < 1) {
      this.send(session, { t: 'reject', seq: message.seq, code: 'rate_limited' });
      return;
    }
    session.tokens -= 1;
    session.instance.queueIntent({ entity: session.entity, seq: message.seq, name: message.name, data: message.data });
  }

  private invalid(session: Session, code: string, text: string): void {
    session.invalid++;
    if (session.invalid >= this.maxInvalid) {
      this.kick(session, 'protocol_violation');
      return;
    }
    this.send(session, { t: 'error', code, message: text, fatal: false });
  }

  private fatal(session: Session, code: string, text: string): void {
    this.send(session, { t: 'error', code, message: text, fatal: true });
    this.end(session, code);
  }

  private kick(session: Session, reason: string): void {
    this.send(session, { t: 'kick', reason });
    this.end(session, reason);
  }

  private end(session: Session, reason: string): void {
    if (session.state === 'closed') return;
    this.drop(session);
    session.conn.close(reason);
  }

  /** The transport closed: a playing character lingers (if `lingerMs` > 0), anything else is dropped. */
  private disconnected(session: Session): void {
    if (session.state === 'playing' && this.lingerTicks > 0) {
      session.state = 'lingering';
      session.lingerUntil = this.world.tick + this.lingerTicks;
      session.known.clear();
      session.view.clear();
      return;
    }
    this.drop(session);
  }

  /** Saves and despawns the session's character and forgets the session. */
  private drop(session: Session): void {
    if (session.state === 'closed') return;
    if ((session.state === 'playing' || session.state === 'lingering') && session.entity !== null)
      if (session.instance !== null) this.modules.playerLeaving(session.instance, session.entity);
    const save = session.state === 'playing' || session.state === 'lingering' ? this.characterSave(session) : null;
    const wasEditor = session.state === 'editing';
    session.state = 'closed';
    this.sessions.delete(session.id);
    if (wasEditor) {
      this.live.forget(session.id);
      this.sendPresence();
    }
    if (session.entity !== null) {
      this.byEntity.delete(session.entity);
      session.instance?.entities.destroy(session.entity);
    }
    // Written with every other unsaved change (an item it dropped), after the session is gone.
    if (save !== null) {
      this.pendingCharacters.set(save.id, save);
      this.saveSoon();
    }
  }

  private send(session: Session, message: ServerMessage): void {
    if (session.state === 'closed' || session.state === 'lingering') return;
    session.conn.send(session.codecs.player.encode(message));
  }
}
