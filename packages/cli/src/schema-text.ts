/** Turns JSON Schemas (from zod) into short field lists for `flagstone docs`. */

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One documented field. */
export interface FieldDoc {
  readonly path: string;
  readonly type: string;
  readonly required: boolean;
  readonly default?: unknown;
  readonly description?: string;
}

const BIG = 9007199254740991;

function range(s: Json): string {
  const lo = typeof s.minimum === 'number' && s.minimum > -BIG ? s.minimum : undefined;
  const hi = typeof s.maximum === 'number' && s.maximum < BIG ? s.maximum : undefined;
  const above = typeof s.exclusiveMinimum === 'number' ? s.exclusiveMinimum : undefined;
  if (lo !== undefined && hi !== undefined) return ` ${lo}..${hi}`;
  if (above !== undefined && hi !== undefined) return ` > ${above}, <= ${hi}`;
  if (lo !== undefined) return ` >= ${lo}`;
  if (above !== undefined) return ` > ${above}`;
  if (hi !== undefined) return ` <= ${hi}`;

  return '';
}

/** A short type name: `integer 1..256`, `string[]`, `"a" | "b"`, `record of number`. */
export function typeName(s: unknown, depth = 0): string {
  if (!isRecord(s)) return 'any';
  if (depth > 4) return '...';
  if (Array.isArray(s.enum)) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  if ('const' in s) return JSON.stringify(s.const);
  const alts = Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : undefined;
  if (alts !== undefined) return [...new Set(alts.map((a) => typeName(a, depth + 1)))].join(' | ');
  if (Array.isArray(s.allOf) && s.allOf.length > 0) return typeName(s.allOf[0], depth + 1);
  const type = s.type;
  if (type === 'array') {
    const items = typeName(s.items, depth + 1);
    return items.includes(' ') ? `(${items})[]` : `${items}[]`;
  }
  if (type === 'object') {
    if (isRecord(s.properties)) return 'object';
    if (isRecord(s.additionalProperties)) return `record of ${typeName(s.additionalProperties, depth + 1)}`;
    return 'object';
  }
  if (type === 'integer' || type === 'number') return `${type}${range(s)}`;
  if (typeof type === 'string') return type;
  if (Array.isArray(type)) return type.join(' | ');
  return 'any';
}

/** The object schema inside optional/nullable wrappers, if any. */
function objectOf(s: unknown): Json | undefined {
  if (!isRecord(s)) return undefined;
  if (isRecord(s.properties)) return s;
  const alts = Array.isArray(s.anyOf) ? s.anyOf : undefined;
  return alts?.map(objectOf).find((o) => o !== undefined);
}

/** Every object alternative of a schema (one for a plain object). */
function objectsOf(s: unknown): Json[] {
  if (!isRecord(s)) return [];
  if (isRecord(s.properties)) return [s];
  const alts = Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : [];
  return alts.flatMap(objectsOf);
}

/** How a union variant is named in field paths: `{type="circle"}` by its constant, else `{damage}` by its first key. */
function variantLabel(v: Json): string {
  const props = isRecord(v.properties) ? v.properties : {};
  for (const [k, p] of Object.entries(props))
    if (isRecord(p) && 'const' in p) return `{${k}=${JSON.stringify(p.const)}}`;
  const first = Array.isArray(v.required) ? v.required[0] : Object.keys(props)[0];
  return `{${String(first)}}`;
}

/** Every field of an object schema, nested objects and records of objects flattened with dotted paths. */
export function fields(schema: unknown, prefix = '', depth = 0): FieldDoc[] {
  const obj = objectOf(schema);
  if (obj === undefined || depth > 3) return [];
  const props = obj.properties as Json;
  const required = new Set(Array.isArray(obj.required) ? obj.required.map(String) : []);
  const out: FieldDoc[] = [];
  for (const [name, raw] of Object.entries(props)) {
    if (name === '$schema') continue;
    const s = isRecord(raw) ? raw : {};
    const path = `${prefix}${name}`;
    out.push({
      path,
      type: typeName(s),
      required: required.has(name) && !('default' in s),
      ...('default' in s ? { default: s.default } : {}),
      ...(typeof s.description === 'string' ? { description: s.description } : {}),
    });
    const nested = (inner: unknown, at: string): void => {
      const variants = objectsOf(inner);
      if (variants.length > 1)
        // A union of objects: each variant's fields under its own label, so none looks required by all.
        for (const v of variants) out.push(...fields(v, `${at}${variantLabel(v)}.`, depth + 1));
      else if (variants.length === 1) out.push(...fields(inner, `${at}.`, depth + 1));
    };
    if (objectOf(s) !== undefined) nested(s, path);
    else if (isRecord(s.additionalProperties) && objectOf(s.additionalProperties) !== undefined)
      nested(s.additionalProperties, `${path}.<key>`);
    else if (s.type === 'array' && objectOf(s.items) !== undefined) nested(s.items, `${path}[]`);
  }
  return out;
}

function short(value: unknown): string {
  const text = JSON.stringify(value) ?? 'undefined';
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/** Field lines: `  name: type, default x. Description.` */
export function fieldText(list: readonly FieldDoc[], indent = '  '): string {
  if (list.length === 0) return `${indent}(no fields)`;
  return list
    .map((f) => {
      const req = f.required ? ', required' : 'default' in f ? `, default ${short(f.default)}` : ', optional';
      return `${indent}${f.path}: ${f.type}${req}${f.description === undefined ? '' : `\n${indent}    ${f.description}`}`;
    })
    .join('\n');
}
