import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { codecName, type Frame, MAX_EDITOR_INBOUND_BYTES } from '@flagstone-engine/protocol';
import { type RawData, WebSocketServer } from 'ws';
import type { Accounts, AuthResult } from './accounts.ts';
import { clientContent, servableAssets } from './content.ts';
import { type EditorHostOptions, handleEditor } from './editor-http.ts';
import type { GameServer } from './game-server.ts';
import { inside, LOOPBACK, notFound, readJson, sendFile, sendJson, TYPES } from './http-util.ts';

/** The request's decoded path, or null when the URL cannot be decoded. */
function requestPath(req: IncomingMessage): string | null {
  try {
    return decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
  } catch {
    return null;
  }
}

/** A `ws` message as a codec frame: text as a string, binary as bytes. */
function frameOf(data: RawData, isBinary: boolean): Frame {
  const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
  return isBinary ? new Uint8Array(bytes) : bytes.toString();
}

/** The title of the browser app that `pnpm build` writes (packages/cli/web/index.html). */
const DEFAULT_TITLE = '<title>Flagstone</title>';

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * Sends the client's page with the game's name as its title, which is also
 * the login page's heading. One prebuilt app serves every game without
 * modules, so only the server knows the name. A page with a title of its
 * own (a custom `clientDir`) keeps it.
 */
async function sendPage(res: ServerResponse, file: string, name: string): Promise<void> {
  let html: string;
  try {
    html = await readFile(file, 'utf8');
  } catch {
    return notFound(res);
  }
  res.writeHead(200, { 'content-type': TYPES['.html'] ?? 'text/html' });
  res.end(html.replace(DEFAULT_TITLE, () => `<title>${escapeHtml(name)}</title>`));
}

/** The most simulated latency a page may ask a dev server for (`/ws?lag=`). */
const MAX_LAG_MS = 2000;

/**
 * Sent with every HTTP response. The CSP only limits framing,
 * plugins and `<base>`: scripts stay as the built client needs them.
 */
const SECURITY_HEADERS: readonly (readonly [string, string])[] = [
  ['x-content-type-options', 'nosniff'],
  ['referrer-policy', 'same-origin'],
  ['x-frame-options', 'SAMEORIGIN'],
  ['content-security-policy', "frame-ancestors 'self'; object-src 'none'; base-uri 'self'"],
];

/** How a game server is put on the network. */
export interface HostOptions {
  readonly server: GameServer;
  /** Serves `POST /auth/register`, `/auth/login` and `/auth/logout`. Default: the server's. */
  readonly accounts?: Accounts;
  /**
   * Enables the local admin endpoint (`POST /admin/command`,
   * `POST /admin/inspect`) for loopback requests carrying this bearer token.
   */
  readonly adminToken?: string;
  /** Folder of the game project; content images are served from here. */
  readonly gameDir: string;
  /** Built browser client (index.html and assets). Omit to serve no client. */
  readonly clientDir?: string;
  readonly port?: number;
  readonly host?: string;
  /** Called with one line per notable event. */
  readonly log?: (line: string) => void;
  /** Serve `/dev/events` and offer `contentChanged()` (hot reload in `flagstone dev`). */
  readonly liveReload?: boolean;
  /**
   * Simulated latency for testing: frames wait half of it in each direction. Default 0. In dev mode a
   * connection may also ask for its own with `/ws?lag=<ms>` (at most 2000).
   */
  readonly lagMs?: number;
  /** `dev` (default) or `production` (`flagstone start`): reported by `/health`; pages allow `?name=` only in dev. */
  readonly mode?: 'dev' | 'production';
  /**
   * Behind a reverse proxy on this machine: take the client's address from
   * the last `X-Forwarded-For` entry of requests from loopback, and treat
   * such requests as remote.
   */
  readonly trustProxy?: boolean;
  /** Serve the editor and admin panel at `/editor` (live mode over the game socket). */
  readonly editor?: EditorHostOptions;
}

