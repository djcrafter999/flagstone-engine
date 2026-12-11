import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PNG } from 'pngjs';

test('flagstone screenshot logs in as a test user and saves a PNG (M4)', ({ baseURL }) => {
  const out = join(mkdtempSync(join(tmpdir(), 'tw-shot-')), 'shot.png');
  const browser = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  const stdout = execFileSync(
    'node',
    [
      'packages/cli/dist/bin.js',
      'screenshot',
      'examples/starter',
      '--url',
      baseURL ?? '',
      '--as',
      'camera',
      '--out',
      out,
      '--size',
      '640x360',
      '--json',
      ...(browser === undefined ? [] : ['--browser', browser]),
    ],
    { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  expect(JSON.parse(stdout)).toMatchObject({
    ok: true,
    file: out,
    self: expect.stringMatching(/^\d+,\d+$/),
    floor: 0,
    pageErrors: [],
  });
  const png = PNG.sync.read(readFileSync(out));
  expect([png.width, png.height]).toEqual([640, 360]);
});

test('flagstone screenshot moves the character, presses keys, chats and clips a panel (M5)', ({ baseURL }) => {
  const out = join(mkdtempSync(join(tmpdir(), 'tw-shot-')), 'bag.png');
  const browser = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  const stdout = execFileSync(
    'node',
    [
      'packages/cli/dist/bin.js',
      'screenshot',
      'examples/starter',
      '--url',
      baseURL ?? '',
      '--as',
      'framer',
      // In the cave, out of sight of the other tests' players at the start.
      '--at',
      '4,3,0,starter:cave',
      '--press',
      'KeyI',
      '--say',
      'cheese',
      '--clip',
      'panel:inventory:bag',
      // The cave's light is fixed, so the time of day changes nothing the other tests see.
      '--time',
      '12:00',
      '--command',
      'inventory:give framer starter:potion 1',
      '--out',
      out,
      '--wait-ms',
      '500',
      '--json',
      ...(browser === undefined ? [] : ['--browser', browser]),
    ],
    { cwd: join(import.meta.dirname, '../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, file: out, self: '4,3', pageErrors: [] });
  const png = PNG.sync.read(readFileSync(out));
  // The bag panel, not the whole 1280x720 page.
  expect(png.width).toBeLessThan(600);
  expect(png.height).toBeLessThan(600);
});
