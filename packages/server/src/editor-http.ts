import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Accounts } from './accounts.ts';
import type { GameServer } from './game-server.ts';
import { inside, LOOPBACK, notFound, readJson, sendFile, sendJson } from './http-util.ts';

/** How the host serves the editor. */
export interface EditorHostOptions {
  /** The built editor app (index.html and assets), served at `/editor/`. */
  readonly appDir?: string;
  /**
   * Per-run secret written into the editor page (`flagstone dev`). With
   * it a page on this machine logs in as an admin by name, without a
   * password (`POST /editor/api/login`). Without it the page shows a login
   * form for a moderator or admin account.
   */
  readonly devToken?: string;
  /** Called when a page asks to play at a place ("Play here"); answers the URL to open. */
  readonly playHere?: (at: { map: string; x: number; y: number; floor: number }) => Promise<PlayHereResult>;
}

/** The page to open for "Play here", or why there is none. */
export type PlayHereResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly message: string };

const sameToken = (given: string | undefined, token: string | undefined): boolean => {
  if (given === undefined || token === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

const forbidden = (res: ServerResponse, message: string): void =>
  sendJson(res, 403, { ok: false, error: 'forbidden', message });

const DevLoginBody = z.strictObject({ name: z.string().regex(/^[A-Za-z0-9_]{3,16}$/) });

/**
 * The editor's routes (06-editor.md): the page at `/editor/` and the JSON
 * API under `/editor/api/`. Edits travel over the game socket (an editor
 * session); these routes serve the bulk data: `project` and `schemas`
 * need the session token of a moderator or admin (`Authorization: Bearer`).
 * In `flagstone dev`, `login` gives a page on this machine that carries
 * the per-run token an admin session by name, and `play` opens "Play here".
 */
export async function handleEditor(
  options: EditorHostOptions,
  server: () => GameServer,
  accounts: () => Accounts,
  path: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const local = LOOPBACK.has(req.socket.remoteAddress ?? '');
  if (path.startsWith('/editor/api/')) {
    const route = path.slice('/editor/api/'.length);
    const dev = local && sameToken(req.headers['x-flagstone-editor'] as string | undefined, options.devToken);
    if (route === 'login' || route === 'play') {
      if (!dev) return forbidden(res, 'Only the editor page of `flagstone dev` on this machine may do that.');
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      const body = await readJson(req);
      if (route === 'login') {
        const parsed = DevLoginBody.safeParse(body);
        if (!parsed.success)
          return sendJson(res, 400, { ok: false, error: 'bad_request', message: 'Send {"name"}: 3-16 letters.' });
        const token = await accounts().devAdminToken(parsed.data.name);
        return sendJson(res, 200, { ok: true, token });
      }
      const at = body as { map?: unknown; x?: unknown; y?: unknown; floor?: unknown } | undefined;
      if (
        options.playHere === undefined ||
        typeof at?.map !== 'string' ||
        !Number.isInteger(at.x) ||
        !Number.isInteger(at.y) ||
        !Number.isInteger(at.floor)
      )
        return sendJson(res, 400, { ok: false, error: 'bad_request', message: 'Send {"map", "x", "y", "floor"}.' });
      return sendJson(
        res,
        200,
        await options.playHere({ map: at.map, x: Number(at.x), y: Number(at.y), floor: Number(at.floor) }),
      );
    }
    if (req.method !== 'GET') {
      res.writeHead(405);
      res.end();
      return;
    }
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const session = bearer === undefined ? undefined : accounts().resolve(bearer);
    if (session?.ok !== true || session.account.role === 'player')
      return forbidden(res, 'Log in with a moderator or admin account.');
    const s = server();
    if (route === 'project')
      return sendJson(
        res,
        200,
        s.live.snapshot({
          session: 0,
          accountId: session.account.id,
          name: session.account.username,
          tab: url.searchParams.get('tab') ?? 'default',
        }),
      );
    if (route === 'schemas') return sendJson(res, 200, s.live.schemas());
    if (route === 'instance') {
      const key = url.searchParams.get('key') ?? '';
      const instance = s.world.instances.list().find((i) => i.key === key);
      if (instance === undefined) return notFound(res);
      return sendJson(res, 200, { key, mapId: instance.mapId, overrides: instance.tileOverrides() });
    }
    return notFound(res);
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }
  if (options.appDir === undefined) return notFound(res);
  if (path === '/editor') {
    res.writeHead(302, { location: '/editor/' });
    res.end();
    return;
  }
  const rel = path.slice('/editor/'.length);
  if (rel === '' || rel === 'index.html') {
    const file = inside(options.appDir, 'index.html');
    if (file === null) return notFound(res);
    let html: string;
    try {
      html = await readFile(file, 'utf8');
    } catch {
      return notFound(res);
    }
    // Only pages opened on this machine get the dev token; others log in.
    const meta =
      local && options.devToken !== undefined
        ? `<meta name="flagstone-editor-token" content="${options.devToken}">`
        : '';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html.replace('</head>', `${meta}\n</head>`));
    return;
  }
  const file = inside(options.appDir, rel);
  return file === null ? notFound(res) : sendFile(res, file);
}
