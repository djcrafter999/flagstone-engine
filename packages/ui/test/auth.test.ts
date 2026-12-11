import { afterEach, describe, expect, it, vi } from 'vitest';
import { authenticate, localTokenStore, logout, TOKEN_KEY } from '../src/auth.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('authenticate', () => {
  it('posts the credentials and returns the token', async () => {
    const f = answer(200, { token: 'abc' });
    expect(await authenticate('http://game.test/', 'login', 'ada', 'secret pass')).toEqual({ ok: true, token: 'abc' });
    expect(f).toHaveBeenCalledWith(new URL('http://game.test/auth/login'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"username":"ada","password":"secret pass"}',
    });
  });

  it('passes on the server error code and message', async () => {
    answer(409, { error: 'name_taken', message: 'The name ada is taken.' });
    expect(await authenticate('http://game.test/', 'register', 'ada', 'secret pass')).toEqual({
      ok: false,
      code: 'name_taken',
      message: 'The name ada is taken.',
    });
  });

  it('reports a broken answer or no network', async () => {
    answer(500, { nonsense: true });
    expect(await authenticate('http://game.test/', 'login', 'ada', 'x')).toMatchObject({
      ok: false,
      code: 'bad_response',
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline'))),
    );
    expect(await authenticate('http://game.test/', 'login', 'ada', 'x')).toMatchObject({ ok: false, code: 'network' });
    await expect(logout('http://game.test/', 't')).resolves.toBeUndefined();
  });
});

describe('localTokenStore', () => {
  it('keeps one token under a fixed key', () => {
    const data = new Map<string, string>();
    const fake = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, v),
      removeItem: (k: string) => data.delete(k),
    } as unknown as Storage;
    const store = localTokenStore(fake);
    expect(store.get()).toBeNull();
    store.set('tok');
    expect(data.get(TOKEN_KEY)).toBe('tok');
    store.clear();
    expect(store.get()).toBeNull();
  });
});
