import {
  type CharacterSummary,
  type ClientMessage,
  type Codec,
  clientCodec,
  type Frame,
  type MessageOf,
  PROTOCOL_VERSION,
  type ServerMessage,
  WorldMirror,
} from '@flagstone-engine/protocol';
import {
  type ComponentDef,
  type ComponentValue,
  type Direction,
  DirectionSchema,
  Movement,
  Name,
  Position,
} from '@flagstone-engine/sim';
import type { BotClock, BotTransport } from './transport.ts';

/** The answer to an intent, as the bot saw it. */
export type BotResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** A replicated entity as a bot sees it. */
export interface EntityView {
  readonly id: number;
  readonly name: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly floor: number;
  readonly facing: Direction;
  /** True while a step is in progress. */
  readonly moving: boolean;
  readonly components: Readonly<Record<string, unknown>>;
  /** A component's value, checked against its schema (undefined when absent or not sent to this bot). */
  get<C extends ComponentDef>(def: C): ComponentValue<C> | undefined;
}

/** How a bot joins a game: who it plays, with which token and clock. */
export interface BotOptions {
  /** The character to play: selected if the account has it, else created. */
  readonly name: string;
  readonly gameId: string;
  /** A session token from `POST /auth/login` or `/auth/register`. */
  readonly token: string;
  readonly clock: BotClock;
  /** Ticks to wait for the server before giving up. Default 200. */
  readonly timeoutTicks?: number;
  /** How many received messages `received` keeps. Default 1,000; lower it for many bots. */
  readonly history?: number;
}

/** Thrown when a bot waits longer than its timeout. */
export class BotTimeoutError extends Error {
  override readonly name = 'BotTimeoutError';
}

/**
 * A headless client that speaks the real protocol. Every wait is counted in
 * server ticks, so the same bot code runs against a live server or, through
 * testkit, in simulated time.
 */
export class Bot {
  readonly name: string;
  readonly mirror = new WorldMirror();
  /** Every server message received, oldest first (the last `history`, default 1,000). */
  readonly received: ServerMessage[] = [];
  closedReason: string | null = null;
  welcome: MessageOf<ServerMessage, 'welcome'> | null = null;
  private readonly transport: BotTransport;
  private readonly codec: Codec<ClientMessage, ServerMessage>;
  private receivedBytes = 0;
  private readonly clock: BotClock;
  private readonly timeoutTicks: number;
  private readonly history: number;
  private readonly results = new Map<number, BotResult>();
  private readonly commandResults = new Map<number, { ok: boolean; output: string }>();
  private commandId = 0;
  private seq = 0;
  private pingId = 0;
  private error: MessageOf<ServerMessage, 'error'> | null = null;
  /** The last non-fatal error, e.g. `name_taken` for a character. */
  private lastError: MessageOf<ServerMessage, 'error'> | null = null;
  private characters: CharacterSummary[] | null = null;

  private constructor(transport: BotTransport, options: BotOptions) {
    this.name = options.name;
    this.transport = transport;
    this.codec = clientCodec(transport.codec);
    this.clock = options.clock;
    this.timeoutTicks = options.timeoutTicks ?? 200;
    this.history = options.history ?? 1000;
    transport.onFrame((frame) => this.onFrame(frame));
    transport.onClose((reason) => {
      this.closedReason ??= reason;
    });
  }

  /**
   * Says hello with the token, selects (or creates) the character called
   * `name`, waits for the `enter` snapshot and loads the chunks in view.
   */
  static async join(transport: BotTransport, options: BotOptions): Promise<Bot> {
    const bot = new Bot(transport, options);
    const failed = (): boolean => bot.error !== null || bot.closedReason !== null;
    const fail = (what: string): Error =>
      new Error(
        `${options.name} could not ${what}: ${bot.error?.code ?? bot.lastError?.code ?? bot.closedReason ?? 'unknown'} ${bot.error?.message ?? bot.lastError?.message ?? ''}`.trim(),
      );
    bot.send({ t: 'hello', protocol: PROTOCOL_VERSION, gameId: options.gameId, token: options.token });
    await bot.waitFor(() => bot.characters !== null || failed(), { what: 'welcome' });
    if (bot.characters === null) throw fail('join');
    if (bot.welcome?.resumed != null) {
      // Reconnected while the character lingered: enter follows by itself.
      await bot.waitFor(() => bot.mirror.self !== null || failed(), { what: 'enter' });
      if (bot.mirror.self === null) throw fail('resume');
      await bot.waitFor(() => bot.mirror.missingChunks().length === 0, { what: 'chunks' });
      return bot;
    }
    const wanted = options.name.toLowerCase();
    let character = bot.characters.find((c) => c.name.toLowerCase() === wanted);
    if (character === undefined) {
      bot.lastError = null;
      const before = bot.characters;
      bot.send({ t: 'createCharacter', name: options.name });
      await bot.waitFor(() => bot.characters !== before || bot.lastError !== null || failed(), {
        what: 'createCharacter',
      });
      character = bot.characters.find((c) => c.name.toLowerCase() === wanted);
      if (character === undefined) throw fail('create its character');
    }
    bot.lastError = null;
    bot.send({ t: 'selectCharacter', id: character.id });
    await bot.waitFor(() => bot.mirror.self !== null || bot.lastError !== null || failed(), {
      what: 'enter',
    });
    if (bot.mirror.self === null) {
      throw fail('enter the world');
    }
    await bot.waitFor(() => bot.mirror.missingChunks().length === 0, { what: 'chunks' });
    return bot;
  }

