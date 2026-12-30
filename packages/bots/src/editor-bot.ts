import {
  type ClientMessage,
  type Codec,
  clientCodec,
  type EditTarget,
  type Frame,
  type MessageOf,
  PROTOCOL_VERSION,
  type ServerMessage,
} from '@flagstone-engine/protocol';
import { BotTimeoutError } from './bot.ts';
import type { BotClock, BotTransport } from './transport.ts';

/** How an editor bot joins a game. */
export interface EditorBotOptions {
  /** Shown to other editors. */
  readonly name: string;
  readonly gameId: string;
  /** A session token of a moderator or admin account. */
  readonly token: string;
  readonly clock: BotClock;
  /** The editor tab; undo history is kept per account and tab. Default `bot`. */
  readonly tab?: string;
  /** Ticks to wait for the server before giving up. Default 200. */
  readonly timeoutTicks?: number;
}

/** The server's answer to an edit, an undo or a redo: the `editResult` message. */
export type EditorAnswer = MessageOf<ServerMessage, 'editResult'>;
/** One editor in an `editPresence` message: name, colour and cursor. */
export type EditorPresence = MessageOf<ServerMessage, 'editPresence'>['editors'][number];

/**
 * A headless live editor (06-editor.md, live mode): sends edit operations
 * over the game socket like the editor page does, and records what other
 * editors did. Waits count server ticks, as for `Bot`.
 */
export class EditorBot {
  readonly name: string;
  /** Every server message received, oldest first. */
  readonly received: ServerMessage[] = [];
  closedReason: string | null = null;
  welcome: MessageOf<ServerMessage, 'welcome'> | null = null;
  private readonly transport: BotTransport;
  private readonly codec: Codec<ClientMessage, ServerMessage>;
  private readonly clock: BotClock;
  private readonly timeoutTicks: number;
  private readonly answers = new Map<number, EditorAnswer>();
  private readonly admin = new Map<number, unknown>();
  private id = 0;
  private error: MessageOf<ServerMessage, 'error'> | null = null;
  private presence: MessageOf<ServerMessage, 'editPresence'> | null = null;

  private constructor(transport: BotTransport, options: EditorBotOptions) {
    this.name = options.name;
    this.transport = transport;
    this.codec = clientCodec(transport.codec);
    this.clock = options.clock;
    this.timeoutTicks = options.timeoutTicks ?? 200;
    transport.onFrame((frame) => this.onFrame(frame));
    transport.onClose((reason) => {
      this.closedReason ??= reason;
    });
  }

  /** Says hello as an editor session and waits for the welcome. */
  static async join(transport: BotTransport, options: EditorBotOptions): Promise<EditorBot> {
    const bot = new EditorBot(transport, options);
    bot.send({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      gameId: options.gameId,
      token: options.token,
      mode: 'editor',
      tab: options.tab ?? 'bot',
    });
    await bot.waitFor(() => bot.welcome !== null || bot.error !== null || bot.closedReason !== null, {
      what: 'welcome',
    });
    if (bot.welcome === null)
      throw new Error(
        `${options.name} could not join as an editor: ${bot.error?.code ?? bot.closedReason ?? 'unknown'} ${bot.error?.message ?? ''}`.trim(),
      );
    return bot;
  }

  /** Sends one undoable step and resolves with the server's answer. */
  async edit(ops: readonly unknown[], options: { label?: string; target?: EditTarget } = {}): Promise<EditorAnswer> {
    const id = ++this.id;
    this.send({
      t: 'edit',
      id,
      ops: [...ops],
      ...(options.label === undefined ? {} : { label: options.label }),
      ...(options.target === undefined ? {} : { target: options.target }),
    });
    return this.answer(id);
  }

  /** Undoes this editor's last step. */
  undo(): Promise<EditorAnswer> {
    return this.stepped(false);
  }

  redo(): Promise<EditorAnswer> {
    return this.stepped(true);
  }

  private stepped(redo: boolean): Promise<EditorAnswer> {
    const id = ++this.id;
    this.send({ t: 'editStep', id, redo });
    return this.answer(id);
  }

  private async answer(id: number): Promise<EditorAnswer> {
    await this.waitFor(() => this.answers.has(id), { what: `answer to edit ${id}` });
    const answer = this.answers.get(id);
    this.answers.delete(id);
    if (answer === undefined) throw new Error('no answer');
    return answer;
  }

  /** Moves this editor's cursor (null: off the map); the other editors see it. */
  cursor(at: { map: string; floor: number; x: number; y: number; selection?: null } | null): void {
    this.send({ t: 'editCursor', cursor: at === null ? null : { selection: null, ...at } });
  }

  /** The other editors as the last presence message showed them. */
  others(): EditorPresence[] {
    const p = this.presence;
    return p === null ? [] : p.editors.filter((e) => e.session !== p.self);
  }

  /** Steps other editors applied, in server order. */
  edits(): MessageOf<ServerMessage, 'edits'>[] {
    return this.received.filter((m): m is MessageOf<ServerMessage, 'edits'> => m.t === 'edits');
  }

  /** Asks for admin panel data (`players`, `instances`, `audit`, `edits`, `stats`). */
  async query(what: 'players' | 'instances' | 'audit' | 'edits' | 'stats', before?: number): Promise<unknown> {
    const id = ++this.id;
    this.send({ t: 'adminQuery', id, what, ...(before === undefined ? {} : { before }) });
    await this.waitFor(() => this.admin.has(id), { what: `admin ${what}` });
    const data = this.admin.get(id);
    this.admin.delete(id);
    return data;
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
          `${this.name} was disconnected (${this.closedReason}) while waiting for ${options.what ?? ''}.`,
        );
      await this.clock.nextTick();
    }
  }

  ping(): void {
    this.send({ t: 'ping', id: ++this.id });
  }

  close(): void {
    this.closedReason ??= 'closed by bot';
    this.transport.close();
  }

  private send(message: ClientMessage): void {
    if (this.closedReason === null) this.transport.send(this.codec.encode(message));
  }

  private onFrame(frame: Frame): void {
    const decoded = this.codec.decode(frame);
    if (!decoded.ok) return;
    const m = decoded.message;
    this.received.push(m);
    if (this.received.length > 1000) this.received.shift();
    switch (m.t) {
      case 'welcome':
        this.welcome = m;
        break;
      case 'error':
        if (m.fatal) this.error = m;
        break;
      case 'editResult':
        this.answers.set(m.id, m);
        break;
      case 'adminInfo':
        this.admin.set(m.id, m.data);
        break;
      case 'editPresence':
        this.presence = m;
        break;
      default:
        break;
    }
  }
}
