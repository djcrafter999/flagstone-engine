/**
 * `node tools/boundaries/src/cli.ts [root] [--json]`
 *
 * Exits 1 when any boundary or determinism rule is broken.
 */
import { argv, cwd, exit, stdout } from 'node:process';
import { checkRepo, formatViolation } from './check.ts';

const args = argv.slice(2);
const json = args.includes('--json');
const root = args.find((a) => !a.startsWith('--')) ?? cwd();
const violations = checkRepo(root);

if (json) {
  stdout.write(`${JSON.stringify({ ok: violations.length === 0, violations }, null, 2)}\n`);
} else if (violations.length === 0) {
  stdout.write('Boundaries: no problems found.\n');
} else {
  stdout.write(`${violations.map(formatViolation).join('\n')}\n\nBoundaries: ${violations.length} problem(s).\n`);
}
exit(violations.length === 0 ? 0 : 1);
