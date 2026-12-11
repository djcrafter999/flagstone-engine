import { execFileSync } from 'node:child_process';
import { copyLicenses, publishable } from './packages.ts';

/**
 * `node tools/release/src/publish.ts <version> [--dry-run]`: publishes
 * every engine package at <version> (decision 0054). Refuses unless all
 * of them are at exactly that version (lockstep). The release workflow
 * runs it on a `v<version>` tag after the checks pass.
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
copyLicenses();
const tag = version.includes('-') ? 'next' : 'latest';
execFileSync(
  'pnpm',
  ['-r', 'publish', '--access', 'public', '--no-git-checks', '--tag', tag, ...(dryRun ? ['--dry-run'] : [])],
  { stdio: 'inherit' },
);
process.stdout.write(`${dryRun ? 'Checked' : 'Published'} ${packages.length} packages at ${version} (${tag}).\n`);
