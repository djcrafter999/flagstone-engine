import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROBLEM_AREAS, PROBLEM_CODES } from '@flagstone-engine/schema';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const CODE = /['"`](TW[A-Z]?\d{3,4})['"`]/g;

function sources(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (name.endsWith('.ts')) out.push(path);
  }
  return out;
}

/** Every code the engine's source uses, with the first file that uses it. */
function usedCodes(): Map<string, string> {
  const used = new Map<string, string>();
  for (const group of ['packages', 'modules', 'tools']) {
    for (const pkg of readdirSync(join(repo, group))) {
      const src = join(repo, group, pkg, 'src');
      let files: string[];
      try {
        files = sources(src, []);
      } catch {
        continue;
      }
      for (const file of files) {
        if (file.endsWith('codes.ts')) continue;
        for (const m of readFileSync(file, 'utf8').matchAll(CODE)) {
          const code = m[1];
          if (code !== undefined && !used.has(code)) used.set(code, file.slice(repo.length));
        }
      }
    }
  }
  return used;
}

describe('error-code catalogue', () => {
  const used = usedCodes();

  it('covers every code the source uses', () => {
    const missing = [...used].filter(([code]) => PROBLEM_CODES[code] === undefined).map(([c, f]) => `${c} (${f})`);
    expect(missing).toEqual([]);
  });

  it('lists no code the source does not use', () => {
    const unused = Object.keys(PROBLEM_CODES).filter((code) => !used.has(code));
    expect(unused).toEqual([]);
  });

  it('has a title, a known area, an explanation and a fix for each code', () => {
    for (const [code, info] of Object.entries(PROBLEM_CODES)) {
      expect(code).toMatch(/^TW[A-Z]?\d{3,4}$/);
      expect(Object.hasOwn(PROBLEM_AREAS, info.area)).toBe(true);
      expect(info.title.length).toBeGreaterThan(3);
      expect(info.explanation).toMatch(/\.$/);
      expect(info.fix.length).toBeGreaterThan(5);
    }
  });
});
