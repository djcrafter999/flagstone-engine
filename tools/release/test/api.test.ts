import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { apiReport, reportPath } from '../src/api.ts';
import { publishable, ROOT } from '../src/packages.ts';

/**
 * The public API is deliberate (decision 0056): each package's exported
 * declarations must match api/<package>.api.md. After an intended change,
 * `pnpm api:update` rewrites the reports; the diff shows what changed.
 */
const update = process.env['UPDATE_API'] === '1';
const undocumentedFile = join(ROOT, 'api', 'undocumented.json');

describe('API reports', () => {
  const allUndocumented: string[] = [];
  for (const p of publishable()) {
    it(`${p.name} exports what api/ says`, () => {
      const { text, undocumented } = apiReport(p);
      allUndocumented.push(...undocumented.map((u) => `${p.name}${u.slice(1)}`));
      const file = reportPath(ROOT, p);
      if (update) {
        mkdirSync(join(ROOT, 'api'), { recursive: true });
        writeFileSync(file, text);
      }
      expect(existsSync(file), `${file} is missing: run pnpm api:update`).toBe(true);
      expect(text, `The public API of ${p.name} changed: run pnpm api:update and review the diff`).toBe(
        readFileSync(file, 'utf8'),
      );
    });
  }

  it('new public exports have a TSDoc comment', () => {
    const known: string[] = existsSync(undocumentedFile) ? JSON.parse(readFileSync(undocumentedFile, 'utf8')) : [];
    const current = [...new Set(allUndocumented)].sort();
    if (update) writeFileSync(undocumentedFile, `${JSON.stringify(current, null, 2)}\n`);
    else
      expect(
        current.filter((name) => !known.includes(name)),
        'Add a /** comment */ to these exports',
      ).toEqual([]);
  });
});
