import { Bot, delayTransport, EditorBot } from '@flagstone-engine/bots';
import type { CodecName } from '@flagstone-engine/protocol';
import { formatProblem, type MapId, type Project } from '@flagstone-engine/schema';
import {
  type CommandResult,
  GameServer,
  type GameServerOptions,
  openProject,
  SqliteStorage,
  type Storage,
} from '@flagstone-engine/server';
import type { MapInstance } from '@flagstone-engine/sim';
import { asciiMap } from './ascii.ts';
import { type GameFolderSpec, projectOf } from './ascii-game.ts';
import { pipe } from './pipe.ts';

/** How a test world starts: the game server's options, and how long bots wait. */
export interface StartGameOptions extends Omit<GameServerOptions, 'project' | 'accounts'> {
  /** Ticks a bot waits for an answer before failing. Default 200. */
  readonly botTimeoutTicks?: number;
}

/** How a bot connects to a test world. */
export interface WorldBotOptions {
  /** A session token; default: one for the account called as the bot, created if needed. */
  readonly token?: string;
  /** How many received messages `received` keeps. Default 1,000. */
  readonly history?: number;
  readonly codec?: CodecName;
  /**
   * Network delay in ticks, each way: what the bot sends and what it gets
   * arrive that many ticks later. At 20 ticks a second, 2 is a round trip of
   * 200 ms. Default 0.
   */
  readonly delayTicks?: number;
}

/** How long to advance: exactly one of ticks, ms or seconds. */
export type Duration = { readonly ticks: number } | { readonly ms: number } | { readonly seconds: number };

const yieldToBots = (): Promise<void> => new Promise((done) => setImmediate(done));

/**
 * An in-process server driven in simulated time. Ticks run as fast as the
 * machine allows; bots wait in ticks, never on the wall clock.
 */
export class TestWorld {
  readonly project: Project;
  /** Survives `restart()`. In memory unless `storage` was passed. */
  readonly storage: Storage;
  private current: GameServer;
  private readonly options: StartGameOptions;
  private readonly ownsStorage: boolean;
  private readonly connected: Bot[] = [];
  private readonly editorBots: EditorBot[] = [];
  private readonly botTimeoutTicks: number | undefined;
  private pendingTick: Promise<void> | null = null;
  /** What is on its way to or from bots with a delay, oldest first. */
  private delayed: { readonly due: number; readonly deliver: () => void }[] = [];

  constructor(project: Project, options: StartGameOptions = {}) {
    this.project = project;
    this.options = options;
    this.ownsStorage = options.storage === undefined;
    this.storage = options.storage ?? new SqliteStorage({ path: ':memory:' });
    this.current = new GameServer({ ...options, project, storage: this.storage });
    this.botTimeoutTicks = options.botTimeoutTicks;
  }

  get server(): GameServer {
    return this.current;
  }

  /**
   * Stops the server as a shutdown would (everything saved, bots
   * disconnected) and starts a fresh one on the same storage. The world
   * starts again at tick 0.
   */
  restart(): void {
    for (const bot of this.connected.splice(0)) bot.close();
    for (const bot of this.editorBots.splice(0)) bot.close();
    this.current.close('restart');
    // What was on its way is lost, and ticks start again at 0.
    this.delayed = [];
    this.current = new GameServer({ ...this.options, project: this.project, storage: this.storage });
  }

  /** A session token for an account, created without a password if it does not exist (`role` sets its role). */
  tokenFor(username: string, role?: 'player' | 'moderator' | 'admin'): string {
    const existing = this.storage.accountByName(username);
    const account =
      existing ??
      this.storage.createAccount({ username, credential: 'testkit:no-password', role: role ?? 'player', now: 0 });
    if (account === 'name_taken') throw new Error(`Account ${username} could not be created.`);
    if (role !== undefined && account.role !== role) this.storage.setRole(account.id, role);
    return this.server.accounts.issueToken(account.id);
  }

  /**
   * Connects a live editor (06-editor.md) on the account `name`, made an
   * admin unless `role` says otherwise.
   */
  async editor(name: string, options: { role?: 'moderator' | 'admin'; tab?: string } = {}): Promise<EditorBot> {
    const bot = await EditorBot.join(pipe(this.server), {
      name,
      gameId: this.project.config.id,
      token: this.tokenFor(name, options.role ?? 'admin'),
      clock: { nextTick: () => this.nextTick() },
      ...(options.tab === undefined ? {} : { tab: options.tab }),
      ...(this.botTimeoutTicks === undefined ? {} : { timeoutTicks: this.botTimeoutTicks }),
    });
    this.editorBots.push(bot);
    return bot;
  }

  get tick(): number {
    return this.server.world.tick;
  }

  /** Runs ticks, letting bots react between them. */
  async advance(duration: Duration): Promise<void> {
    const ticks =
      'ticks' in duration
        ? duration.ticks
        : this.server.world.ticksFor('ms' in duration ? duration.ms : duration.seconds * 1000);
    for (let i = 0; i < ticks; i++) await this.nextTick();
  }

