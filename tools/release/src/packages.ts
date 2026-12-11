import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root (this file is tools/release/src/packages.ts). */
export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** A package the release publishes. */
export interface Publishable {
  readonly name: string;
  readonly version: string;
  readonly dir: string;
}

/** Every package under packages/ and modules/ that is not private, in name order. */
export function publishable(): Publishable[] {
  const out: Publishable[] = [];
  for (const group of ['packages', 'modules']) {
    for (const folder of readdirSync(join(ROOT, group))) {
      const file = join(ROOT, group, folder, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name: string; version: string; private?: boolean };
      if (pkg.private === true) continue;
      out.push({ name: pkg.name, version: pkg.version, dir: join(ROOT, group, folder) });
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Copies the root LICENSE into each package (npm ships a package's own folder only). */
export function copyLicenses(): void {
  for (const p of publishable()) copyFileSync(join(ROOT, 'LICENSE'), join(p.dir, 'LICENSE'));
}

/** The tarball name `pnpm pack` writes for a package. */
export function tarballName(p: Publishable): string {
  return `${p.name.replace(/^@/, '').replace('/', '-')}-${p.version}.tgz`;
}

/** Packs every publishable package into `dest` (built packages expected: run `pnpm build` first). */
export function packAll(dest: string): Map<string, string> {
  const out = resolve(dest);
  mkdirSync(out, { recursive: true });
  copyLicenses();
  const tarballs = new Map<string, string>();
  for (const p of publishable()) {
    execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: p.dir, stdio: 'ignore' });
    const file = join(out, tarballName(p));
    if (!existsSync(file)) throw new Error(`pnpm pack wrote no ${file}`);
    tarballs.set(p.name, file);
  }
  return tarballs;
}
