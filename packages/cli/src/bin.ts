#!/usr/bin/env node
import './exit-flags.ts';
import './quiet-warnings.ts';
import { argv, exit, stderr, stdin, stdout } from 'node:process';

// Loaded after quiet-warnings: node:sqlite warns when it is linked, before any module body runs.
const { runCli } = await import('./cli.ts');
const result = await runCli(argv.slice(2), {
  out: (t) => stdout.write(t),
  err: (t) => stderr.write(t),
  ...(stdin.isTTY ? { input: stdin } : {}),
  exit,
});
if ('running' in result) {
  const stop = (): void => {
    void result.running.close().then(() => exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} else {
  exit(result.code);
}