  /**
   * One shared tick for everyone waiting: concurrent waiters (two bots both
   * walking) advance the world once, not once each.
   */
  nextTick(): Promise<void> {
    this.pendingTick ??= yieldToBots().then(() => {
      this.server.tick();
      this.deliverDue();
      if (this.tick % (this.server.world.tickRate * 10) === 0) {
        for (const bot of this.connected) bot.ping();
        for (const bot of this.editorBots) bot.ping();
      }
      this.pendingTick = null;
      return yieldToBots();
    });
    return this.pendingTick;
  }

  /** Hands over what has been on its way long enough, in the order it was sent. */
  private deliverDue(): void {
    const due = this.delayed.filter((d) => d.due <= this.tick);
    if (due.length === 0) return;
    this.delayed = this.delayed.filter((d) => d.due > this.tick);
    for (const d of due) d.deliver();
  }

  /**
   * Connects a bot playing the character `name`, on the account `name`
   * (created if needed) unless a token is given.
   */
  async bot(name: string, options: WorldBotOptions = {}): Promise<Bot> {
    const delay = options.delayTicks ?? 0;
    if (!Number.isInteger(delay) || delay < 0)
      throw new RangeError(`delayTicks is ${delay}; give a whole number of ticks, 0 or more.`);
    const direct = pipe(this.server, options.codec);
    const transport =
      delay === 0
        ? direct
        : delayTransport(direct, (deliver) => this.delayed.push({ due: this.tick + delay, deliver }));
    const bot = await Bot.join(transport, {
      name,
      gameId: this.project.config.id,
      token: options.token ?? this.tokenFor(name),
      clock: { nextTick: () => this.nextTick() },
      ...(this.botTimeoutTicks === undefined ? {} : { timeoutTicks: this.botTimeoutTicks }),
      ...(options.history === undefined ? {} : { history: options.history }),
    });
    this.connected.push(bot);
    // Closed bots are let go, so long tests that connect many do not keep them all (the soak test).
    transport.onClose(() => {
      const i = this.connected.indexOf(bot);
      if (i >= 0) this.connected.splice(i, 1);
    });
    return bot;
  }

  /** Connects several bots, one after another. */
  async bots(...names: string[]): Promise<Bot[]> {
    const out: Bot[] = [];
    for (const name of names) out.push(await this.bot(name));
    return out;
  }

  hash(): string {
    return this.server.world.hash();
  }

  /** The start map's floor as text, with entities on it. */
  ascii(floor = 0, map?: string): string {
    return asciiMap(this.server, floor, map);
  }

  /** The running instance of a map (default: the start map), to read or change its entities directly. */
  instance(map?: string): MapInstance | undefined {
    return this.server.world.instance((map ?? this.server.config.startMap) as MapId);
  }

  /** Runs an admin command line (`teleport alice 3 4`, `spawn ...`) as the server console would. */
  command(line: string): CommandResult {
    return this.server.runCommand(line, { accountId: null, name: 'test', role: 'admin' });
  }

  /** A report for failed scenarios: tick, the map, and each bot's last messages. */
  describe(lastMessages = 8): string {
    // Every map a bot is on (the start map if none), each shown once.
    const maps = [...new Set(this.connected.map((b) => b.mapId()).filter((m): m is string => m !== null))];
    if (maps.length === 0) maps.push(this.server.config.startMap);
    const parts = [`Tick ${this.tick}.`, ...maps.map((m) => `Map ${m}:\n${this.ascii(0, m)}`)];
    for (const bot of this.connected) {
      const recent = bot.received.slice(-lastMessages).map((m) => `  ${JSON.stringify(m).slice(0, 200)}`);
      parts.push(
        `${bot.name}${bot.closedReason === null ? '' : ` (closed: ${bot.closedReason})`}, last messages:`,
        ...recent,
      );
    }
    return parts.join('\n');
  }

  close(): void {
    for (const bot of this.connected) bot.close();
    for (const bot of this.editorBots) bot.close();
    this.server.close();
    if (this.ownsStorage) this.storage.close();
  }
}

/** Boots a game in-process: a game folder path, an in-memory spec (`asciiGame`), or a loaded project. */
export async function startGame(
  source: string | GameFolderSpec | Project,
  options: StartGameOptions = {},
): Promise<TestWorld> {
  if (typeof source === 'string') {
    const opened = await openProject(source);
    const errors = opened.problems.filter((p) => p.severity === 'error');
    if (opened.project === null || errors.length > 0)
      throw new Error(`The game at ${source} is invalid:\n${errors.map(formatProblem).join('\n')}`);
    return new TestWorld(opened.project, { scripts: opened.scripts, ...options });
  }
  const scripts = options.scripts === undefined ? undefined : new Set(options.scripts.map((s) => s.id));
  return new TestWorld('maps' in source ? source : projectOf(source, scripts), options);
}
