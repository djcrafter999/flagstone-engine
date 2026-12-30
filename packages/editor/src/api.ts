import {
  binaryClientCodec,
  type ClientMessage,
  type Codec,
  type EditTarget,
  type MessageOf,
  PROTOCOL_VERSION,
  type ServerMessage,
} from '@flagstone-engine/protocol';
import type { EditOp, EditResult, Schemas, Snapshot } from './model.ts';

/** Another editor's applied step. */
export type EditsMessage = MessageOf<ServerMessage, 'edits'>;
/** Everyone editing now, with their cursors. */
export type PresenceMessage = MessageOf<ServerMessage, 'editPresence'>;
/** The project changed outside the editors: fetch it again. */
export type ProjectChangedMessage = MessageOf<ServerMessage, 'projectChanged'>;
/** What an admin panel can ask the server for. */
export type AdminQuery = MessageOf<ClientMessage, 'adminQuery'>['what'];
export type EditorCursor = MessageOf<ClientMessage, 'editCursor'>['cursor'];

const TAB_KEY = 'flagstone:editor-tab';
const TOKEN_KEY = 'flagstone:editor-token';

/** This browser tab's ID: kept across reloads of the tab, so its undo history survives them. */
function tabId(): string {
  try {
    const known = sessionStorage.getItem(TAB_KEY);
    if (known !== null) return known;
    const id = crypto.randomUUID().slice(0, 32);
    sessionStorage.setItem(TAB_KEY, id);
    return id;
  } catch {
    return 'default';
  }
}

/** Thrown when the server refuses the login (wrong password, not a moderator or admin). */
export class LoginError extends Error {}

/**
 * The editor's connection to a running server (06-editor.md, live mode):
 * a session token, the bulk data over HTTP (`/editor/api/project`,
 * `schemas`) and an editor session on the game socket for edits, other
 * editors' steps, presence and admin panel queries. It reconnects by
 * itself when the socket drops (a dev world rebuild).
 */
export class EditorApi {
  readonly tab = tabId();
  /** Account name and role once connected. */
  account: { name: string; role: 'player' | 'moderator' | 'admin' } | null = null;
  private readonly base: string;
  /** `flagstone dev`'s per-run token in the page, if served on this machine. */
  readonly devToken: string | null;
  private token: string | null = null;
  private gameId = '';
  private ws: WebSocket | null = null;
  /** A new codec per connection: it remembers keys. */
  private codec: Codec<ClientMessage, ServerMessage> = binaryClientCodec();
  private nextId = 0;
  private readonly waiting = new Map<number, (m: ServerMessage) => void>();
  private readonly listeners = {
    edits: [] as ((m: EditsMessage) => void)[],
    presence: [] as ((m: PresenceMessage) => void)[],
    project: [] as ((m: ProjectChangedMessage | null) => void)[],
    status: [] as ((online: boolean) => void)[],
  };
  private closed = false;
  private pinger: ReturnType<typeof setInterval> | undefined;

  constructor(options: { base?: string; devToken?: string | null } = {}) {
    this.base = options.base ?? '';
    this.devToken = options.devToken ?? null;
  }

