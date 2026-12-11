import { z } from 'zod';
import { CONTENT_ID_PATTERN } from './ids.ts';

/** What a reference points at: a content type (`items`, `sprites`, ...) or `scripts`. */
const references = z.registry<{ readonly ref: string }>();

/**
 * A string field holding the ID of a content object of `type` (`items`,
 * `npcs`, `sprites`, `maps`, ...). `validate` checks every reference
 * resolves (03-content-and-maps.md). Put modifiers (`.optional()`) on the
 * result; do not `.describe()` it, which drops the mark: pass the
 * description here instead.
 */
export function ref(type: string, description?: string): z.ZodString {
  const base = z.string().regex(CONTENT_ID_PATTERN, `Expected the ID of one of the ${type}, e.g. game:name.`);
  const schema = description === undefined ? base : base.describe(description);
  references.add(schema, { ref: type });
  return schema;
}

/** A string field holding a script ID (`defineScript` in the game's `scripts/`). */
export function scriptRef(description?: string): z.ZodString {
  return ref('scripts', description);
}

/**
 * A string field holding the path of an asset file (a sound), relative to
 * the content file: `"hit.wav"` next to `content/sounds/hit.json`.
 * `validate` checks the file exists; the server serves it and gives
 * browsers its URL in place of the path.
 */
export function fileRef(description?: string): z.ZodString {
  const base = z.string().min(1);
  const schema = description === undefined ? base : base.describe(description);
  references.add(schema, { ref: FILE_REF });
  return schema;
}

/** The `type` of a `FoundRef` from `fileRef()`. */
export const FILE_REF = 'file';

/** One reference found in a value: what it points at, the ID and the JSON pointer to it. */
export interface FoundRef {
  readonly type: string;
  readonly id: string;
  readonly path: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const defOf = (schema: z.ZodType): Record<string, unknown> => schema._zod.def as unknown as Record<string, unknown>;
const asSchema = (v: unknown): z.ZodType | undefined => (v instanceof z.ZodType ? v : undefined);

/**
 * Finds the references in `value` (already parsed by `schema`) by walking
 * the schema: objects, arrays, records, tuples, unions, optional /
 * nullable / default wrappers and pipes.
 */
export function findRefs(schema: z.ZodType, value: unknown, base = ''): FoundRef[] {
  const out: FoundRef[] = [];
  const walk = (s: z.ZodType | undefined, v: unknown, path: string, depth: number): void => {
    if (s === undefined || v === undefined || v === null || depth > 64) return;
    const mark = references.get(s);
    if (mark !== undefined && typeof v === 'string') {
      out.push({ type: mark.ref, id: v, path: path || '/' });
      return;
    }
    const def = defOf(s);
    switch (def.type) {
      case 'object': {
        if (!isRecord(v) || !isRecord(def.shape)) return;
        for (const [key, child] of Object.entries(def.shape))
          walk(asSchema(child), v[key], `${path}/${key}`, depth + 1);
        return;
      }
      case 'array':
        if (Array.isArray(v))
          for (const [i, item] of v.entries()) walk(asSchema(def.element), item, `${path}/${i}`, depth + 1);
        return;
      case 'record':
        if (isRecord(v))
          for (const [key, item] of Object.entries(v)) walk(asSchema(def.valueType), item, `${path}/${key}`, depth + 1);
        return;
      case 'tuple':
        if (Array.isArray(v) && Array.isArray(def.items))
          for (const [i, item] of v.entries())
            walk(asSchema((def.items as unknown[])[i]) ?? asSchema(def.rest), item, `${path}/${i}`, depth + 1);
        return;
      case 'union': {
        const options = Array.isArray(def.options) ? def.options.map(asSchema) : [];
        walk(
          options.find((o) => o?.safeParse(v).success),
          v,
          path,
          depth + 1,
        );
        return;
      }
      case 'optional':
      case 'nullable':
      case 'default':
      case 'prefault':
      case 'readonly':
      case 'nonoptional':
      case 'catch':
        walk(asSchema(def.innerType), v, path, depth + 1);
        return;
      case 'pipe': {
        const outSchema = asSchema(def.out);
        const outType = outSchema === undefined ? undefined : defOf(outSchema).type;
        walk(outType === 'transform' ? asSchema(def.in) : outSchema, v, path, depth + 1);
        return;
      }
      case 'lazy':
        if (typeof def.getter === 'function') walk(asSchema(def.getter()), v, path, depth + 1);
        return;
      default:
        return;
    }
  };
  walk(schema, value, base, 0);
  return out;
}

/** The content type a `ref()` schema points at, or undefined. */
export function refType(schema: z.ZodType): string | undefined {
  return references.get(schema)?.ref;
}
