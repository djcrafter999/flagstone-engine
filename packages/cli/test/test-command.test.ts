import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.ts';

async function run(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const result = await runCli(args, { out: (t) => out.push(t), err: (t) => err.push(t) });
  return { code: result.code, out: out.join(''), json: () => JSON.parse(out.join('')) as Record<string, unknown> };
}

describe('flagstone test', () => {
  it("runs a new game's scenario tests, filters them and reports failures", async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'tw-test-')), 'g');
    expect((await run(['new', dir])).code).toBe(0);

    const all = await run(['test', '--dir', dir, '--json']);
    expect(all.json()).toMatchObject({ ok: true, files: 1, passed: 2, failed: 0 });
    const byName = await run(['test', '--name', 'elder', '--dir', dir, '--json']);
    expect(byName.json()).toMatchObject({ ok: true, passed: 1, skipped: 1 });

    writeFileSync(
      join(dir, 'tests', 'broken.test.ts'),
      "import { expect, it } from 'vitest';\nit('adds up', () => { expect(1 + 1).toBe(3); });\n",
    );
    const broken = await run(['test', 'broken', '--dir', dir, '--json']);
    expect(broken.code).toBe(1);
    expect(broken.json()).toMatchObject({ ok: false, failed: 1 });
    expect((broken.json().failures as { name: string; message: string }[])[0]).toMatchObject({
      name: 'adds up',
      file: 'tests/broken.test.ts',
    });

    const none = await run(['test', 'nothing-here', '--dir', dir, '--json']);
    expect(none.code).toBe(1);
    expect(none.out).toContain('TWC039');
  }, 120_000);
});
