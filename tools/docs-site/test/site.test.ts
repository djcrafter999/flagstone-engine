import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSite, type Page, rewriteImage, rewriteLink } from '../src/site.ts';

describe('docs site', () => {
  it('turns links to other pages into page links and the rest into GitHub links', () => {
    const page: Page = { slug: 'x.html', title: 'x', section: 's', source: 'docs/deploy.md', markdown: '' };
    const bySource = new Map([['docs/10-security.md', '10-security.html']]);
    expect(rewriteLink('10-security.md#limits', page, bySource)).toBe('10-security.html#limits');
    expect(rewriteLink('../examples/template/Dockerfile', page, bySource)).toBe(
      'https://github.com/djcrafter999/flagstone-engine/blob/main/examples/template/Dockerfile',
    );
    expect(rewriteLink('https://caddyserver.com', page, bySource)).toBe('https://caddyserver.com');
    expect(rewriteLink('#top', page, bySource)).toBe('#top');
  });

  it('shows images from the public repository', () => {
    const page: Page = { slug: 'index.html', title: 'x', section: 's', source: 'README.md', markdown: '' };
    expect(rewriteImage('docs/images/cave.png', page)).toBe(
      'https://raw.githubusercontent.com/djcrafter999/flagstone-engine/main/docs/images/cave.png',
    );
    expect(rewriteImage('https://example.com/a.png', page)).toBe('https://example.com/a.png');
  });

  it('builds every page, the search index, and no link to a missing page', () => {
    const out = mkdtempSync(join(tmpdir(), 'tw-site-'));
    const pages = buildSite(out);
    expect(pages.length).toBeGreaterThan(30);
    for (const file of ['index.html', 'deploy.html', 'reference-cli.html', 'module-combat.html', 'search-index.js'])
      expect(existsSync(join(out, file)), file).toBe(true);
    const broken: string[] = [];
    for (const file of readdirSync(out).filter((f) => f.endsWith('.html')))
      for (const [, href] of readFileSync(join(out, file), 'utf8').matchAll(/href="([^"#:]+\.html)/g))
        if (href !== undefined && !existsSync(join(out, href))) broken.push(`${file} -> ${href}`);
    expect(broken).toEqual([]);
  }, 60_000);
});