/** A game server that is listening. */
export interface RunningHost {
  readonly url: string;
  readonly port: number;
  /** Stops ticking, kicks players and closes sockets. */
  close(): Promise<void>;
  /**
   * After the project changed in place (hot reload): serve the new content
   * and tell open pages, through `/dev/events`, to reload. Only with
   * `liveReload`.
   */
  contentChanged?(): void;
  /**
   * Swaps in a new world (`flagstone dev` after a change that needs a
   * restart): the old server saves and drops its players, the new one
   * starts ticking, and open pages reload into their characters (with
   * `liveReload`).
   */
  replaceServer(next: GameServer): void;
}

function json(res: ServerResponse, value: unknown): void {
  res.writeHead(200, { 'content-type': TYPES['.json'] ?? 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

const AUTH_STATUS: Record<string, number> = {
  bad_request: 400,
  bad_credentials: 401,
  banned: 403,
  registration_closed: 403,
  name_taken: 409,
  rate_limited: 429,
};

function sendAuth(res: ServerResponse, result: AuthResult): void {
  if (result.ok) {
    json(res, { token: result.token });
    return;
  }
  const headers: Record<string, string> = {
    'content-type': TYPES['.json'] ?? 'application/json',
    'cache-control': 'no-store',
  };
  if (result.retryAfterMs !== undefined) headers['retry-after'] = String(Math.ceil(result.retryAfterMs / 1000));
  res.writeHead(AUTH_STATUS[result.error] ?? 400, headers);
  const body: Record<string, unknown> = { error: result.error, message: result.message };
  if (result.retryAfterMs !== undefined) body['retryAfterMs'] = result.retryAfterMs;
  res.end(JSON.stringify(body));
}

/**
 * The client's address: the socket's, or behind a trusted reverse proxy on
 * this machine the last `X-Forwarded-For` entry (the one the proxy added).
 */
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  const socket = req.socket.remoteAddress ?? 'unknown';
  if (!trustProxy || !LOOPBACK.has(socket)) return socket;
  const header = req.headers['x-forwarded-for'];
  const value = Array.isArray(header) ? header.join(',') : header;
  const last = value
    ?.split(',')
    .map((v) => v.trim())
    .filter((v) => v !== '')
    .at(-1);
  return last ?? socket;
}

/** Whether a request comes from this machine, not through the trusted proxy. */
function isLocal(req: IncomingMessage, trustProxy: boolean): boolean {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) return false;
  return !trustProxy || req.headers['x-forwarded-for'] === undefined;
}

async function handleAuth(
  accounts: Accounts,
  path: string,
  req: IncomingMessage,
  res: ServerResponse,
  trustProxy: boolean,
  mode: 'dev' | 'production',
): Promise<void> {
  const ip = clientAddress(req, trustProxy);
  if (path === '/auth/logout') {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (token) accounts.logout(token);
    json(res, { ok: true });
    return;
  }
  const body = await readJson(req);
  // A dev server's own machine registers as many test accounts as it likes (browser tests, `?name=`).
  const rateLimit = mode !== 'dev' || !isLocal(req, trustProxy);
  const result =
    path === '/auth/register' ? await accounts.register(body, ip, { rateLimit }) : await accounts.login(body, ip);
  sendAuth(res, result);
}

function bearerMatches(req: IncomingMessage, token: string): boolean {
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
  if (given === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The local admin endpoint for `flagstone admin` and `flagstone inspect`. */
async function handleAdmin(
  server: GameServer,
  token: string,
  path: string,
  req: IncomingMessage,
  res: ServerResponse,
  trustProxy: boolean,
): Promise<void> {
  if (!isLocal(req, trustProxy) || !bearerMatches(req, token)) {
    sendJson(res, 403, { ok: false, error: 'forbidden', message: 'Only local requests with the admin token.' });
    return;
  }
  const body = await readJson(req);
  if (path === '/admin/command') {
    const line =
      typeof body === 'object' && body !== null && 'line' in body && typeof body.line === 'string' ? body.line : null;
    if (line === null) {
      sendJson(res, 400, { ok: false, error: 'bad_request', message: 'Send {"line": "<command>"}.' });
      return;
    }
    sendJson(res, 200, server.runCommand(line, { accountId: null, name: 'cli', role: 'admin' }));
    return;
  }
  const args =
    typeof body === 'object' && body !== null && 'args' in body && Array.isArray(body.args)
      ? body.args.filter((a): a is string => typeof a === 'string')
      : [];
  sendJson(res, 200, server.inspect(args));
}

/** How long open HTTP connections may last once the server stops. */
const CLOSE_GRACE_MS = 1000;

/** How often the host checks tick times and logs a warning when ticks run slow. */
const TICK_REPORT_MS = 60_000;

/**
 * Runs the tick loop on the wall clock, correcting for drift. Once a
 * minute it logs tick-time percentiles if p95 used over half the tick budget.
 */
function startTicking(server: GameServer, log: (line: string) => void): () => void {
  const interval = 1000 / server.world.tickRate;
  let next = performance.now() + interval;
  let nextReport = performance.now() + TICK_REPORT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = (): void => {
    server.tick();
    if (performance.now() >= nextReport) {
      nextReport += TICK_REPORT_MS;
      const s = server.tickStats();
      if (s.p95 > interval / 2)
        log(`slow ticks: p50 ${s.p50} ms, p95 ${s.p95} ms, p99 ${s.p99} ms, max ${s.max} ms (budget ${interval} ms)`);
    }
    next += interval;
    const now = performance.now();
    if (now - next > interval * 10) next = now + interval; // fell far behind: skip, do not burst
    timer = setTimeout(loop, Math.max(0, next - now));
  };
  timer = setTimeout(loop, interval);
  return () => clearTimeout(timer);
}

/** Serves HTTP (client, content, health) and the WebSocket endpoint at /ws, and ticks the world in real time. */
export async function startHost(options: HostOptions): Promise<RunningHost> {
  const { gameDir, clientDir } = options;
  let server = options.server;
  const accounts = options.accounts ?? server.accounts;
  const log = options.log ?? (() => {});
  let content = clientContent(server.project, 0, server.modules.contentTypes, server.modules.serverOnlyContent);
  let assets = servableAssets(server.project);
  let version = 0;
  /** Open `/dev/events` streams (hot reload, dev only). */
  const listeners = new Set<ServerResponse>();

  const trustProxy = options.trustProxy === true;
  const mode = options.mode ?? 'dev';
  let closing = false;
  const http = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = requestPath(req);
    for (const [name, value] of SECURITY_HEADERS) res.setHeader(name, value);
    // A page that waits for the restart asks again over a connection it kept: that must not hold up the stop.
    if (closing) {
      res.writeHead(503, { connection: 'close' });
      res.end();
      return;
    }
    if (path === null) {
      res.writeHead(400);
      res.end();
      return;
    }
    if (
      options.adminToken !== undefined &&
      req.method === 'POST' &&
      (path === '/admin/command' || path === '/admin/inspect')
    ) {
      void handleAdmin(server, options.adminToken, path, req, res, trustProxy).catch((e: unknown) => {
        log(`admin endpoint error: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }
    if (options.editor !== undefined && (path === '/editor' || path.startsWith('/editor/'))) {
      void handleEditor(
        options.editor,
        () => server,
        () => (options.accounts === undefined ? server.accounts : accounts),
        path,
        req,
        res,
      ).catch((e: unknown) => {
        log(`editor endpoint error: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }
    if (req.method === 'POST' && ['/auth/register', '/auth/login', '/auth/logout'].includes(path)) {
      void handleAuth(accounts, path, req, res, trustProxy, mode).catch((e: unknown) => {
        log(`auth error: ${e instanceof Error ? e.message : String(e)}`);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    if (path === '/health')
      return json(res, {
        ok: true,
        game: server.config.id,
        mode,
        tick: server.world.tick,
        players: server.players().length,
        connections: server.connectionCount(),
      });
    if (path === '/game/content.json') return json(res, content);
    if (options.liveReload === true && path === '/dev/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      listeners.add(res);
      req.on('close', () => listeners.delete(res));
      return;
    }
    if (path.startsWith('/game/assets/')) {
      const rel = path.slice('/game/assets/'.length);
      const file = assets.has(rel) ? inside(gameDir, rel) : null;
      return file === null ? notFound(res) : void sendFile(res, file);
    }
    if (clientDir === undefined) return notFound(res);
    const file = inside(clientDir, path === '/' ? 'index.html' : path);
    if (file === null) return notFound(res);
    if (file === inside(clientDir, 'index.html')) return void sendPage(res, file, server.config.name);
    return void sendFile(res, file);
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_EDITOR_INBOUND_BYTES });
  /** Open game sockets by remote address. */
  const perIp = new Map<string, number>();
  http.on('upgrade', (req, socket, head) => {
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (url?.pathname !== '/ws') {
      socket.destroy();
      return;
    }
    const ip = clientAddress(req, trustProxy);
    const limited = !LOOPBACK.has(ip);
    const open = perIp.get(ip) ?? 0;
    if (limited && open >= server.config.server.connectionsPerIp) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
      return;
    }
    if (limited) perIp.set(ip, open + 1);
    let released = !limited;
    const release = (): void => {
      if (released) return;
      released = true;
      const left = (perIp.get(ip) ?? 1) - 1;
      if (left <= 0) perIp.delete(ip);
      else perIp.set(ip, left);
    };
    socket.once('close', release);
    const codec = codecName(url.searchParams.get('codec'));
    // Dev servers also take `?lag=<ms>` per connection, so one server can serve lagged and normal pages.
    const asked = mode === 'dev' ? Number(url.searchParams.get('lag') ?? 0) : 0;
    const perConnection = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), MAX_LAG_MS) : 0;
    const half = Math.max(options.lagMs ?? 0, perConnection) / 2;
    const later = (f: () => void): void => {
      if (half > 0) setTimeout(f, half);
      else f();
    };
    wss.handleUpgrade(req, socket, head, (ws) => {
      const handle = server.openConnection({
        send: (frame) => later(() => ws.send(frame)),
        close: (reason) => later(() => ws.close(4000, reason.slice(0, 100))),
        codec,
      });
      ws.on('message', (data, isBinary) => {
        const frame = frameOf(data, isBinary);
        later(() => handle.receive(frame));
      });
      ws.on('close', () => handle.closed());
      ws.on('error', () => handle.closed());
    });
  });

  await new Promise<void>((done, fail) => {
    http.once('error', fail);
    http.listen(options.port ?? 0, options.host ?? '127.0.0.1', () => done());
  });
  let stopTicking = startTicking(server, log);
  const port = (http.address() as AddressInfo).port;
  const shownHost = options.host === undefined || options.host === '0.0.0.0' ? '127.0.0.1' : options.host;
  const url = `http://${shownHost}:${port}`;
  log(`Serving ${server.config.name} at ${url}`);

  return {
    url,
    port,
    contentChanged() {
      version += 1;
      content = clientContent(server.project, version, server.modules.contentTypes, server.modules.serverOnlyContent);
      assets = servableAssets(server.project);
      for (const res of listeners) res.write('event: reload\ndata: {}\n\n');
    },
    replaceServer(next: GameServer) {
      stopTicking();
      server.close('restart');
      for (const client of wss.clients) client.terminate();
      server = next;
      stopTicking = startTicking(server, log);
      version += 1;
      content = clientContent(server.project, version, server.modules.contentTypes, server.modules.serverOnlyContent);
      assets = servableAssets(server.project);
      for (const res of listeners) res.write('event: reload\ndata: {}\n\n');
    },
    async close() {
      closing = true;
      stopTicking();
      for (const res of listeners) res.end();
      server.close('shutdown');
      for (const client of wss.clients) client.terminate();
      wss.close();
      // Answers under way (the `shutdown` command's) get a moment; then nothing keeps the server up.
      const cut = setTimeout(() => http.closeAllConnections(), CLOSE_GRACE_MS);
      await new Promise<void>((done) => http.close(() => done()));
      clearTimeout(cut);
    },
  };
}
