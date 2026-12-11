import {
  binaryClientCodec,
  binaryServerCodecs,
  ClientMessageSchema,
  decodeBinary,
  encodeBinary,
  jsonServerCodec,
  newKeyTables,
} from '@flagstone-engine/protocol';
import { toJsonSchema } from '@flagstone-engine/schema';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { budgetMs, fromJsonSchema, mutatedBytes, runFor } from '../src/arbitrary.ts';

/** Fuzzing the decoders (decision 0052): they answer every input, never throw. */
const ms = budgetMs(10);
const timeout = ms + 60_000;
const messages = fromJsonSchema(toJsonSchema(ClientMessageSchema));

const answers = (result: { ok: boolean }): boolean => typeof result.ok === 'boolean';

describe('fuzz: codecs', () => {
  it(
    'the binary server codec answers any bytes',
    () => {
      fc.assert(
        fc.property(fc.uint8Array({ maxLength: 512 }), (bytes) => {
          const codec = binaryServerCodecs().player;
          expect(answers(codec.decode(new Uint8Array(bytes)))).toBe(true);
        }),
        runFor(ms),
      );
    },
    timeout,
  );

  it(
    'the binary server codec answers mutated valid frames, on one connection',
    () => {
      const codec = binaryServerCodecs().player;
      const client = binaryClientCodec();
      fc.assert(
        fc.property(mutatedBytes(messages.map((m) => client.encode(m as never) as Uint8Array)), (bytes) => {
          expect(answers(codec.decode(bytes))).toBe(true);
        }),
        runFor(ms),
      );
    },
    timeout,
  );

  it(
    'decodeBinary round-trips any JSON value and throws only its own error',
    () => {
      fc.assert(
        fc.property(fc.jsonValue(), (value) => {
          const tables = [newKeyTables(), newKeyTables()] as const;
          expect(decodeBinary(encodeBinary(value, tables[0]), tables[1])).toEqual(JSON.parse(JSON.stringify(value)));
        }),
        runFor(ms),
      );
    },
    timeout,
  );

  it(
    'the JSON server codec answers any text and mutated messages',
    () => {
      fc.assert(
        fc.property(
          fc.oneof(
            fc.string({ maxLength: 300 }),
            fc.string({ unit: 'binary', maxLength: 300 }),
            messages.map((m) => JSON.stringify(m)),
            fc.tuple(messages, fc.nat(), fc.string({ maxLength: 3 })).map(([m, at, junk]) => {
              const text = JSON.stringify(m);
              const i = at % (text.length + 1);
              return text.slice(0, i) + junk + text.slice(i + junk.length);
            }),
          ),
          (text) => {
            expect(answers(jsonServerCodec.decode(text))).toBe(true);
          },
        ),
        runFor(ms),
      );
    },
    timeout,
  );

  it('deeply nested input is refused, not a stack overflow', () => {
    expect(jsonServerCodec.decode('['.repeat(100_000)).ok).toBe(false);
    const deep = new Uint8Array(100_000).fill(0x91);
    expect(binaryServerCodecs().player.decode(deep).ok).toBe(false);
  });
});
