import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { type AuthErrorCode, AuthRequestSchema } from '@flagstone-engine/protocol';
import type { GameConfig } from '@flagstone-engine/schema';
import type { Account, Role, Storage } from './storage/storage.ts';

/**
 * Turns a secret into a stored credential and checks secrets against it
 * (the auth provider is replaceable). The default is `passwordProvider`.
 */
export interface AuthProvider {
  readonly id: string;
  createCredential(secret: string): Promise<string>;
  verify(credential: string, secret: string): Promise<boolean>;
}

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

function scryptAsync(secret: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((done, fail) => {
    scrypt(secret, salt, keylen, { N, r, p, maxmem: 256 * N * r }, (err, key) => (err ? fail(err) : done(key)));
  });
}

/** Passwords hashed with scrypt from Node crypto: `scrypt$N$r$p$salt$hash` (base64). */
export const passwordProvider: AuthProvider = {
  id: 'password',
  async createCredential(secret) {
    const salt = randomBytes(16);
    const key = await scryptAsync(secret, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
    return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
  },
  async verify(credential, secret) {
    const [kind, n, r, p, salt, hash] = credential.split('$');
    if (kind !== 'scrypt' || !n || !r || !p || salt === undefined || hash === undefined) return false;
    const expected = Buffer.from(hash, 'base64');
    const key = await scryptAsync(
      secret,
      Buffer.from(salt, 'base64'),
      Number(n),
      Number(r),
      Number(p),
      expected.length,
    );
    return key.length === expected.length && timingSafeEqual(key, expected);
  },
};

/** What a login or registration gave: a session token, or why not. */
export type AuthResult =
  | { readonly ok: true; readonly token: string; readonly account: Account }
  | { readonly ok: false; readonly error: AuthErrorCode; readonly message: string; readonly retryAfterMs?: number };

/** Whose session a token is, or why it can't be used. */
export type SessionResult =
  | { readonly ok: true; readonly account: Account }
  | { readonly ok: false; readonly error: 'bad_token' | 'banned'; readonly message: string };

/** What `Accounts` works with. */
export interface AccountsOptions {
  readonly storage: Storage;
  readonly config: GameConfig;
  readonly provider?: AuthProvider;
  /** Wall clock in ms; tests pass their own. */
  readonly now?: () => number;
}

/** Counts events per key inside a sliding window. */
class WindowCounter {
  private readonly hits = new Map<string, number[]>();
  private readonly windowMs: number;
  constructor(windowMs: number) {
    this.windowMs = windowMs;
  }
  private live(key: string, now: number): number[] {
    const list = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (list.length === 0) this.hits.delete(key);
    else this.hits.set(key, list);
    return list;
  }
  count(key: string, now: number): number {
    return this.live(key, now).length;
  }
  /** Ms until the oldest hit leaves the window. */
  retryAfter(key: string, now: number): number {
    const first = this.live(key, now)[0];
    return first === undefined ? 0 : Math.max(0, first + this.windowMs - now);
  }
  add(key: string, now: number): void {
    this.hits.set(key, [...this.live(key, now), now]);
  }
  clear(key: string): void {
    this.hits.delete(key);
  }
}

/** The form a session token is stored in: its SHA-256 as hex. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

const DAY_MS = 86_400_000;

/**
 * Accounts and sessions: register, log in (rate-limited per IP and per
 * account), resolve tokens, bans and roles. HTTP lives in `host.ts`.
 */
export class Accounts {
  readonly storage: Storage;
  private readonly config: GameConfig;
  private readonly provider: AuthProvider;
  private readonly now: () => number;
  private readonly failuresByAccount: WindowCounter;
  private readonly failuresByIp: WindowCounter;
  private readonly registrations = new WindowCounter(3_600_000);
  /** Verified against when the account does not exist, so timing does not reveal names. */
  private dummyCredential: Promise<string> | undefined;

  constructor(options: AccountsOptions) {
    this.storage = options.storage;
    this.config = options.config;
    this.provider = options.provider ?? passwordProvider;
    this.now = options.now ?? Date.now;
    this.failuresByAccount = new WindowCounter(this.config.server.loginLimit.windowMs);
    this.failuresByIp = new WindowCounter(this.config.server.loginLimit.windowMs);
  }

  /**
   * Creates an account. `options.rateLimit: false` skips the per-IP
   * registration limit (`flagstone dev` for pages on its own machine).
   */
  async register(body: unknown, ip: string, options: { readonly rateLimit?: boolean } = {}): Promise<AuthResult> {
    if (this.config.server.registration === 'closed') {
      return fail('registration_closed', 'Registration is closed on this server.');
    }
    const req = parseRequest(body);
    if (!req.ok) return req;
    const now = this.now();
    if (options.rateLimit !== false && this.registrations.count(ip, now) >= this.config.server.registerPerIpPerHour) {
      return fail(
        'rate_limited',
        'Too many accounts registered from this address. Try again later.',
        this.registrations.retryAfter(ip, now),
      );
    }
    if (this.storage.accountByName(req.username)) return fail('name_taken', `The name ${req.username} is taken.`);
    const credential = await this.provider.createCredential(req.password);
    const account = this.storage.createAccount({ username: req.username, credential, role: 'player', now: this.now() });
    if (account === 'name_taken') return fail('name_taken', `The name ${req.username} is taken.`);
    this.registrations.add(ip, now);
    return { ok: true, account, token: this.issueToken(account.id) };
  }

  async login(body: unknown, ip: string): Promise<AuthResult> {
    const req = parseRequest(body);
    if (!req.ok) return req;
    const now = this.now();
    const name = req.username.toLowerCase();
    const limit = this.config.server.loginLimit;
    if (this.failuresByAccount.count(name, now) >= limit.perAccount) {
      return fail(
        'rate_limited',
        'Too many failed logins for this account. Try again later.',
        this.failuresByAccount.retryAfter(name, now),
      );
    }
    if (this.failuresByIp.count(ip, now) >= limit.perIp) {
      return fail(
        'rate_limited',
        'Too many failed logins from this address. Try again later.',
        this.failuresByIp.retryAfter(ip, now),
      );
    }
    const account = this.storage.accountByName(req.username);
    const credential = account?.credential ?? (await this.dummy());
    const good = (await this.provider.verify(credential, req.password)) && account !== undefined;
    if (!good || !account) {
      this.failuresByAccount.add(name, this.now());
      this.failuresByIp.add(ip, this.now());
      return fail('bad_credentials', 'Wrong username or password.');
    }
    this.failuresByAccount.clear(name);
    const banned = this.banMessage(account);
    if (banned) return fail('banned', banned);
    return { ok: true, account, token: this.issueToken(account.id) };
  }

  /** The account a token belongs to, if the session is live and the account not banned. */
  resolve(token: string): SessionResult {
    const session = this.storage.sessionByHash(hashToken(token));
    if (!session || session.expiresAt <= this.now()) {
      return { ok: false, error: 'bad_token', message: 'The login has expired. Log in again.' };
    }
    const account = this.storage.accountById(session.accountId);
    if (!account) return { ok: false, error: 'bad_token', message: 'The account no longer exists.' };
    const banned = this.banMessage(account);
    if (banned) return { ok: false, error: 'banned', message: banned };
    return { ok: true, account };
  }

  logout(token: string): void {
    this.storage.deleteSession(hashToken(token));
  }

  /** Bans an account (`until` = `PERMANENT_BAN` for no end) and ends its sessions. */
  ban(accountId: number, until: number, reason: string): void {
    this.storage.setBan(accountId, until, reason);
    this.storage.deleteAccountSessions(accountId);
  }

  unban(accountId: number): void {
    this.storage.setBan(accountId, null, null);
  }

  setRole(accountId: number, role: Role): void {
    this.storage.setRole(accountId, role);
  }

  /** Removes expired sessions; call now and then. */
  sweep(): number {
    return this.storage.deleteExpiredSessions(this.now());
  }

  private banMessage(account: Account): string | null {
    if (account.bannedUntil === null || account.bannedUntil <= this.now()) return null;
    const reason = account.banReason ? `: ${account.banReason}` : '';
    return `This account is banned${reason}.`;
  }

  /** Opens a session for an account without a password (tests, local tools). */
  issueToken(accountId: number): string {
    const token = randomBytes(32).toString('base64url');
    const now = this.now();
    this.storage.createSession({
      tokenHash: hashToken(token),
      accountId,
      createdAt: now,
      expiresAt: now + this.config.server.sessionDays * DAY_MS,
    });
    return token;
  }

  /**
   * `flagstone dev` only: a session for the admin account `name`, made
   * (with the development password `<name>-dev-password`, as the client's
   * `?name=`) if it does not exist and raised to admin if it is not.
   */
  async devAdminToken(name: string): Promise<string> {
    let account = this.storage.accountByName(name);
    if (account === undefined) {
      const credential = await this.provider.createCredential(`${name}-dev-password`);
      const made = this.storage.createAccount({ username: name, credential, role: 'admin', now: this.now() });
      if (made === 'name_taken') throw new Error(`Account ${name} appeared while it was being made.`);
      account = made;
    } else if (account.role !== 'admin') this.storage.setRole(account.id, 'admin');
    return this.issueToken(account.id);
  }

  private dummy(): Promise<string> {
    this.dummyCredential ??= this.provider.createCredential(randomBytes(16).toString('hex'));
    return this.dummyCredential;
  }
}

function fail(error: AuthErrorCode, message: string, retryAfterMs?: number): AuthResult {
  return retryAfterMs === undefined ? { ok: false, error, message } : { ok: false, error, message, retryAfterMs };
}

function parseRequest(
  body: unknown,
): { ok: true; username: string; password: string } | { ok: false; error: 'bad_request'; message: string } {
  const parsed = AuthRequestSchema.safeParse(body);
  if (parsed.success) return { ok: true, ...parsed.data };
  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.') || 'body';
  return { ok: false, error: 'bad_request', message: `${field}: ${issue?.message ?? 'invalid'}` };
}
