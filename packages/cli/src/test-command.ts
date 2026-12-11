import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parse, str } from './args.ts';
import { ENGINE_ROOT } from './engine.ts';
import { type Io, reportFailure } from './output.ts';

export const TEST_USAGE = `Usage: flagstone test [pattern...] [--name <text>] [--dir <game>] [--json]

Runs the game's scenario tests headless with Vitest: tests/**/*.test.ts and
modules/**/*.test.ts. Each pattern keeps the test files whose path contains
it (\`flagstone test game\`). Time in tests is simulated, so a suite runs
in seconds. Exits 1 if any test fails.

--name   only tests whose name contains this text (a regular expression)

First, when the game has a tsconfig.json, its scripts, map scripts, tests
and modules are type-checked; type errors fail the run (TWC040) before any
test runs. --no-typecheck skips that.

--json   a summary: counts, and each failure with its file, name and message
`;

/** One failed test in the summary. */
interface Failure {
  readonly file: string;
  readonly name: string;
  readonly message: string;
}

/** The parts of Vitest's task tree the summary reads. */
interface TaskLike {
  readonly type: string;
  readonly name: string;
  readonly mode?: string;
  readonly filepath?: string;
  readonly tasks?: readonly TaskLike[];
  readonly result?: { readonly state?: string; readonly errors?: readonly { readonly message?: string }[] };
}

const sink = (write: (text: string) => void): Writable =>
  new Writable({
    write(chunk: Buffer | string, _encoding, done) {
      write(String(chunk));
      done();
    },
  });

/** Type-checks the game with its tsconfig.json: null when clean, else the compiler's messages. */
function typecheck(dir: string): string | null {
  const tsc = [
    join(dir, 'node_modules', 'typescript', 'bin', 'tsc'),
    join(ENGINE_ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
  ].find((f) => existsSync(f));
  if (tsc === undefined) return null;
  const r = spawnSync(process.execPath, [tsc, '--noEmit', '-p', join(dir, 'tsconfig.json')], {
    cwd: dir,
    encoding: 'utf8',
  });
  return r.status === 0 ? null : `${r.stdout}${r.stderr}`.trim();
}

export async function testCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(
    args,
    { dir: { type: 'string' }, name: { type: 'string' }, 'no-typecheck': { type: 'boolean' } },
    TEST_USAGE,
  );
  const name = str(p.values['name']);
  const json = p.values['json'] === true;
  const dir = resolve(str(p.values['dir']) ?? '.');
  if (!existsSync(join(dir, 'flagstone.config.ts')))
    return reportFailure(io, json, {
      code: 'TW1009',
      message: `No flagstone.config.ts in ${dir}.`,
      fix: 'Run the command in a game folder, or pass --dir.',
    });
  if (p.values['no-typecheck'] !== true && existsSync(join(dir, 'tsconfig.json'))) {
    const errors = typecheck(dir);
    if (errors !== null)
      return reportFailure(io, json, {
        code: 'TWC040',
        message: `Type errors:\n${errors}`,
        fix: 'Fix the types at the places listed (`flagstone docs module <id>` shows module APIs), or pass --no-typecheck to run the tests anyway.',
      });
  }
  const { startVitest } = await import('vitest/node');
  const quiet = sink(() => undefined);
  const started = Date.now();
  const vitest = await startVitest(
    [...p.positionals],
    {
      root: dir,
      config: false,
      run: true,
      // Show console output of tests (Vitest's Node API hides it by default).
      silent: json,
      watch: false,
      passWithNoTests: false,
      ...(name === undefined ? {} : { testNamePattern: name }),
      include: ['tests/**/*.test.ts', 'modules/**/*.test.ts'],
      exclude: ['**/node_modules/**', '**/data/**'],
      // Workers drop the SQLite experimental warning as the CLI does (before tests load node:sqlite).
      setupFiles: [fileURLToPath(new URL(`./quiet-warnings${extname(import.meta.url)}`, import.meta.url))],
      ...(json ? { reporters: [{}] } : {}),
    },
    {},
    json ? { stdout: quiet, stderr: quiet } : { stdout: sink(io.out), stderr: sink(io.err) },
  );
  const files = vitest.state.getFiles() as unknown as TaskLike[];
  await vitest.close();
  const counts = { passed: 0, failed: 0, skipped: 0 };
  const failures: Failure[] = [];
  const walk = (task: TaskLike, file: string, prefix: string): void => {
    const name = prefix === '' ? task.name : `${prefix} > ${task.name}`;
    if (task.type === 'test') {
      const state = task.result?.state;
      if (state === 'pass') counts.passed++;
      else if (state === 'fail') {
        counts.failed++;
        failures.push({ file, name, message: task.result?.errors?.[0]?.message ?? 'failed' });
      } else counts.skipped++;
      return;
    }
    for (const child of task.tasks ?? []) walk(child, file, task.type === 'suite' ? name : prefix);
  };
  const fileErrors: Failure[] = [];
  for (const f of files) {
    const file = relative(dir, f.filepath ?? f.name);
    if (f.result?.state === 'fail' && (f.tasks ?? []).length === 0)
      fileErrors.push({ file, name: '(file)', message: f.result.errors?.[0]?.message ?? 'failed to load' });
    for (const child of f.tasks ?? []) walk(child, file, '');
  }
  failures.push(...fileErrors);
  const ok = files.length > 0 && failures.length === 0;
  if (files.length === 0) {
    return reportFailure(io, json, {
      code: 'TWC039',
      message: `No test files matched${p.positionals.length > 0 ? ` '${p.positionals.join(' ')}'` : ''}.`,
      fix: 'Put scenario tests in tests/<name>.test.ts, or pick a pattern from a test file name.',
    });
  }
  if (json)
    io.out(
      `${JSON.stringify({ ok, files: files.length, ...counts, failed: failures.length, durationMs: Date.now() - started, failures })}\n`,
    );
  return ok ? 0 : 1;
}
