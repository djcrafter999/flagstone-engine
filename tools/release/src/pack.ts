import { packAll } from './packages.ts';

/** `node tools/release/src/pack.ts <dest>`: packs every engine package into <dest>. */
const dest = process.argv[2];
if (dest === undefined) {
  process.stderr.write('Usage: node tools/release/src/pack.ts <dest>\n');
  process.exit(2);
}
for (const [name, file] of packAll(dest)) process.stdout.write(`${name}\t${file}\n`);
