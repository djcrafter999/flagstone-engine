/**
 * `flagstone-placeholder-art [--tile-size <px>] [--sounds] [--out <dir> | --game <dir>] [--json]`
 *
 * With --sounds also writes the placeholder sounds (content/sounds with
 * --game); --sounds alone writes only those.
 *
 * Writes placeholder.tileset.json, placeholder-tileset.png,
 * character.sprite.json and placeholder-character.png: into --out, or
 * into a game folder's content/tilesets and content/sprites with --game.
 */
import { argv, exit, stderr, stdout } from 'node:process';
import { parseArgs } from 'node:util';
import { TileSizeError } from './generate.ts';
import { writePlaceholderArt, writePlaceholderSounds } from './write.ts';

interface Failure {
  readonly code: string;
  readonly message: string;
  readonly fix: string;
}

function fail(json: boolean, failure: Failure): never {
  if (json) stdout.write(`${JSON.stringify({ ok: false, error: failure }, null, 2)}\n`);
  else stderr.write(`${failure.code} ${failure.message}\n  Fix: ${failure.fix}\n`);
  exit(1);
}

const json = argv.includes('--json');
let values: { 'tile-size'?: string; out?: string; game?: string; sounds?: boolean };
try {
  ({ values } = parseArgs({
    args: argv.slice(2),
    options: {
      'tile-size': { type: 'string' },
      out: { type: 'string' },
      game: { type: 'string' },
      json: { type: 'boolean' },
      sounds: { type: 'boolean' },
    },
    strict: true,
  }));
} catch (error) {
  fail(json, {
    code: 'TWA002',
    message: error instanceof Error ? error.message : String(error),
    fix: 'Usage: [--tile-size <px>] [--sounds] [--out <dir> | --game <game folder>] [--json]',
  });
}

const rawSize = values['tile-size'];
if (rawSize === undefined && values.sounds !== true) {
  fail(json, {
    code: 'TWA002',
    message: 'Missing --tile-size.',
    fix: 'Pass --tile-size 32 (any size from 4 to 256), or --sounds for sounds only.',
  });
}
if (values.out !== undefined && values.game !== undefined) {
  fail(json, {
    code: 'TWA002',
    message: 'Pass --out or --game, not both.',
    fix: 'Use --game <dir> to write into a game folder.',
  });
}
const out = values.game ?? values.out ?? 'placeholder-art';
try {
  const game = values.game !== undefined;
  let art = {};
  if (rawSize !== undefined) {
    if (!/^\d+$/.test(rawSize)) throw new TileSizeError(rawSize);
    art = writePlaceholderArt(out, Number(rawSize), game);
  }
  const written = values.sounds === true ? { ...art, sounds: writePlaceholderSounds(out, game) } : art;
  if (json) stdout.write(`${JSON.stringify({ ok: true, ...written }, null, 2)}\n`);
  else stdout.write(`Wrote ${Object.values(written).flat().join(', ')}.\n`);
} catch (error) {
  if (error instanceof TileSizeError) fail(json, { code: error.code, message: error.message, fix: error.fix });
  throw error;
}
