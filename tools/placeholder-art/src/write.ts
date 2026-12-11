import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTRA_FILES } from './extras.ts';
import { generatePlaceholderArt, PLACEHOLDER_FILES } from './generate.ts';
import { encodePng } from './png.ts';
import { generatePlaceholderSounds } from './sounds.ts';

/** Paths written by {@link writePlaceholderArt}. */
export interface WrittenArt {
  readonly tilesetImage: string;
  readonly tileset: string;
  readonly characterImage: string;
  readonly sprite: string;
  /** Creature sheet, item sheet, and their sprite files. */
  readonly extras: readonly string[];
}

/**
 * Generates the placeholder art for `tileSize` and writes the tileset
 * (`placeholder.tileset.json` + PNG) and the character sprite
 * (`character.sprite.json` + PNG), the creature sprites (`rat`,
 * `lurker`) and the item icons (`items.sprite.json`). With `game`, `outDir` is a game folder
 * and the files go to `content/tilesets/` and `content/sprites/`, where
 * they define `<game>:placeholder` and `<game>:character`; otherwise all
 * four go into `outDir`.
 */
export function writePlaceholderArt(outDir: string, tileSize: number, game = false): WrittenArt {
  const art = generatePlaceholderArt(tileSize);
  const tilesetDir = game ? join(outDir, 'content', 'tilesets') : outDir;
  const spriteDir = game ? join(outDir, 'content', 'sprites') : outDir;
  mkdirSync(tilesetDir, { recursive: true });
  mkdirSync(spriteDir, { recursive: true });
  const written: WrittenArt = {
    tilesetImage: join(tilesetDir, PLACEHOLDER_FILES.tilesetImage),
    tileset: join(tilesetDir, PLACEHOLDER_FILES.tileset),
    characterImage: join(spriteDir, PLACEHOLDER_FILES.characterImage),
    sprite: join(spriteDir, PLACEHOLDER_FILES.sprite),
    extras: [
      join(spriteDir, EXTRA_FILES.creatureImage),
      join(spriteDir, EXTRA_FILES.itemImage),
      join(spriteDir, EXTRA_FILES.items),
      ...Object.keys(art.creatureFiles).map((name) => join(spriteDir, `${name}.sprite.json`)),
    ],
  };
  writeFileSync(written.tilesetImage, encodePng(art.tileset));
  writeFileSync(written.tileset, `${JSON.stringify(art.tilesetFile, null, 2)}\n`);
  writeFileSync(written.characterImage, encodePng(art.character));
  writeFileSync(written.sprite, `${JSON.stringify(art.spriteFile, null, 2)}\n`);
  writeFileSync(join(spriteDir, EXTRA_FILES.creatureImage), encodePng(art.creatures));
  writeFileSync(join(spriteDir, EXTRA_FILES.itemImage), encodePng(art.items));
  writeFileSync(join(spriteDir, EXTRA_FILES.items), `${JSON.stringify(art.itemsFile, null, 2)}\n`);
  for (const [name, file] of Object.entries(art.creatureFiles))
    writeFileSync(join(spriteDir, `${name}.sprite.json`), `${JSON.stringify(file, null, 2)}\n`);
  return written;
}

/**
 * Writes the placeholder sounds (`<name>.wav` + `<name>.json`). With
 * `game`, `outDir` is a game folder and they go to `content/sounds/`; a
 * JSON file that is already there is kept (only its sound is rewritten),
 * so cues added to it survive.
 */
export function writePlaceholderSounds(outDir: string, game = false): string[] {
  const dir = game ? join(outDir, 'content', 'sounds') : outDir;
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const sound of generatePlaceholderSounds()) {
    const wav = join(dir, `${sound.name}.wav`);
    writeFileSync(wav, sound.wav);
    written.push(wav);
    const json = join(dir, `${sound.name}.json`);
    if (game && existsSync(json)) continue;
    writeFileSync(json, `${JSON.stringify(sound.file, null, 2)}\n`);
    written.push(json);
  }
  return written;
}
