import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { formatProblem, gameJsonSchemas, type JsonSchemaFile } from '@flagstone-engine/schema';
import type { z } from 'zod';
import { parse, str, UsageError } from './args.ts';
import { readGameInfo } from './game-info.ts';
import { type Io, reportFailure, reportOk } from './output.ts';

export const SCHEMA_USAGE = `Usage: flagstone schema [name] [--dir <game>] [--out <dir>] [--json]

JSON Schemas for the game's file formats: the core formats, plus the content
types, entity types and configs of the modules the game enables.

  flagstone schema                 list the schemas and the files each describes
  flagstone schema <name>          print one (e.g. sprite, entities, content/items)
  flagstone schema --out <dir>     write them all as <dir>/<name>.schema.json

Content files may name their schema for editor checking, e.g.
"$schema": "../../schemas/content/items.schema.json".

--dir   the game folder (default .); without a config, only core formats
`;

const baseName = (f: JsonSchemaFile): string => f.name.replace(/\.schema\.json$/, '');

/** Every schema for the game in `dir`, or a failure already reported. */
export async function schemasFor(
  dir: string,
): Promise<{ files: JsonSchemaFile[]; game: string | null } | { problems: string }> {
  const info = await readGameInfo(dir);
  if (info !== null && 'problems' in info) return { problems: info.problems.map(formatProblem).join('\n') };
  const contentTypes: Record<string, z.ZodType> = {};
  const entityTypes: Record<string, z.ZodType> = {};
  const moduleConfigs: Record<string, z.ZodType> = {};
  for (const def of info?.modules ?? []) {
    Object.assign(contentTypes, def.contentTypes ?? {});
    Object.assign(entityTypes, def.entityTypes ?? {});
    if (def.configSchema !== undefined) moduleConfigs[def.id] = def.configSchema;
  }
  return { files: gameJsonSchemas({ contentTypes, entityTypes, moduleConfigs }), game: info?.dir ?? null };
}

export async function schemaCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(args, { dir: { type: 'string' }, out: { type: 'string' } }, SCHEMA_USAGE);
  const json = p.values['json'] === true;
  if (p.positionals.length > 1) throw new UsageError(`Unexpected '${p.positionals[1] ?? ''}'.`, SCHEMA_USAGE);
  const result = await schemasFor(str(p.values['dir']) ?? '.');
  if ('problems' in result)
    return reportFailure(io, json, {
      code: 'TWC030',
      message: `The game config could not be read:\n${result.problems}`,
      fix: 'Fix the config (`flagstone validate` shows the problem), or pass another folder with --dir.',
    });
  const name = p.positionals[0];
  let files = result.files;
  if (name !== undefined) {
    const wanted = name.replace(/\.schema\.json$/, '');
    const found = files.filter((f) => baseName(f) === wanted || baseName(f) === `content/${wanted}`);
    if (found.length === 0)
      return reportFailure(io, json, {
        code: 'TWC031',
        message: `No schema '${name}'${result.game === null ? ' (no game config here, so only core formats)' : ''}.`,
        fix: `Use one of: ${files.map(baseName).join(', ')}.`,
      });
    files = found;
  }
  const out = str(p.values['out']);
  if (out !== undefined) {
    const root = resolve(out);
    for (const f of files) {
      const path = join(root, ...f.name.split('/'));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `${JSON.stringify(f.schema, null, 2)}\n`);
    }
    const written = files.map((f) => join(out, f.name));
    return reportOk(
      io,
      json,
      { written },
      `Wrote ${written.length} schema(s) to ${out}:\n${written.map((w) => `  ${w}`).join('\n')}`,
    );
  }
  if (name !== undefined) {
    const f = files[0];
    if (f === undefined) return 1;
    return reportOk(
      io,
      json,
      { name: baseName(f), describes: f.describes, schema: f.schema },
      JSON.stringify(f.schema, null, 2),
    );
  }
  const width = Math.max(...files.map((f) => baseName(f).length));
  return reportOk(
    io,
    json,
    { schemas: files.map((f) => ({ name: baseName(f), describes: f.describes })) },
    files.map((f) => `${baseName(f).padEnd(width)}  ${f.describes}`).join('\n'),
  );
}
