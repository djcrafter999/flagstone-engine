import { AuthResponseSchema } from '@flagstone-engine/protocol';
import { Bot } from './bot.ts';
import { delayTransport, realtimeClock, webSocketTransport } from './transport.ts';

/** How a bot joins a running server by its address. */
export interface ConnectBotOptions {
  /** Account and character name. */
  readonly name: string;
  /** Account password; default `bot-<name>-password` (for development servers). */
  readonly password?: string;
  /** Defaults to the game the server reports at /health. */
  readonly gameId?: string;
  readonly timeoutTicks?: number;
  /**
   * Network delay in milliseconds, each way: what the bot sends and what it
   * gets arrive that much later. 75 is a round trip of 150. Default 0.
   */
  readonly delayMs?: number;
}

/** Thrown when the auth endpoints refuse; `code` is the server's error code. */
export class AuthError extends Error {
  override readonly name = 'AuthError';
  readonly code: string;
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

async function post(url: URL, body: unknown): Promise<{ token: string } | { error: string; message: string }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const parsed = AuthResponseSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new AuthError('bad_response', `${url} did not answer like a Flagstone auth endpoint.`);
  return parsed.data;
}

/**
 * Registers an account at a running server, or logs in if it already
 * exists. Resolves with a session token for `hello`.
 */
export async function authenticate(url: string, username: string, password: string): Promise<string> {
  const base = new URL(url);
  // Registering first: a login for a name that does not exist yet counts as a failed one, and the server
  // allows few of those from one address.
  const reg = await post(new URL('/auth/register', base), { username, password });
  if ('token' in reg) return reg.token;
  const login = await post(new URL('/auth/login', base), { username, password });
  if ('token' in login) return login.token;
  if (login.error === 'bad_credentials' && reg.error !== 'name_taken') throw new AuthError(reg.error, reg.message);
  throw new AuthError(login.error, login.message);
}

/** Connects a bot to a running server over a real WebSocket, in real time. `url` is the server's http(s) URL. */
export async function connectBot(url: string, options: ConnectBotOptions): Promise<Bot> {
  const delayMs = options.delayMs ?? 0;
  if (!Number.isFinite(delayMs) || delayMs < 0)
    throw new RangeError(`delayMs is ${delayMs}; give a number of milliseconds, 0 or more.`);
  const base = new URL(url);
  const health: unknown = await (await fetch(new URL('/health', base))).json();
  const content: unknown = await (await fetch(new URL('/game/content.json', base))).json();
  const reportedGame =
    typeof health === 'object' && health !== null && 'game' in health && typeof health.game === 'string'
      ? health.game
      : undefined;
  const tickRate =
    typeof content === 'object' && content !== null && 'tickRate' in content && typeof content.tickRate === 'number'
      ? content.tickRate
      : 20;
  const gameId = options.gameId ?? reportedGame;
  if (gameId === undefined) throw new Error(`${url} did not report a game ID at /health.`);
  const token = await authenticate(url, options.name, options.password ?? `bot-${options.name}-password`);
  const ws = new URL('/ws', base);
  ws.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = await webSocketTransport(ws.toString());
  const transport = delayMs === 0 ? socket : delayTransport(socket, (deliver) => setTimeout(deliver, delayMs));
  let bot: Bot | undefined;
  const keepAlive = setInterval(() => bot?.ping(), 15_000);
  transport.onClose(() => clearInterval(keepAlive));
  bot = await Bot.join(transport, {
    name: options.name,
    gameId,
    token,
    clock: realtimeClock(tickRate),
    ...(options.timeoutTicks === undefined ? {} : { timeoutTicks: options.timeoutTicks }),
  });
  return bot;
}
