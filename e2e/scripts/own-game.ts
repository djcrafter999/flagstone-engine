import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const root = join(import.meta.dirname, '../..');

export interface OwnGame {
  /** The running server's address, without a slash at the end. */
  url(): string;
  /** Runs a CLI command (`admin`, `inspect`) against the running server; throws when it fails. */
  cli(...args: string[]): unknown;
}

/**
 * Gives every test of the calling file a fresh copy of the starter on a server
 * of its own, with nobody else in it and nothing left from an earlier test,
 * retry or repeat. The port (`port` plus the worker's number, below 10) and the
 * folder go by worker, so repeats can run side by side. `options` go to
 * e2e/scripts/editor-game.ts.
 */
export function ownGame(name: string, port: number, ...options: string[]): OwnGame {
  const folder = () => `${name}-game-${test.info().parallelIndex}`;
  const ownPort = () => port + (test.info().parallelIndex % 10);
  const url = () => `http://127.0.0.1:${ownPort()}`;
  let server: ChildProcess | undefined;
  test.beforeEach(async () => {
    // Bundling the game's modules for its own server takes several seconds.
    test.slow();
    server = spawn('node', ['e2e/scripts/editor-game.ts', String(ownPort()), folder(), ...options], {
      cwd: root,
      stdio: 'ignore',
    });
    const up = () =>
      fetch(`${url()}/health`).then(
        (r) => r.ok,
        () => false,
      );
    await expect.poll(up, { timeout: 30_000 }).toBe(true);
  });
  test.afterEach(async () => {
    const running = server;
    if (running === undefined || running.exitCode !== null) return;
    // The next test uses the same port.
    const gone = new Promise((resolve) => running.once('exit', resolve));
    running.kill('SIGTERM');
    await gone;
  });
  return {
    url,
    cli: (...args) =>
      JSON.parse(
        execFileSync('node', ['packages/cli/dist/bin.js', ...args, '--dir', `e2e/.tmp/${folder()}`, '--json'], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      ),
  };
}
