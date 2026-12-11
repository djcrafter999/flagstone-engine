import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `node tools/release/src/public-tree.ts <message> [--parent <commit>]`:
 * makes a commit of HEAD's files without the paths in
 * tools/release/private-paths.txt (decision 0060) and prints its id. The
 * working tree and branches are left alone. Push the commit to the public
 * repository's main branch; pass the public repository's current main as
 * --parent so each release adds one commit on top of the last.
 */
const args = process.argv.slice(2);
const parentAt = args.indexOf('--parent');
const parent = parentAt >= 0 ? args[parentAt + 1] : undefined;
const message = args.find((arg, i) => !arg.startsWith('--') && (parentAt < 0 || i !== parentAt + 1));
if (message === undefined || (parentAt >= 0 && parent === undefined)) {
  process.stderr.write('Usage: node tools/release/src/public-tree.ts <message> [--parent <commit>]\n');
  process.exit(2);
}

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const entries = readFileSync(join(root, 'tools/release/private-paths.txt'), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

const dir = mkdtempSync(join(tmpdir(), 'flagstone-public-'));
const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
const git = (...gitArgs: string[]): string => execFileSync('git', gitArgs, { cwd: root, env, encoding: 'utf8' }).trim();
try {
  git('read-tree', 'HEAD');
  for (const entry of entries) git('rm', '--cached', '-r', '-q', '--ignore-unmatch', '--', entry.replace(/\/$/, ''));
  const tree = git('write-tree');
  const commit = git('commit-tree', tree, ...(parent === undefined ? [] : ['-p', parent]), '-m', message);
  process.stdout.write(`${commit}\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
