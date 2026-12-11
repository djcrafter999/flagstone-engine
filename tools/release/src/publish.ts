import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { packAll, publishable } from './packages.ts';

/**
 * `node tools/release/src/publish.ts <version> [--dry-run]`: publishes
 * every engine package at <version> (decision 0054). Refuses unless all
 * of them are at exactly that version (lockstep). The release workflow
 * runs it on a `v<version>` tag after the checks pass.
 *
 * Packages are staged, not published (decision 0061): `pnpm pack` turns
 * `workspace:*` into exact versions, then `npm stage publish` submits each
 * tarball through trusted publishing (OIDC, no token), and the owner
 * approves them on npmjs.com with 2FA. Versions already on the registry
 * are skipped, so a failed run can be re-run.
 */
const version = process.argv[2]?.replace(/^v/, '');
const dryRun = process.argv.includes('--dry-run');
if (version === undefined || !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version)) {
  process.stderr.write('Usage: node tools/release/src/publish.ts <version> [--dry-run]\n');
  process.exit(2);
}
const packages = publishable();
const wrong = packages.filter((p) => p.version !== version);
if (wrong.length > 0) {
  process.stderr.write(
    `These packages are not at ${version}: ${wrong.map((p) => `${p.name}@${p.version}`).join(', ')}.\nSet every package to ${version} (lockstep) and tag again.\n`,
  );
  process.exit(1);
}
const tag = version.includes('-') ? 'next' : 'latest';
const tarballs = packAll(mkdtempSync(join(tmpdir(), 'flagstone-publish-')));
let staged = 0;
for (const p of packages) {
  if (onRegistry(p.name, version)) {
    process.stdout.write(`${p.name}@${version} is already on npm; skipped.\n`);
    continue;
  }
  const file = tarballs.get(p.name);
  if (file === undefined) throw new Error(`No tarball for ${p.name}`);
  execFileSync(
    'npm',
    ['stage', 'publish', file, '--access', 'public', '--tag', tag, '--provenance', ...(dryRun ? ['--dry-run'] : [])],
    { stdio: 'inherit' },
  );
  staged++;
}
process.stdout.write(
  `${dryRun ? 'Checked' : 'Staged'} ${staged} of ${packages.length} packages at ${version} (${tag}).${dryRun || staged === 0 ? '' : ' Approve them on npmjs.com under Staged Packages.'}\n`,
);

/** Whether `name@version` is already published (a staged version does not count). */
function onRegistry(name: string, v: string): boolean {
  try {
    return execFileSync('npm', ['view', `${name}@${v}`, 'version'], { encoding: 'utf8' }).trim() === v;
  } catch {
    return false;
  }
}
