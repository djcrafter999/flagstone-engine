import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decodePng, generatePlaceholderArt, generatePlaceholderSounds } from '../src/index.ts';

const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');

describe('examples/starter art (decision 0008 D, 0019)', () => {
  it('matches what the generator makes at 32 px', () => {
    const art = generatePlaceholderArt(32);
    const fix = 'Regenerate with: pnpm art:placeholder --tile-size 32 --game examples/starter';
    for (const [file, image] of [
      ['content/tilesets/placeholder-tileset.png', art.tileset],
      ['content/sprites/placeholder-character.png', art.character],
      ['content/sprites/placeholder-creatures.png', art.creatures],
      ['content/sprites/placeholder-items.png', art.items],
    ] as const) {
      const committed = decodePng(readFileSync(join(starter, file)));
      expect({ width: committed.width, height: committed.height }, `${file}. ${fix}`).toEqual({
        width: image.width,
        height: image.height,
      });
      expect(
        Buffer.compare(Buffer.from(committed.data), Buffer.from(image.data)),
        `${file} pixels differ. ${fix}`,
      ).toBe(0);
    }
    const files: [string, unknown][] = [
      ['content/tilesets/placeholder.tileset.json', art.tilesetFile],
      ['content/sprites/character.sprite.json', art.spriteFile],
      ['content/sprites/items.sprite.json', art.itemsFile],
      ...Object.entries(art.creatureFiles).map(([name, file]): [string, unknown] => [
        `content/sprites/${name}.sprite.json`,
        file,
      ]),
    ];
    for (const [file, value] of files)
      expect(JSON.parse(readFileSync(join(starter, file), 'utf8')), `${file}. ${fix}`).toEqual(value);
  });
});

describe('examples/starter sounds', () => {
  it('match what the generator makes', () => {
    for (const sound of generatePlaceholderSounds()) {
      const file = `content/sounds/${sound.name}.wav`;
      expect(
        Buffer.compare(readFileSync(join(starter, file)), Buffer.from(sound.wav)),
        `${file} differs. Regenerate with: pnpm art:placeholder --sounds --game examples/starter`,
      ).toBe(0);
    }
  });
});
