import { readFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, normalize, resolve, sep } from 'node:path';

/** Small HTTP helpers shared by the host and the editor routes. */

export const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.map': 'application/json; charset=utf-8',
};

/** Resolves `rel` inside `root`, or null if it would escape it. */
export function inside(root: string, rel: string): string | null {
  const base = resolve(root);
  const target = resolve(base, normalize(rel).replace(/^([/\\])+/, ''));
  return target === base || target.startsWith(base + sep) ? target : null;
}

export async function sendFile(res: ServerResponse, path: string): Promise<void> {
  try {
    const body = await readFile(path);
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' });
    res.end(body);
  } catch {
    notFound(res);
  }
}

export function notFound(res: ServerResponse): void {
  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('Not found');
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': TYPES['.json'] ?? 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}

export const MAX_AUTH_BODY = 4096;

/** Reads a small JSON body; undefined if it is too large or not JSON. Large bodies are drained, not kept. */
export function readJson(req: IncomingMessage, max = MAX_AUTH_BODY): Promise<unknown> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on('end', () => {
      let body: unknown;
      try {
        body = size > max ? undefined : JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = undefined;
      }
      done(body);
    });
    req.on('error', () => done(undefined));
  });
}

export const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
