import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse, positional, str, UsageError } from './args.ts';
import { type Io, reportFailure, reportOk } from './output.ts';

export const MODULE_USAGE = `Usage: flagstone module new <id> [--dir <game>] [--no-enable] [--json]

Scaffolds a game-local module in <game>/modules/<id>/:
  shared.ts     definition: config schema, an example intent and event, API type
  server.ts     server part: handles the intent, returns the API (ctx.use('<id>'))
  client.ts     browser part: reacts to the event
  <id>.test.ts  a scenario test (Vitest with @flagstone-engine/testkit)
  README.md     what the module does, for people and agents

It adds "#<id>" to the game's package.json imports (the browser gets client.ts,
the server server.ts) and enables the module in flagstone.config.ts, unless
--no-enable. Rename or remove the example intent and event.
`;

/** `my-quests` -> `myQuests`. */
export function camel(id: string): string {
  return id.replace(/[-_]+([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

const pascal = (id: string): string => {
  const c = camel(id);
  return `${c[0]?.toUpperCase() ?? ''}${c.slice(1)}`;
};

/** The scaffold's files, by path inside the module folder. */
export function moduleFiles(id: string): Record<string, string> {
  const v = camel(id);
  const P = pascal(id);
  return {
    'shared.ts': `import { z } from '@flagstone-engine/schema';
import { defineEvent, defineIntent, defineModule } from '@flagstone-engine/sim';

/** The module's config, given next to it in flagstone.config.ts: [${v}, { ... }]. */
export const ${P}ConfigSchema = z.strictObject({
  greeting: z.string().min(1).default('Hello').describe('Text the ping intent answers with.'),
});
export type ${P}Config = z.output<typeof ${P}ConfigSchema>;

/** Example intent: a player (or bot, or script) asks for a greeting. Names start with '${id}:'. */
export const PingIntent = defineIntent({ name: '${id}:ping', schema: z.strictObject({}) });

/** Example event: sent to the player who pinged. */
export const Pinged = defineEvent({
  name: '${id}:pinged',
  schema: z.strictObject({ text: z.string() }),
  broadcast: false,
});

export const ${v}Module = defineModule({
  id: '${id}',
  version: '0.1.0',
  configSchema: ${P}ConfigSchema,
  intents: { PingIntent },
  events: { Pinged },
});

/** What other modules and scripts get from ctx.use('${id}'). */
export interface ${P}Api {
  readonly config: ${P}Config;
  /** How many pings the server answered since it started. */
  pings(): number;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    '${id}': ${P}Api;
  }
}
`,
    'server.ts': `import { defineServer } from '@flagstone-engine/server';
import { OK } from '@flagstone-engine/sim';
import { PingIntent, Pinged, type ${P}Api, ${v}Module } from './shared.ts';

export const ${v} = defineServer(${v}Module, (ctx): ${P}Api => {
  let pings = 0;
  ctx.intent(PingIntent, (_instance, entity) => {
    pings += 1;
    ctx.notify(Pinged, { text: ctx.config.greeting }, [entity]);
    return OK;
  });
  return { config: ctx.config, pings: () => pings };
});
`,
    'client.ts': `import { defineClient } from '@flagstone-engine/client';
import { Pinged, ${v}Module } from './shared.ts';

export const ${v} = defineClient(${v}Module, (ctx) => {
  ctx.on(Pinged, (e) => ctx.log(e.text));
  return {};
});
`,
    [`${id}.test.ts`]: `import { fileURLToPath } from 'node:url';
import { scenario } from '@flagstone-engine/testkit';
import { expect } from 'vitest';
import type {} from './shared.ts';

const game = fileURLToPath(new URL('../..', import.meta.url));

scenario('${id}: ping answers with the greeting', async (t) => {
  const world = await t.startGame(game);
  const alice = await world.bot('alice');
  expect(await alice.intent('${id}:ping', {})).toEqual({ ok: true });
  await world.advance({ ticks: 1 });
  expect(alice.events().find((e) => e.name === '${id}:pinged')?.data).toEqual({ text: 'Hello' });
  expect(world.server.modules.use('${id}').pings()).toBe(1);
});
`,
    'README.md': `# ${id}

What this module adds to the game, in a few sentences.

\`\`\`ts
import { ${v} } from '#${id}';

modules: [[${v}, { greeting: 'Hello' }]]
\`\`\`

## Config

| Field | Default | Meaning |
|-------|---------|---------|
| \`greeting\` | \`Hello\` | Text the ping intent answers with. |

## Intents

- \`${id}:ping\` \`{}\`: answers with the \`${id}:pinged\` event.

## Events

- \`${id}:pinged\` \`{ text }\`: sent to the player who pinged.

## API (\`ctx.use('${id}')\`)

\`config\`, \`pings()\`.
`,
  };
}

/**
 * Adds the module to a config text: an import after the last import, and
 * an entry at the end of \`modules\` (or a new \`modules\` field). Returns null
 * when the text does not have the expected shape.
 */
export function enableInConfig(text: string, id: string): string | null {
  const v = camel(id);
  if (text.includes(`'#${id}'`)) return text;
  const imports = [...text.matchAll(/^import .*;$/gm)];
  const last = imports.at(-1);
  if (last === undefined) return null;
  const at = last.index + last[0].length;
  let out = `${text.slice(0, at)}\nimport { ${v} } from '#${id}';${text.slice(at)}`;
  const key = /\bmodules:\s*\[/.exec(out);
  if (key === null) {
    const end = out.lastIndexOf('});');
    if (end < 0) return null;
    const before = out.slice(0, end).replace(/,?\s*$/, ',\n');
    return `${before}  modules: [[${v}, {}]],\n${out.slice(end)}`;
  }
  // The bracket closing `modules: [`.
  let depth = 0;
  let close = -1;
  for (let i = key.index + key[0].length - 1; i < out.length; i++) {
    const ch = out[i];
    if (ch === '[' || ch === '{' || ch === '(') depth++;
    else if (ch === ']' || ch === '}' || ch === ')') {
      depth--;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return null;
  const inner = out.slice(key.index + key[0].length, close);
  if (inner.trim() === '') return `${out.slice(0, close)}[${v}, {}]${out.slice(close)}`;
  const indent = /\n([ \t]*)\S[^\n]*\s*$/.exec(inner)?.[1] ?? '    ';
  const body = inner.replace(/,?\s*$/, '');
  const tail = /\s*$/.exec(inner)?.[0] ?? '';
  out = `${out.slice(0, key.index + key[0].length)}${body},\n${indent}[${v}, {}]${tail.includes('\n') ? tail : ''}${out.slice(close)}`;
  return out;
}

export async function moduleCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(args, { dir: { type: 'string' }, 'no-enable': { type: 'boolean' } }, MODULE_USAGE);
  const json = p.values['json'] === true;
  const sub = positional(p, 0, 'new', MODULE_USAGE);
  if (sub !== 'new') throw new UsageError(`Unknown module command '${sub}'.`, MODULE_USAGE);
  const id = positional(p, 1, 'id', MODULE_USAGE);
  if (!/^[a-z][a-z0-9_-]*$/.test(id))
    throw new UsageError(
      `'${id}' is not a module ID.`,
      'Use lowercase letters, digits, _ and -, starting with a letter.',
    );
  const dir = resolve(str(p.values['dir']) ?? '.');
  const configPath = join(dir, 'flagstone.config.ts');
  if (!existsSync(configPath))
    return reportFailure(io, json, {
      code: 'TW1009',
      message: `No flagstone.config.ts in ${dir}.`,
      fix: 'Run the command in a game folder, or pass --dir.',
    });
  const folder = join(dir, 'modules', id);
  if (existsSync(folder))
    return reportFailure(io, json, {
      code: 'TWC036',
      message: `modules/${id} already exists.`,
      fix: 'Pick another ID, or remove the folder first.',
    });
  const written: string[] = [];
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(moduleFiles(id))) {
    writeFileSync(join(folder, name), text);
    written.push(`modules/${id}/${name}`);
  }
  // package.json imports: the browser condition picks the client part.
  const pkgPath = join(dir, 'package.json');
  const pkg: Record<string, unknown> = existsSync(pkgPath)
    ? (JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<string, unknown>)
    : { private: true, type: 'module' };
  const imports =
    typeof pkg.imports === 'object' && pkg.imports !== null ? (pkg.imports as Record<string, unknown>) : {};
  pkg.imports = {
    ...imports,
    [`#${id}`]: { browser: `./modules/${id}/client.ts`, default: `./modules/${id}/server.ts` },
  };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  written.push('package.json');
  const notes: string[] = [];
  if (p.values['no-enable'] !== true) {
    const config = readFileSync(configPath, 'utf8');
    const next = enableInConfig(config, id);
    if (next === null)
      notes.push(
        `Could not edit flagstone.config.ts: add import { ${camel(id)} } from '#${id}'; and [${camel(id)}, {}] to modules.`,
      );
    else if (next !== config) {
      writeFileSync(configPath, next);
      written.push('flagstone.config.ts');
    }
  }
  const text = [
    `Created module '${id}':`,
    ...written.map((w) => `  ${w}`),
    ...notes,
    `Next: edit modules/${id}/shared.ts; \`flagstone docs module ${id}\` shows what the game sees.`,
  ].join('\n');
  return reportOk(io, json, { id, written, notes }, text);
}
