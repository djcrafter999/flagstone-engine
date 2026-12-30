import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authenticate } from '@flagstone-engine/bots';
import { GameServer, startHost } from '@flagstone-engine/server';
import { expect, it } from 'vitest';
import { asciiGame, projectOf } from '../src/index.ts';

it('any number of new bots can join a dev server, and come back', async () => {
  const project = projectOf(asciiGame(['####', '#..#', '####']));
  const host = await startHost({
    server: new GameServer({ project }),
    gameDir: mkdtempSync(join(tmpdir(), 'tw-bots-')),
    port: 0,
    mode: 'dev',
  });
  try {
    const names = Array.from({ length: 25 }, (_, i) => `bot${i}`);
    for (const name of [...names, ...names])
      expect(await authenticate(host.url, name, `bot-${name}-password`)).not.toBe('');
    await expect(authenticate(host.url, 'bot0', 'not the password')).rejects.toMatchObject({ code: 'bad_credentials' });
  } finally {
    await host.close();
  }
});
