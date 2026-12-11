import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ref, scriptRef } from '@flagstone-engine/schema';
import { defineModule, defineScript, type MapInstance } from '@flagstone-engine/sim';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { clientContent } from '../src/content.ts';
import { defineServer } from '../src/module-host.ts';
import { openProject } from '../src/project-files.ts';

const signsModule = defineModule({
  id: 'signs',
  version: '1.0.0',
  contentTypes: { signs: z.strictObject({ text: z.string(), onRead: scriptRef().optional() }) },
  entityTypes: { signpost: z.strictObject({ sign: ref('signs'), glow: z.boolean().default(false) }) },
});

const seen: string[] = [];
let read: ((instance: MapInstance) => void) | undefined;
const signs = defineServer(signsModule, (ctx) => {
  const all = ctx.content('signs');
  for (const p of ctx.placed('signpost'))
    seen.push(`${p.mapId}/${p.entity.id}:${all.get(p.props.sign)?.text}:${p.props.glow}`);
  read = (instance) => {
    const onRead = all.get('test:hello')?.onRead;
    if (onRead !== undefined) ctx.runScript(onRead, instance, { who: 'ada' });
  };
  return {};
});

describe('module content, entity types and scripts', () => {
  it('gives a module its content, placed entities and scripts', async () => {
    const ran: unknown[] = [];
    const script = defineScript('test:shout', (_ctx, args) => ran.push(args));
    const world = await startGame(
      asciiGame(['#####', '#...#', '#####'], {
        config: { modules: [[signs]] },
        entities: [{ id: 's1', type: 'signpost', x: 2, y: 1, props: { sign: 'test:hello' } }],
        files: { 'content/signs/hello.json': { text: 'Hi', onRead: 'test:shout' } },
      }),
      { scripts: [script] },
    );
    expect(seen).toEqual(['test:map/s1:Hi:false']);
    const instance = world.server.world.instances.list()[0];
    if (instance === undefined || read === undefined) throw new Error('not set up');
    read(instance);
    expect(ran).toEqual([{ who: 'ada' }]);
    world.close();
  });
});

describe('server-only content', () => {
  it("keeps a module's serverOnlyContent out of the browser content", async () => {
    const secrets = defineModule({
      id: 'secrets',
      version: '1.0.0',
      contentTypes: { secrets: z.strictObject({ answer: z.number() }), hints: z.strictObject({ text: z.string() }) },
      serverOnlyContent: ['secrets'],
    });
    const world = await startGame(
      asciiGame(['#####', '#...#', '#####'], {
        config: { modules: [[secrets]] },
        files: { 'content/secrets/a.json': { answer: 42 }, 'content/hints/a.json': { text: 'think' } },
      }),
    );
    const { server } = world;
    expect(server.modules.serverOnlyContent).toEqual(['secrets']);
    const sent = clientContent(server.project, 0, server.modules.contentTypes, server.modules.serverOnlyContent);
    expect(Object.keys(sent.content)).toEqual(['hints']);
    expect(server.project.content.get('secrets')?.size).toBe(1);
    world.close();
  });
});

const root = join(import.meta.dirname, '.tmp');
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('openProject with scripts', () => {
  it('loads scripts/ and reports unknown script references', async () => {
    mkdirSync(root, { recursive: true });
    const dir = mkdtempSync(join(root, 'game-'));
    const write = (path: string, text: string): void => {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const spec = asciiGame(['#####', '#...#', '#####'], {
      entities: [
        { id: 'a', type: 'trigger', x: 1, y: 1, props: { onEnter: 'test:hello' } },
        { id: 'b', type: 'trigger', x: 2, y: 1, props: { onEnter: 'test:helo' } },
      ],
    });
    write('flagstone.config.ts', `export default ${JSON.stringify(spec.config)};\n`);
    for (const [path, value] of Object.entries(spec.files))
      write(path, typeof value === 'string' ? value : JSON.stringify(value));
    write(
      'scripts/hello.ts',
      "import { defineScript } from '@flagstone-engine/sim';\nexport default defineScript('test:hello', () => {});\n",
    );
    write('scripts/empty.ts', 'export const x = 1;\n');
    for (const [path, size] of Object.entries(spec.images)) {
      const png = Buffer.alloc(24);
      png.set([137, 80, 78, 71, 13, 10, 26, 10]);
      png.writeUInt32BE(size?.width ?? 1, 16);
      png.writeUInt32BE(size?.height ?? 1, 20);
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), png);
    }
    write('scripts/broken.ts', 'throw new Error("boom");\n');
    const opened = await openProject(dir);
    expect(opened.scripts.map((s) => s.id)).toEqual(['test:hello']);
    expect(opened.problems.map((p) => [p.code, p.file])).toEqual([
      ['TW1215', 'scripts/broken.ts'],
      ['TW1213', 'content/maps/map/entities.json'],
      ['TW1217', 'scripts/empty.ts'],
    ]);
  });
});
