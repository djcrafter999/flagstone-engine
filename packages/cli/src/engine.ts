import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Where the engine is: a checkout of the repository (this file is
 * packages/cli/{src,dist}/engine) or packages installed from npm, where
 * the template ships inside this package (decision 0054).
 */

/** The `@flagstone-engine/cli` package folder. */
export const CLI_ROOT = fileURLToPath(new URL('../', import.meta.url));

const checkout = fileURLToPath(new URL('../../../', import.meta.url));

/** The repository root when the CLI runs from a checkout, else null. */
export const ENGINE_CHECKOUT: string | null =
  existsSync(join(checkout, 'pnpm-workspace.yaml')) && existsSync(join(checkout, 'examples', 'template'))
    ? checkout
    : null;

/** Kept for callers that look for tools in the checkout; the CLI folder when installed. */
export const ENGINE_ROOT = ENGINE_CHECKOUT ?? CLI_ROOT;

/** The game `new` copies: `examples/template` in a checkout, `template/` in the package. */
export const TEMPLATE_DIR =
  ENGINE_CHECKOUT === null ? join(CLI_ROOT, 'template') : join(ENGINE_CHECKOUT, 'examples', 'template');

/** This CLI's version (all engine packages share it, decision 0054). */
export const CLI_VERSION: string = (() => {
  const pkg: unknown = JSON.parse(readFileSync(join(CLI_ROOT, 'package.json'), 'utf8'));
  return typeof pkg === 'object' && pkg !== null && 'version' in pkg && typeof pkg.version === 'string'
    ? pkg.version
    : '0.0.0';
})();

/** An engine module package found on disk. */
export interface EngineModule {
  readonly id: string;
  readonly dir: string;
  readonly package: string;
  readonly description: string;
}

function readPackage(file: string): Record<string, unknown> | undefined {
  try {
    const pkg: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof pkg === 'object' && pkg !== null && !Array.isArray(pkg)
      ? (pkg as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The engine's modules: every folder of `modules/` in a checkout; when
 * installed, the `@flagstone-engine/*` packages in the game's node_modules
 * whose keywords include `flagstone-module`.
 */
export function engineModules(gameDir: string | undefined): EngineModule[] {
  const roots =
    ENGINE_CHECKOUT === null
      ? [join(gameDir ?? process.cwd(), 'node_modules', '@flagstone-engine'), join(CLI_ROOT, '..')]
      : [join(ENGINE_CHECKOUT, 'modules')];
  const found = new Map<string, EngineModule>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const id of readdirSync(root).sort()) {
      if (found.has(id)) continue;
      const dir = join(root, id);
      const pkg = readPackage(join(dir, 'package.json'));
      if (pkg === undefined) continue;
      const keywords = Array.isArray(pkg['keywords']) ? pkg['keywords'] : [];
      if (ENGINE_CHECKOUT === null && !keywords.includes('flagstone-module')) continue;
      const name = typeof pkg['name'] === 'string' ? pkg['name'] : `@flagstone-engine/${id}`;
      const description = typeof pkg['description'] === 'string' ? pkg['description'] : '';
      found.set(id, { id, dir, package: name, description: description.replace(/^Optional module: /, '') });
    }
  }
  return [...found.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
