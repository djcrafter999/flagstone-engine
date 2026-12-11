import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClientMessageSchema, PROTOCOL_VERSION, type ServerMessage } from '@flagstone-engine/protocol';
import { EditOpSchema, toJsonSchema } from '@flagstone-engine/schema';
import type { ConnectionHandle, GameServer } from '@flagstone-engine/server';
import { Position } from '@flagstone-engine/sim';
import { startGame, type TestWorld } from '@flagstone-engine/testkit';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { budgetMs, fromJsonSchema, runFor } from '../src/arbitrary.ts';

/**
 * Fuzzing the server (decision 0052): a player and an admin's editor
 * session on the starter (every module enabled) send schema-shaped but
 * hostile messages, intents for every registered intent with hostile data,
 * and garbage, a tick at a time. A crash is an exception out of message
 * handling or a tick, an entity off its map, or a server that stops
 * letting players in.
 */
const starter = join(dirname(fileURLToPath(import.meta.url)), '../../../examples/starter');
const ms = budgetMs(10) * 6;

/** A connection that sends raw JSON text, as a hostile client would. */
class Raw {
  received: ServerMessage[] = [];
  closed = false;
  private readonly handle: ConnectionHandle;
  constructor(server: GameServer) {
    this.handle = server.openConnection({
      send: (frame) => {
        if (typeof frame !== 'string') return;
        this.received.push(JSON.parse(frame) as ServerMessage);
        if (this.received.length > 200) this.received.splice(0, 100);
      },
      close: () => {
        this.closed = true;
      },
      codec: 'json',
    });
  }
  send(value: unknown): void {
    if (!this.closed) this.handle.receive(typeof value === 'string' ? value : JSON.stringify(value));
  }
  close(): void {
    this.handle.closed();
    this.closed = true;
  }
}

let world: TestWorld;
let player: Raw | undefined;
let editor: Raw | undefined;

async function openPlayer(): Promise<Raw> {
  const raw = new Raw(world.server);
  raw.send({ t: 'hello', protocol: PROTOCOL_VERSION, gameId: world.server.config.id, token: world.tokenFor('fuzzer') });
  raw.send({ t: 'createCharacter', name: 'fuzzer' });
  await world.advance({ ticks: 1 });
  const characters = [...raw.received].reverse().find((m) => m.t === 'characters' || m.t === 'welcome');
  const list = characters !== undefined && 'characters' in characters ? characters.characters : [];
  const id = list.find((c) => c.name === 'fuzzer')?.id;
  if (id !== undefined) raw.send({ t: 'selectCharacter', id });
  await world.advance({ ticks: 1 });
  return raw;
}

function openEditor(): Raw {
  const raw = new Raw(world.server);
  raw.send({
    t: 'hello',
    protocol: PROTOCOL_VERSION,
    gameId: world.server.config.id,
    token: world.tokenFor('fuzzadmin', 'admin'),
    mode: 'editor',
    tab: 'fuzz',
  });
  return raw;
}

/** Every entity with a position stands inside its map, on one of its floors. */
function checkWorld(): void {
  for (const instance of world.server.world.instances.list()) {
    const { width, height, floors } = instance.map.meta;
    for (const id of instance.entities.ids()) {
      const p = instance.entities.get(id, Position);
      if (p === undefined) continue;
      const where = `${instance.key} entity ${id} at ${p.x},${p.y},${p.floor}`;
      expect(p.x >= 0 && p.y >= 0 && p.x < width && p.y < height, where).toBe(true);
      expect(floors.includes(p.floor), where).toBe(true);
    }
  }
}

describe('fuzz: server', () => {
  beforeAll(async () => {
    world = await startGame(starter, { seed: 5 });
  });
  afterAll(() => world.close());

  it(
    'survives hostile messages and intents from a player and an editor',
    async () => {
      const intents = world.server.world.intents.names().map((name) => {
        const def = world.server.world.intents.def(name);
        let data: fc.Arbitrary<unknown> = fc.jsonValue({ maxDepth: 3 });
        try {
          if (def !== undefined) data = fromJsonSchema(toJsonSchema(def.schema));
        } catch {
          // A schema JSON Schema cannot express (a transform): any JSON value it is.
        }
        return fc.tuple(fc.constant(name), data);
      });
      const intent = fc
        .tuple(fc.oneof(...intents), fc.nat({ max: 1e6 }))
        .map(([[name, data], seq]) => ({ t: 'intent', seq, name, data }));
      const message = fc.oneof(
        { arbitrary: intent, weight: 6 },
        { arbitrary: fromJsonSchema(toJsonSchema(ClientMessageSchema)), weight: 2 },
        { arbitrary: fc.string({ maxLength: 80 }), weight: 1 },
      );
      const op = fromJsonSchema(toJsonSchema(EditOpSchema));
      const edit = fc.oneof(
        fc
          .tuple(
            fc.nat(),
            fc.array(op, { minLength: 1, maxLength: 3 }),
            fc.option(fc.constantFrom('shared', 'nope', '#1')),
          )
          .map(([id, ops, instance]) => ({
            t: 'edit',
            id,
            ops,
            ...(instance === null ? {} : { target: { instance } }),
          })),
        fc.nat().map((id) => ({ t: 'editStep', id, redo: id % 2 === 0 })),
        fromJsonSchema(toJsonSchema(ClientMessageSchema)).filter(
          (m) => typeof m !== 'object' || m === null || !('t' in m) || m.t !== 'command',
        ),
      );
      let runs = 0;
      await fc.assert(
        fc.asyncProperty(
          fc.array(message, { minLength: 1, maxLength: 5 }),
          fc.array(edit, { maxLength: 2 }),
          async (messages, edits) => {
            runs++;
            if (player === undefined || player.closed) player = await openPlayer();
            if (editor === undefined || editor.closed) editor = openEditor();
            try {
              for (const m of messages) player.send(m);
              for (const e of edits) editor.send(e);
              await world.advance({ ticks: 1 });
              checkWorld();
            } catch (error) {
              // The world carries state from earlier runs, so shrinking can blame the wrong input: log this one.
              process.stderr.write(
                `fuzz crash after ${runs} runs on ${JSON.stringify({ messages, edits }).slice(0, 4000)}\n`,
              );
              throw error;
            }
          },
        ),
        runFor(ms),
      );
      process.stderr.write(`server fuzz: ${runs} runs in ${ms} ms\n`);
      expect(runs).toBeGreaterThan(10);
      // The server still lets a fresh player in and walk.
      const bot = await world.bot('afterfuzz');
      expect(bot.self().id).toBeGreaterThan(0);
    },
    30 * 60_000,
  );
});
