import { cpSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Copies examples/template into this package's template/ so the npm package can run `flagstone new` (decision 0054). */
const from = fileURLToPath(new URL('../../../examples/template/', import.meta.url));
const to = fileURLToPath(new URL('../template/', import.meta.url));
const skip = new Set(['node_modules', 'data', 'dist', '.tmp']);

rmSync(to, { recursive: true, force: true });
cpSync(from, to, {
  recursive: true,
  filter: (src) => !skip.has(src.slice(from.length).split(/[\\/]/)[0] ?? ''),
});
