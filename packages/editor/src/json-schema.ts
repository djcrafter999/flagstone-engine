import type { JsonSchema } from './model.ts';

/** The keyword the dev server puts on reference fields (schema's `REF_KEYWORD`). */
export const REF = 'x-flagstone-ref';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Follows local `$ref`s (`#`, `#/$defs/x`, `#/definitions/x`). */
export function resolveSchema(schema: JsonSchema, root: JsonSchema): JsonSchema {
  let s = schema;
  for (let i = 0; i < 32 && typeof s['$ref'] === 'string'; i++) {
    const ref = s['$ref'];
    if (!ref.startsWith('#')) return s;
    let target: unknown = root;
    for (const part of ref.slice(1).split('/').filter(Boolean))
      target = isRecord(target) ? target[decodeURIComponent(part)] : undefined;
    if (!isRecord(target)) return s;
    const { $ref: _ref, ...rest } = s;
    s = { ...target, ...rest };
  }
  return s;
}

export type SchemaKind =
  | 'object'
  | 'record'
  | 'array'
  | 'tuple'
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'null'
  | 'enum'
  | 'const'
  | 'union'
  | 'any';

/** Variants of a union (`anyOf` / `oneOf`), without the `null` one of a nullable field. */
export function variantsOf(schema: JsonSchema): JsonSchema[] {
  const list = schema['anyOf'] ?? schema['oneOf'];
  return Array.isArray(list) ? list.filter(isRecord) : [];
}

/** What kind of value a schema describes, to choose its form field. `any` when it doesn't say. */
export function kindOf(schema: JsonSchema): SchemaKind {
  if ('const' in schema) return 'const';
  if (Array.isArray(schema['enum'])) return 'enum';
  if (variantsOf(schema).length > 0) return 'union';
  const type = schema['type'];
  if (type === 'object') {
    // A record whose known keys have their own schemas (module map properties) stays a record.
    if (isRecord(schema['additionalProperties'])) return 'record';
    return isRecord(schema['properties']) || schema['additionalProperties'] === false ? 'object' : 'record';
  }
  if (type === 'array') return Array.isArray(schema['prefixItems']) ? 'tuple' : 'array';
  if (type === 'string' || type === 'number' || type === 'integer' || type === 'boolean' || type === 'null')
    return type;
  return 'any';
}

/** Does a value fit a schema well enough to pick it as a union's variant (types and constants only)? */
export function fits(schema: JsonSchema, value: unknown, root: JsonSchema): boolean {
  const s = resolveSchema(schema, root);
  switch (kindOf(s)) {
    case 'const':
      return JSON.stringify(s['const']) === JSON.stringify(value);
    case 'enum':
      return (s['enum'] as unknown[]).some((v) => JSON.stringify(v) === JSON.stringify(value));
    case 'union':
      return variantsOf(s).some((v) => fits(v, value, root));
    case 'object': {
      if (!isRecord(value)) return false;
      const props = isRecord(s['properties']) ? s['properties'] : {};
      for (const [key, child] of Object.entries(props)) {
        if (!isRecord(child)) continue;
        const c = resolveSchema(child, root);
        if ('const' in c && JSON.stringify(c['const']) !== JSON.stringify(value[key])) return false;
      }
      const required = Array.isArray(s['required']) ? s['required'] : [];
      if (required.some((k) => typeof k === 'string' && !(k in value))) return false;
      if (s['additionalProperties'] === false && Object.keys(value).some((k) => !(k in props))) return false;
      return true;
    }
    case 'record':
      return isRecord(value);
    case 'array':
    case 'tuple':
      return Array.isArray(value);
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number';
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'any':
      return true;
  }
}

/** The variant of a union that `value` is, or -1. */
export function variantIndex(schema: JsonSchema, value: unknown, root: JsonSchema): number {
  return variantsOf(schema).findIndex((v) => fits(v, value, root));
}

/** A short name for a union variant, for its picker (`kind: "damage"`, `number`, ...). */
export function variantLabel(variant: JsonSchema, root: JsonSchema, index: number): string {
  const s = resolveSchema(variant, root);
  if (typeof s['title'] === 'string') return s['title'];
  if ('const' in s) return JSON.stringify(s['const']);
  const props = isRecord(s['properties']) ? s['properties'] : {};
  for (const [key, child] of Object.entries(props))
    if (isRecord(child)) {
      const c = resolveSchema(child, root);
      if ('const' in c) return `${key}: ${String(c['const'])}`;
    }
  const kind = kindOf(s);
  if (kind === 'object') {
    const keys = Object.keys(props);
    return keys.length === 0 ? 'object' : `{ ${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', ...' : ''} }`;
  }
  return kind === 'any' ? `option ${index + 1}` : kind;
}

/**
 * A minimal value for a schema: its default, else required fields filled
 * in (references with the first existing ID), else empty values. Used for
 * new content objects, new entities and added fields.
 */
export function defaultValue(schema: JsonSchema, root: JsonSchema, refs: (type: string) => string[], depth = 0): Json {
  const s = resolveSchema(schema, root);
  if ('default' in s) return structuredClone(s['default'] as Json);
  if (depth > 16) return null;
  switch (kindOf(s)) {
    case 'const':
      return structuredClone(s['const'] as Json);
    case 'enum':
      return structuredClone((s['enum'] as Json[])[0] ?? null);
    case 'union': {
      const variants = variantsOf(s);
      const pick = variants.find((v) => kindOf(resolveSchema(v, root)) !== 'null') ?? variants[0];
      return pick === undefined ? null : defaultValue(pick, root, refs, depth + 1);
    }
    case 'object': {
      const props = isRecord(s['properties']) ? s['properties'] : {};
      const required = Array.isArray(s['required']) ? s['required'] : [];
      const out: Record<string, Json> = {};
      for (const key of required)
        if (typeof key === 'string' && isRecord(props[key])) out[key] = defaultValue(props[key], root, refs, depth + 1);
      return out;
    }
    case 'record':
      return {};
    case 'array': {
      const min = typeof s['minItems'] === 'number' ? s['minItems'] : 0;
      const items = isRecord(s['items']) ? s['items'] : {};
      return Array.from({ length: min }, () => defaultValue(items, root, refs, depth + 1));
    }
    case 'tuple':
      return (s['prefixItems'] as unknown[]).filter(isRecord).map((p) => defaultValue(p, root, refs, depth + 1));
    case 'string': {
      const ref = s[REF];
      if (typeof ref === 'string') return refs(ref)[0] ?? '';
      const min = typeof s['minLength'] === 'number' ? s['minLength'] : 0;
      return min > 0 ? 'x'.repeat(min) : '';
    }
    case 'number':
    case 'integer': {
      if (typeof s['minimum'] === 'number') return s['minimum'];
      if (typeof s['exclusiveMinimum'] === 'number') return s['exclusiveMinimum'] + 1;
      return 0;
    }
    case 'boolean':
      return false;
    case 'null':
      return null;
    case 'any':
      return null;
  }
}

/** Fields of an object schema in schema order, with whether each is required. */
export function fieldsOf(schema: JsonSchema): { key: string; schema: JsonSchema; required: boolean }[] {
  const props = isRecord(schema['properties']) ? schema['properties'] : {};
  const required = new Set(Array.isArray(schema['required']) ? schema['required'] : []);
  return Object.entries(props)
    .filter((entry): entry is [string, JsonSchema] => isRecord(entry[1]))
    .filter(([key]) => key !== '$schema')
    .map(([key, s]) => ({ key, schema: s, required: required.has(key) }));
}