  /** This bot's own entity. */
  self(): EntityView {
    const id = this.mirror.self;
    const view = id === null ? undefined : this.see(id);
    if (view === undefined) throw new Error(`${this.name} has no entity.`);
    return view;
  }

  /** The map this bot is on (from the last `enter`). */
  mapId(): string | null {
    return this.mirror.mapId;
  }

  /** An entity this bot can see, or undefined. */
  see(id: number): EntityView | undefined {
    const c = this.mirror.entities.get(id);
    if (c === undefined) return undefined;
    const pos = Position.schema.safeParse(c[Position.id]);
    if (!pos.success) return undefined;
    const mov = Movement.schema.safeParse(c[Movement.id]);
    const name = Name.schema.safeParse(c[Name.id]);
    return {
      id,
      name: name.success ? name.data.name : undefined,
      x: pos.data.x,
      y: pos.data.y,
      floor: pos.data.floor,
      facing: pos.data.facing,
      moving: mov.success && mov.data.step !== null,
      components: c,
      get: <C extends ComponentDef>(def: C): ComponentValue<C> | undefined => {
        const parsed = def.schema.safeParse(c[def.id]);
        // Parsed by this def's own schema.
        return parsed.success ? (parsed.data as ComponentValue<C>) : undefined;
      },
    };
  }

  /** Every visible entity, by ID. */
  entities(): EntityView[] {
    return [...this.mirror.entities.keys()]
      .sort((a, b) => a - b)
      .map((id) => this.see(id))
      .filter((e): e is EntityView => e !== undefined);
  }

  /** The first visible entity with this name. */
  find(name: string): EntityView | undefined {
    return this.entities().find((e) => e.name === name);
  }

  /** Server `event` messages received so far. */
  events(): MessageOf<ServerMessage, 'event'>[] {
    return this.received.filter((m): m is MessageOf<ServerMessage, 'event'> => m.t === 'event');
  }

  /** Runs an admin command line (`kick bob`) and resolves with the server's answer. */
  async command(line: string): Promise<{ ok: boolean; output: string }> {
    const id = ++this.commandId;
    this.send({ t: 'command', id, line });
    await this.waitFor(() => this.commandResults.has(id), { what: `command ${line}` });
    const result = this.commandResults.get(id) ?? { ok: false, output: '' };
    this.commandResults.delete(id);
    return result;
  }

  /** Sends any intent and resolves with the server's ack or reject. */
  async intent(name: string, data: unknown): Promise<BotResult> {
    const seq = ++this.seq;
    this.send({ t: 'intent', seq, name, data });
    await this.waitFor(() => this.results.has(seq), { what: `answer to ${name}` });
    const result = this.results.get(seq) ?? { ok: false, code: 'no_answer' };
    this.results.delete(seq);
    return result;
  }

  /**
   * Says a line through the chat module (`chat:say`): `channel` is `local`
   * (default), `global`, `whisper` (with `to`) or a module's channel.
   */
  say(text: string, channel = 'local', to?: string): Promise<BotResult> {
    return this.intent('chat:say', { channel, text, ...(to === undefined ? {} : { to }) });
  }

  /** Chat lines received so far (`chat:line` events), oldest first. */
  heard(): { channel: string; from: string; text: string; to?: string }[] {
    const out: { channel: string; from: string; text: string; to?: string }[] = [];
    for (const e of this.events()) {
      if (e.name !== 'chat:line' || typeof e.data !== 'object' || e.data === null) continue;
      const d = e.data as Record<string, unknown>;
      if (typeof d.channel !== 'string' || typeof d.from !== 'string' || typeof d.text !== 'string') continue;
      out.push({ channel: d.channel, from: d.from, text: d.text, ...(typeof d.to === 'string' ? { to: d.to } : {}) });
    }
    return out;
  }

