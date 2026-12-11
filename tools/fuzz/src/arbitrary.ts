import fc from 'fast-check';

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Numbers an attacker would try: edges, IDs that probably exist, huge and fractional values. */
const hostileInt = fc.oneof(
  fc.integer({ min: -3, max: 40 }),
  fc.constantFrom(
    -1,
    0,
    1,
    2 ** 31 - 1,
    2 ** 31,
    -(2 ** 31),
    2 ** 32,
    Number.MAX_SAFE_INTEGER,
    -Number.MAX_SAFE_INTEGER,
  ),
  fc.integer(),
);
const hostileNumber = fc.oneof(hostileInt, fc.double({ noNaN: true, noDefaultInfinity: true }), fc.constant(1e308));
const hostileString = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.constantFrom(
    '',
    '__proto__',
    'constructor',
    '../../etc/passwd',
    'starter:town',
    'test:map',
    'core:position',
    '%E0%A4%A',
    '\u0000',
    'x'.repeat(5000),
  ),
  fc.string({ unit: 'binary', maxLength: 40 }),
);

/**
 * Values shaped like a JSON Schema (as `z.toJSONSchema` writes them) but
 * hostile: numbers ignore their bounds a fifth of the time, strings mix in
 * paths and prototype keys, and sometimes any JSON value stands in. The
 * server must reject what is wrong without throwing.
 */
export function fromJsonSchema(schema: unknown, depth = 0): fc.Arbitrary<unknown> {
  const any = fc.jsonValue({ maxDepth: 3 });
  if (!isObject(schema) || depth > 6) return any;
  const shaped = shapedFrom(schema, depth);
  return fc.oneof({ arbitrary: shaped, weight: 9 }, { arbitrary: any, weight: 1 });
}

function shapedFrom(schema: Json, depth: number): fc.Arbitrary<unknown> {
  if ('const' in schema) return fc.constant(schema.const);
  if (Array.isArray(schema.enum)) return fc.oneof(fc.constantFrom(...(schema.enum as unknown[])), hostileString);
  const alternatives = (schema.anyOf ?? schema.oneOf) as unknown[] | undefined;
  if (Array.isArray(alternatives) && alternatives.length > 0)
    return fc.oneof(...alternatives.map((a) => fromJsonSchema(a, depth + 1)));
  const type = schema.type;
  if (Array.isArray(type)) return fc.oneof(...type.map((t) => shapedFrom({ ...schema, type: t }, depth)));
  switch (type) {
    case 'object': {
      const props = isObject(schema.properties) ? schema.properties : {};
      const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
      const record: Record<string, fc.Arbitrary<unknown>> = {};
      for (const [k, v] of Object.entries(props)) record[k] = fromJsonSchema(v, depth + 1);
      const keys = Object.keys(record);
      const base =
        keys.length === 0
          ? fc.dictionary(hostileString, fromJsonSchema(schema.additionalProperties, depth + 1), { maxKeys: 4 })
          : fc.record(record, { requiredKeys: keys.filter((k) => required.has(k)) });
      // Now and then an extra key, which strict schemas must refuse.
      return fc.oneof(
        { arbitrary: base, weight: 8 },
        {
          arbitrary: fc.tuple(base, hostileString, fc.jsonValue()).map(([o, k, v]) => ({ ...(o as Json), [k]: v })),
          weight: 1,
        },
      );
    }
    case 'array': {
      const max = typeof schema.maxItems === 'number' ? Math.min(schema.maxItems, 6) : 6;
      return fc.array(fromJsonSchema(schema.items, depth + 1), { maxLength: max });
    }
    case 'string': {
      const min = typeof schema.minLength === 'number' ? schema.minLength : 0;
      const max = typeof schema.maxLength === 'number' ? Math.min(schema.maxLength, 64) : 64;
      return fc.oneof(fc.string({ minLength: Math.min(min, max), maxLength: max }), hostileString);
    }
    case 'integer': {
      const min = typeof schema.minimum === 'number' ? Math.max(schema.minimum, -1e6) : -1e6;
      const max = typeof schema.maximum === 'number' ? Math.min(schema.maximum, 1e6) : 1e6;
      return fc.oneof(
        { arbitrary: fc.integer({ min, max: Math.max(min, max) }), weight: 4 },
        { arbitrary: hostileInt, weight: 1 },
      );
    }
    case 'number':
      return hostileNumber;
    case 'boolean':
      return fc.boolean();
    case 'null':
      return fc.constant(null);
    default:
      return fc.jsonValue({ maxDepth: 2 });
  }
}

/** Mutates bytes of a valid frame: flips, truncation, insertion. */
export function mutatedBytes(valid: fc.Arbitrary<Uint8Array>): fc.Arbitrary<Uint8Array<ArrayBuffer>> {
  return fc
    .tuple(
      valid,
      fc.array(fc.tuple(fc.nat(), fc.integer({ min: 0, max: 255 }), fc.integer({ min: 0, max: 2 })), { maxLength: 6 }),
    )
    .map(([bytes, edits]) => {
      const out = [...bytes];
      for (const [at, value, kind] of edits) {
        const i = out.length === 0 ? 0 : at % out.length;
        if (kind === 0) out[i] = value;
        else if (kind === 1) out.splice(i, 0, value);
        else out.length = i;
      }
      return new Uint8Array(out);
    });
}

/** How long each fuzz target runs: `FUZZ_MS` split over the targets (default 3 s each, for `pnpm check`). */
export function budgetMs(targets: number): number {
  const total = Number(process.env.FUZZ_MS ?? '0');
  return total > 0 ? Math.floor(total / targets) : 3000;
}

/** Run settings for fast-check: as many runs as fit in the budget, seeded by `FUZZ_SEED` to replay. */
export function runFor(ms: number): fc.Parameters<unknown> {
  const seed = process.env.FUZZ_SEED;
  return {
    numRuns: Number.MAX_SAFE_INTEGER,
    interruptAfterTimeLimit: ms,
    markInterruptAsFailure: false,
    ...(seed === undefined ? {} : { seed: Number(seed) }),
  };
}
