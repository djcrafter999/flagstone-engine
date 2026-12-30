import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asciiGame, writeGameFolder } from '@flagstone-engine/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

/**
 * The restore steps of docs/deploy.md bring the backup back after a
 * crash, when the old database's `-wal` file is still there. The test runs
 * the guide's own file commands, so the guide cannot drift from what works.
 */
const guide = readFileSync(fileURLToPath(new URL('../../../docs/deploy.md', import.meta.url)), 'utf8');
const BACKUP = 'mygame-2026-12-11T04-17-00Z.db';

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) if (c.exitCode === null) c.kill('SIGKILL');
});

/** The guide's `sh` block that holds `text`, without its list indent. */
function block(text: string): string {
  const found = [...guide.matchAll(/^ *```sh\n([\s\S]*?)^ *```$/gm)]
    .map((m) => m[1] ?? '')
    .find((b) => b.includes(text));
  if (found === undefined) throw new Error(`docs/deploy.md has no sh block with '${text}'`);
  return found.replace(/^ {2}/gm, '');
}

/** The commands the guide runs on the files, for a game in `dir`; changing the owner needs root, so that part goes. */
const RESTORES: Record<string, (dir: string) => string> = {
  systemd: (dir) =>
    block('systemctl stop mygame')
      .split('\n')
      .filter((line) => !line.startsWith('systemctl'))
      .join('\n')
      .replaceAll('/srv/mygame', dir)
      .replace('-o flagstone -g flagstone ', ''),
  Docker: () => {
    const inside = /sh -ec '\n([\s\S]*?)'/.exec(block('compose.yaml stop game'))?.[1] ?? '';
    return `cp ./${BACKUP} data/restore.db\nsh -ec '${inside.replace(/^.*chown.*$/m, '')}'`;
  },
};

/** Starts `flagstone dev` on the game's database and resolves with its URL. */
function startServer(dir: string): Promise<{ child: ChildProcess; url: string }> {
  const bin = fileURLToPath(new URL('../dist/bin.js', import.meta.url));
  const child = spawn(
    process.execPath,
    [bin, 'dev', dir, '--port', '0', '--json', '--db', join(dir, 'data/mygame.db')],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  children.push(child);
  return new Promise((done, fail) => {
    let out = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      out += chunk.toString();
      const url = /"url":"([^"]+)"/.exec(out)?.[1];
      if (url !== undefined) done({ child, url });
    });
    child.on('exit', (code) => fail(new Error(`server exited with ${code}: ${out}`)));
  });
}

async function auth(url: string, action: 'login' | 'register', username: string): Promise<number> {
  const response = await fetch(`${url}/auth/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'correct horse' }),
  });
  return response.status;
}

describe('restoring a backup after a crash (docs/deploy.md)', () => {
  it.each(Object.keys(RESTORES))(
    'the %s steps bring the backup back, not the crashed world',
    async (kind) => {
      const dir = writeGameFolder(asciiGame(['####', '#..#', '####']));
      mkdirSync(join(dir, 'data'), { recursive: true });
      const db = join(dir, 'data/mygame.db');
      const first = await startServer(dir);
      expect(await auth(first.url, 'register', 'early')).toBe(200);
      const backup = await runCli(['db', 'backup', dir, '--db', db, '--out', join(dir, BACKUP), '--json'], {
        out: () => {},
        err: () => {},
      });
      expect('code' in backup && backup.code).toBe(0);
      expect(await auth(first.url, 'register', 'late')).toBe(200);
      first.child.removeAllListeners('exit');
      const gone = new Promise((done) => first.child.once('exit', done));
      first.child.kill('SIGKILL');
      await gone;
      expect(existsSync(`${db}-wal`)).toBe(true);

      const script = RESTORES[kind]?.(dir) ?? '';
      expect(script).toContain('mygame.db-wal');
      // Without -e, as when the block is pasted into a shell.
      execFileSync('sh', ['-c', script], { cwd: dir });
      const second = await startServer(dir);
      expect(await auth(second.url, 'login', 'early')).toBe(200);
      expect(await auth(second.url, 'login', 'late')).toBe(401);
      second.child.removeAllListeners('exit');
    },
    30_000,
  );

  it.each(Object.keys(RESTORES))('with a mistyped backup name the %s steps delete nothing', (kind) => {
    const dir = writeGameFolder(asciiGame(['####', '#..#', '####']));
    mkdirSync(join(dir, 'data'), { recursive: true });
    const files = ['mygame.db', 'mygame.db-wal', 'mygame.db-shm'].map((name) => join(dir, 'data', name));
    for (const file of files) writeFileSync(file, 'old');
    expect(() => execFileSync('sh', ['-c', RESTORES[kind]?.(dir) ?? ''], { cwd: dir, stdio: 'ignore' })).toThrow();
    for (const file of files) expect(readFileSync(file, 'utf8')).toBe('old');
  });
});