  /** Steps one tile and, if accepted, waits until the step is finished. */
  async step(dir: Direction): Promise<BotResult> {
    const start = this.self();
    const result = await this.intent('core:step', { dir: DirectionSchema.parse(dir) });
    if (result.ok)
      await this.waitFor(() => !this.self().moving && (this.self().x !== start.x || this.self().y !== start.y), {
        what: 'step',
      });
    return result;
  }

  /**
   * Walks to a tile, on any floor (the path may take stairs). Resolves when
   * standing there, or with `{ok: false, code: 'stopped'}` if movement ended
   * somewhere else. When something moving (an NPC, a player) blocks the
   * way it waits a moment and tries again, up to `retries` times (default
   * 3); it does not retry after a change of map (a portal).
   */
  async moveTo(x: number, y: number, floor = 0, retries = 3): Promise<BotResult> {
    const map = this.mapId();
    for (let attempt = 0; ; attempt++) {
      const result = await this.intent('core:moveTo', { x, y, floor });
      if (!result.ok) return result;
      const timeoutTicks = this.timeoutTicks * 10;
      let still = 0;
      await this.waitFor(
        () => {
          if (this.mapId() !== map) return true;
          const me = this.self();
          if (me.x === x && me.y === y && me.floor === floor && !me.moving) return true;
          // Standing with a path left is waiting for a walker to clear the next tile.
          const waiting = (me.get(Movement)?.path.length ?? 0) > 0;
          still = me.moving || waiting ? 0 : still + 1;
          return still > 2;
        },
        { what: `arrival at (${x}, ${y})`, timeoutTicks },
      );
      const me = this.self();
      if (me.x === x && me.y === y && me.floor === floor && this.mapId() === map) return { ok: true };
      if (attempt >= retries || this.mapId() !== map) return { ok: false, code: 'stopped' };
      for (let i = 0; i < 3; i++) await this.clock.nextTick();
    }
  }

  /** Waits until `predicate` holds, letting server ticks pass. */
  async waitFor(predicate: () => boolean, options: { timeoutTicks?: number; what?: string } = {}): Promise<void> {
    const limit = options.timeoutTicks ?? this.timeoutTicks;
    for (let waited = 0; !predicate(); waited++) {
      if (waited >= limit)
        throw new BotTimeoutError(
          `${this.name} timed out after ${limit} ticks waiting for ${options.what ?? 'a condition'}.`,
        );
      if (this.closedReason !== null)
        throw new Error(
          `${this.name} was disconnected (${this.closedReason}) while waiting for ${options.what ?? 'a condition'}.`,
        );
      await this.clock.nextTick();
    }
  }

  /** Keeps the connection from idling out. */
  ping(): void {
    this.send({ t: 'ping', id: ++this.pingId });
  }

  /** Sends a raw frame (for tests of server validation). */
  sendRaw(frame: Frame): void {
    this.transport.send(frame);
  }

  close(): void {
    this.closedReason ??= 'closed by bot';
    this.transport.close();
  }

  private send(message: ClientMessage): void {
    if (this.closedReason === null) this.transport.send(this.codec.encode(message));
  }

  /** Bytes received so far (text frames count one byte per character). */
  get bytesReceived(): number {
    return this.receivedBytes;
  }

  private onFrame(frame: Frame): void {
    this.receivedBytes += typeof frame === 'string' ? frame.length : frame.byteLength;
    const decoded = this.codec.decode(frame);
    if (!decoded.ok) return;
    const message = decoded.message;
    this.received.push(message);
    if (this.received.length > this.history) this.received.shift();
    this.mirror.apply(message);
    // Chunks stream in as the bot walks.
    if (this.mirror.self !== null)
      for (const ref of this.mirror.chunksToRequest())
        this.send({ t: 'needChunk', floor: ref.floor, cx: ref.cx, cy: ref.cy });
    switch (message.t) {
      case 'welcome':
        this.welcome = message;
        this.characters = message.characters;
        break;
      case 'characters':
        this.characters = message.characters;
        break;
      case 'commandResult':
        this.commandResults.set(message.id, { ok: message.ok, output: message.output });
        break;
      case 'ack':
        this.results.set(message.seq, { ok: true });
        break;
      case 'reject':
        this.results.set(message.seq, { ok: false, code: message.code });
        break;
      case 'error':
        if (message.fatal) this.error = message;
        else this.lastError = message;
        break;
      case 'kick':
        this.closedReason = `kicked: ${message.reason}`;
        break;
    }
  }
}