  /** Reads the dev token from the page's `<meta name="flagstone-editor-token">`, if there is one. */
  static fromPage(): EditorApi {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="flagstone-editor-token"]');
    return new EditorApi({ devToken: meta?.content ?? null });
  }

  /** A session token kept from an earlier login in this browser, if any. */
  static savedToken(): string | null {
    try {
      return localStorage.getItem(TOKEN_KEY);
    } catch {
      return null;
    }
  }

  /** `flagstone dev` on this machine: an admin session by name, without a password. */
  async devLogin(name: string): Promise<void> {
    const response = await fetch(`${this.base}/editor/api/login`, {
      method: 'POST',
      headers: { 'x-flagstone-editor': this.devToken ?? '', 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!response.ok) throw new LoginError(`The dev server refused the editor (${response.status}).`);
    this.token = ((await response.json()) as { token: string }).token;
  }

  /** Logs in with a moderator or admin account's password (a server without the dev token). */
  async login(username: string, password: string): Promise<void> {
    const response = await fetch(`${this.base}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const body = (await response.json()) as { token?: string; message?: string };
    if (!response.ok || body.token === undefined) throw new LoginError(body.message ?? 'The login failed.');
    this.useToken(body.token);
  }

  /** Uses a session token (a saved one, or from `login`). */
  useToken(token: string): void {
    this.token = token;
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch {
      // Private mode: the login is not kept.
    }
  }

  forgetToken(): void {
    this.token = null;
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      // nothing kept
    }
  }

  private async get<T>(path: string): Promise<T> {
    const response = await fetch(`${this.base}/editor/api/${path}`, {
      headers: { authorization: `Bearer ${this.token ?? ''}` },
    });
    if (response.status === 403) throw new LoginError('The server refused the editor: log in again.');
    if (response.status >= 400) throw new Error(`The server failed (${response.status}).`);
    return (await response.json()) as T;
  }

  project(): Promise<Snapshot> {
    return this.get(`project?tab=${encodeURIComponent(this.tab)}`);
  }

  schemas(): Promise<Schemas> {
    return this.get('schemas');
  }

  /** A running instance's tile overrides, or null if it is not running. */
  async instance(key: string): Promise<{
    overrides: { x: number; y: number; floor: number; layer: string; tile: number }[];
  } | null> {
    try {
      return await this.get(`instance?key=${encodeURIComponent(key)}`);
    } catch {
      return null;
    }
  }

  /** Opens the editor session on the game socket. Resolves once the server welcomed it. */
  connect(gameId: string): Promise<void> {
    this.gameId = gameId;
    return new Promise<void>((resolve, reject) => {
      const url = new URL(`${this.base}/ws`, window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('codec', 'bin');
      const ws = new WebSocket(url.href);
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      this.codec = binaryClientCodec();
      let welcomed = false;
      ws.addEventListener('open', () =>
        this.send({
          t: 'hello',
          protocol: PROTOCOL_VERSION,
          gameId,
          token: this.token ?? '',
          mode: 'editor',
          tab: this.tab,
        }),
      );
      ws.addEventListener('message', (e) => {
        const data: unknown = e.data;
        if (!(data instanceof ArrayBuffer)) return;
        const decoded = this.codec.decode(new Uint8Array(data));
        if (!decoded.ok) return;
        const m = decoded.message;
        if (m.t === 'welcome') {
          welcomed = true;
          this.account = m.account;
          for (const l of this.listeners.status) l(true);
          resolve();
        } else if (m.t === 'error' && m.fatal && !welcomed) reject(new LoginError(m.message));
        else this.dispatch(m);
      });
      ws.addEventListener('close', () => {
        if (!welcomed) {
          reject(new LoginError('The server closed the editor connection.'));
          return;
        }
        for (const l of this.listeners.status) l(false);
        for (const [, done] of this.waiting) done({ t: 'error', code: 'disconnected', message: '', fatal: false });
        this.waiting.clear();
        if (!this.closed) setTimeout(() => void this.reconnect(), 1000);
      });
    }).then(() => {
      clearInterval(this.pinger);
      this.pinger = setInterval(() => this.send({ t: 'ping', id: 0 }), 15_000);
    });
  }

  private async reconnect(): Promise<void> {
    try {
      await this.connect(this.gameId);
      // The world may have been rebuilt: everyone fetches the project again.
      for (const l of this.listeners.project) l(null);
    } catch {
      if (!this.closed) setTimeout(() => void this.reconnect(), 2000);
    }
  }

  private dispatch(m: ServerMessage): void {
    switch (m.t) {
      case 'editResult':
      case 'adminInfo':
      case 'commandResult': {
        const done = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        done?.(m);
        return;
      }
      case 'edits':
        for (const l of this.listeners.edits) l(m);
        return;
      case 'editPresence':
        for (const l of this.listeners.presence) l(m);
        return;
      case 'projectChanged':
        for (const l of this.listeners.project) l(m);
        return;
      default:
        return;
    }
  }

  private send(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(this.codec.encode(message));
  }

  private request(make: (id: number) => ClientMessage): Promise<ServerMessage> {
    const id = ++this.nextId;
    return new Promise((done) => {
      this.waiting.set(id, done);
      this.send(make(id));
      if (this.ws?.readyState !== WebSocket.OPEN) {
        this.waiting.delete(id);
        done({ t: 'error', code: 'disconnected', message: '', fatal: false });
      }
    });
  }

  private static asResult(m: ServerMessage): EditResult {
    if (m.t === 'editResult') return m;
    return {
      ok: false,
      problems: [
        {
          code: 'TW1040',
          severity: 'error',
          path: '/',
          message: 'The connection to the server dropped; the edit was not sent.',
          fix: 'Wait for the editor to reconnect and try again.',
        },
      ],
    };
  }

  async edit(ops: readonly EditOp[], label: string, target: EditTarget | null = null): Promise<EditResult> {
    const m = await this.request((id) => ({
      t: 'edit',
      id,
      ops: [...ops],
      label,
      ...(target === null ? {} : { target }),
    }));
    return EditorApi.asResult(m);
  }

  async step(redo: boolean): Promise<EditResult> {
    return EditorApi.asResult(await this.request((id) => ({ t: 'editStep', id, redo })));
  }

  undo(): Promise<EditResult> {
    return this.step(false);
  }

  redo(): Promise<EditResult> {
    return this.step(true);
  }

  /** Tells the other editors where this one points. */
  cursor(cursor: EditorCursor): void {
    this.send({ t: 'editCursor', cursor });
  }

  /** Admin panel data. */
  async query(what: AdminQuery, before?: number): Promise<unknown> {
    const m = await this.request((id) => ({ t: 'adminQuery', id, what, ...(before === undefined ? {} : { before }) }));
    return m.t === 'adminInfo' ? m.data : null;
  }

  /** Runs an admin command (`kick bob`, `mute bob 10m`) as this account. */
  async command(line: string): Promise<{ ok: boolean; output: string }> {
    const m = await this.request((id) => ({ t: 'command', id, line }));
    return m.t === 'commandResult' ? { ok: m.ok, output: m.output } : { ok: false, output: 'Not connected.' };
  }

  play(at: {
    map: string;
    x: number;
    y: number;
    floor: number;
  }): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
    return fetch(`${this.base}/editor/api/play`, {
      method: 'POST',
      headers: { 'x-flagstone-editor': this.devToken ?? '', 'content-type': 'application/json' },
      body: JSON.stringify(at),
    }).then(async (r) =>
      r.ok
        ? ((await r.json()) as { ok: true; url: string })
        : { ok: false as const, message: '"Play here" works in `flagstone dev` on this machine.' },
    );
  }

  onEdits(l: (m: EditsMessage) => void): void {
    this.listeners.edits.push(l);
  }

  onPresence(l: (m: PresenceMessage) => void): void {
    this.listeners.presence.push(l);
  }

  /** The project changed outside the editors, or the connection came back (null): fetch it again. */
  onProject(l: (m: ProjectChangedMessage | null) => void): void {
    this.listeners.project.push(l);
  }

  onStatus(l: (online: boolean) => void): void {
    this.listeners.status.push(l);
  }

  close(): void {
    this.closed = true;
    clearInterval(this.pinger);
    this.ws?.close();
  }
}
