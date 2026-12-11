import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EditorBot, realtimeClock, webSocketTransport } from '@flagstone-engine/bots';
import { describe, expect, it } from 'vitest';
import { dev } from '../src/dev.ts';
import { runCli } from '../src/index.ts';

const quiet = { out: () => undefined, err: () => undefined };

async function newGame(): Promise<string> {
  const dir = join(mkdtempSync(join(tmpdir(), 'tw-editor-')), 'g');
  expect((await runCli(['new', dir], quiet)).code).toBe(0);
  return dir;
}

function fakeDir(html: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'tw-web-'));
  writeFileSync(join(dir, 'index.html'), html);
  return dir;
}

describe('editor API in flagstone dev', () => {
  it('logs in an editor, applies live edits to the files, undoes them, refuses invalid ones and reports changes on disk', async () => {
    const dir = await newGame();
    const host = await dev(
      {
        dir,
        port: 0,
        host: '127.0.0.1',
        seed: 1,
        json: true,
        db: ':memory:',
        clientDir: fakeDir('<!doctype html><title>t</title>'),
        editorDir: fakeDir('<!doctype html><html><head><title>editor</title></head><body></body></html>'),
      },
      quiet,
    );
    if (typeof host === 'number') throw new Error('dev failed');
    try {
      const page = await (await fetch(`${host.url}/editor/`)).text();
      const devToken = /name="flagstone-editor-token" content="([^"]+)"/.exec(page)?.[1] ?? '';
      expect(devToken).not.toBe('');
      // Without the dev token there is no password-free login; bulk data needs a session token.
      expect((await fetch(`${host.url}/editor/api/project`)).status).toBe(403);
      const login = await fetch(`${host.url}/editor/api/login`, {
        method: 'POST',
        headers: { 'x-flagstone-editor': devToken, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'editor' }),
      });
      const { token } = (await login.json()) as { token: string };
      const api = (path: string): Promise<Response> =>
        fetch(`${host.url}/editor/api/${path}`, { headers: { authorization: `Bearer ${token}` } });

      const snap = (await (await api('project?tab=t1')).json()) as {
        game: { maps: { id: string }[]; content: Record<string, { id: string }[]> };
      };
      expect(snap.game.maps.map((m) => m.id)).toContain('g:town');
      expect(snap.game.content.items?.map((i) => i.id)).toContain('g:potion');
      const schemas = (await (await api('schemas')).json()) as { content: Record<string, unknown> };
      expect(Object.keys(schemas.content)).toContain('items');

      // Edits go over the game socket as an editor session.
      const editor = await EditorBot.join(await webSocketTransport(`${host.url.replace('http', 'ws')}/ws`), {
        name: 'editor',
        gameId: 'g',
        token,
        tab: 't1',
        clock: realtimeClock(20),
      });
      const chunkFile = join(dir, 'content/maps/town/chunks/0/0_0.json');
      const before = readFileSync(chunkFile, 'utf8');
      const painted = await editor.edit(
        [{ op: 'setTiles', mapId: 'g:town', floor: 0, layer: 'ground', cells: [{ x: 1, y: 1, tile: 6 }] }],
        { label: 'Brush' },
      );
      expect(painted).toMatchObject({ ok: true, files: ['content/maps/town/chunks/0/0_0.json'], canUndo: true });
      expect(readFileSync(chunkFile, 'utf8')).not.toBe(before);

      expect(await editor.undo()).toMatchObject({ ok: true, canUndo: false, canRedo: true });
      expect(JSON.parse(readFileSync(chunkFile, 'utf8'))).toEqual(JSON.parse(before));
      expect(await editor.undo()).toMatchObject({ ok: false });

      const refused = await editor.edit([
        { op: 'putContent', type: 'items', id: 'g:wand', value: { name: 'Wand', sprite: 'g:nope' } },
      ]);
      expect(refused).toMatchObject({ ok: false, problems: [{ code: 'TW1212' }] });

      const created = await editor.edit([{ op: 'putContent', type: 'items', id: 'g:wand', value: { name: 'Wand' } }]);
      expect(created).toMatchObject({ ok: true, files: ['content/items/wand.json'] });
      expect(JSON.parse(readFileSync(join(dir, 'content/items/wand.json'), 'utf8'))).toEqual({ name: 'Wand' });

      // A change from outside: the editor hears it and drops the step it would overwrite.
      writeFileSync(join(dir, 'content/items/wand.json'), '{ "name": "Staff" }\n');
      await editor.waitFor(() => editor.received.some((m) => m.t === 'projectChanged'), {
        what: 'projectChanged',
        timeoutTicks: 200,
      });
      expect(editor.received.find((m) => m.t === 'projectChanged')).toMatchObject({
        external: ['content/items/wand.json'],
        droppedSteps: 1,
      });
      const after = (await (await api('project?tab=t1')).json()) as {
        canUndo: boolean;
        game: { content: Record<string, { id: string; raw: unknown }[]> };
      };
      expect(after.game.content.items?.find((i) => i.id === 'g:wand')?.raw).toEqual({ name: 'Staff' });
      expect(after.canUndo).toBe(false);
      editor.close();
    } finally {
      await host.close();
    }
  }, 60_000);
});
