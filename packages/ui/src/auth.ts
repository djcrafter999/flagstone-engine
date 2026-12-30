import { AuthResponseSchema } from '@flagstone-engine/protocol';

/** The answer to a login or registration: a session token, or a code and a message to show. */
export type AuthOutcome =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Where the browser keeps its session token (one per origin). */
export const TOKEN_KEY = 'flagstone:token';

/** Calls `POST /auth/login` or `/auth/register` (04-protocol.md). */
export async function authenticate(
  serverUrl: string,
  mode: 'login' | 'register',
  username: string,
  password: string,
): Promise<AuthOutcome> {
  let body: unknown;
  try {
    const response = await fetch(new URL(`/auth/${mode}`, serverUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    body = await response.json();
  } catch {
    return { ok: false, code: 'network', message: 'The server cannot be reached.' };
  }
  const parsed = AuthResponseSchema.safeParse(body);
  if (!parsed.success)
    return { ok: false, code: 'bad_response', message: 'The server answered in a way this page does not understand.' };
  return 'token' in parsed.data
    ? { ok: true, token: parsed.data.token }
    : { ok: false, code: parsed.data.error, message: parsed.data.message };
}

/** Ends the session on the server; errors are ignored (the token is dropped either way). */
export async function logout(serverUrl: string, token: string): Promise<void> {
  try {
    await fetch(new URL('/auth/logout', serverUrl), { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  } catch {
    // Offline: the session simply expires.
  }
}

/** The token storage, swappable in tests. */
export interface TokenStore {
  get(): string | null;
  set(token: string): void;
  clear(): void;
}

/** Keeps the session token in the browser's `localStorage`, so a reload stays logged in. */
export function localTokenStore(storage: Storage = window.localStorage): TokenStore {
  return {
    get: () => storage.getItem(TOKEN_KEY),
    set: (token) => storage.setItem(TOKEN_KEY, token),
    clear: () => storage.removeItem(TOKEN_KEY),
  };
}
