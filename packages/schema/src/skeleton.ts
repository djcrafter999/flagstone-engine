import { z } from 'zod';
import { refType } from './refs.ts';

/** Picks a value for a reference field: an existing ID of that content type, if any. */
export type PickRef = (type: string) => string | undefined;

const defOf = (schema: z.ZodType): Record<string, unknown> => schema._zod.def as unknown as Record<string, unknown>;
const asSchema = (v: unknown): z.ZodType | undefined => (v instanceof z.ZodType ? v : undefined);

/** Whether an object field may be left out: optional, or filled by a default. */
function omittable(schema: z.ZodType): boolean {
  const type = defOf(schema).type;
  return type === 'optional' || type === 'default' || type === 'prefault';
}

const titled = (name: string): string =>
  name
    .split(/[_-]/)
    .filter((w) => w !== '')
    .map((w) => `${w[0]?.toUpperCase() ?? ''}${w.slice(1)}`)
    .join(' ');

/**
 * The smallest value `schema` accepts: required fields only, each the
 * simplest value that passes (references name an existing ID when
 * `pickRef` finds one). `name` fills fields called `name`. Used by
 * `flagstone content new`; the author edits the result.
 */
export function skeleton(schema: z.ZodType, name: string, pickRef: PickRef, key = '', depth = 0): unknown {
  if (depth > 16) return undefined;
  const ref = refType(schema);
  if (ref !== undefined) return pickRef(ref) ?? `todo:${ref}`;
  const def = defOf(schema);
  const first = <T>(candidates: readonly T[]): T | undefined =>
    candidates.find((c) => schema.safeParse(c).success) ?? candidates[0];
  switch (def.type) {
    case 'object': {
      const shape = (def.shape ?? {}) as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, child] of Object.entries(shape)) {
        const s = asSchema(child);
        if (s === undefined || omittable(s)) continue;
        out[k] = skeleton(s, name, pickRef, k, depth + 1);
      }
      return out;
    }
    case 'string':
      return first([key === 'name' ? titled(name) : key === 'image' ? `${name}.png` : 'todo', name, 'todo:todo', 'a']);
    case 'number':
    case 'int':
      return first([1, 0, 10, 100, 1000, 0.5]);
    case 'boolean':
      return false;
    case 'literal':
      return Array.isArray(def.values) ? def.values[0] : undefined;
    case 'enum':
      return Object.values((def.entries ?? {}) as Record<string, unknown>)[0];
    case 'array': {
      if (schema.safeParse([]).success) return [];
      const element = asSchema(def.element);
      return element === undefined ? [] : [skeleton(element, name, pickRef, key, depth + 1)];
    }
    case 'record':
      return {};
    case 'union': {
      const options = Array.isArray(def.options) ? def.options.map(asSchema) : [];
      const o = options[0];
      return o === undefined ? undefined : skeleton(o, name, pickRef, key, depth + 1);
    }
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'nonoptional':
    case 'catch': {
      const inner = asSchema(def.innerType);
      return inner === undefined ? undefined : skeleton(inner, name, pickRef, key, depth + 1);
    }
    case 'pipe': {
      const inner = asSchema(def.in);
      return inner === undefined ? undefined : skeleton(inner, name, pickRef, key, depth + 1);
    }
    case 'lazy':
      return typeof def.getter === 'function'
        ? skeleton(def.getter() as z.ZodType, name, pickRef, key, depth + 1)
        : undefined;
    default:
      return undefined;
  }
}
