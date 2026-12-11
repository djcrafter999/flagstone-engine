import type { Bot } from '@flagstone-engine/bots';
import { CHUNK_SIZE, type ServerMessage } from '@flagstone-engine/protocol';
import { Position } from '@flagstone-engine/sim';
import { describe, expect } from 'vitest';
import { asciiGame, scenario } from '../src/index.ts';

const SIZE = 512;
const RADIUS = 16;
const OPEN = Array.from({ length: SIZE }, () => '.'.repeat(SIZE));

/**
 * Replays a bot's messages and checks that, after every message, each
 * entity it knows of stands within RADIUS tiles of it (decision 0016).
 */
class ViewChecker {
  private readonly seen = new WeakSet<ServerMessage>();
  private readonly pos = new Map<number, { x: number; y: number }>();
  private self = 0;
  farthest = 0;
  chunkMessages = 0;
  addedChunks = 0;

  check(bot: Bot): void {
    for (const m of bot.received) {
      if (this.seen.has(m)) continue;
      this.seen.add(m);
      if (m.t === 'enter') {
        this.self = m.self;
        this.pos.clear();
      }
      if (m.t === 'chunk') this.chunkMessages++;
      if (m.t === 'chunkRefs') this.addedChunks += m.add.length;
      const snapshots = m.t === 'enter' ? m.entities : m.t === 'delta' ? [...m.enter, ...m.update] : [];
      for (const e of snapshots) {
        const p = Position.schema.safeParse(e.c[Position.id]);
        if (p.success) this.pos.set(e.id, p.data);
      }
      if (m.t === 'delta') for (const id of m.leave) this.pos.delete(id);
      const me = this.pos.get(this.self);
      if (me === undefined) continue;
      for (const [id, p] of this.pos) {
        const d = Math.max(Math.abs(p.x - me.x), Math.abs(p.y - me.y));
        this.farthest = Math.max(this.farthest, d);
        expect(d, `entity ${id} at (${p.x}, ${p.y}) seen from (${me.x}, ${me.y})`).toBeLessThanOrEqual(RADIUS);
      }
    }
  }
}

describe('M2 acceptance: interest management', () => {
  scenario(
    'on a 512x512 map a bot only receives entities within viewRadius; chunks arrive as it walks',
    async (t) => {
      const world = await t.startGame(
        asciiGame(OPEN, { config: { viewRadius: RADIUS, startPosition: { x: 8, y: 8 } } }),
      );
      const [a, b] = await world.bots('alice', 'bob');
      if (a === undefined || b === undefined) throw new Error('bots missing');
      const aliceId = a.self().id;
      const bobId = b.self().id;
      await a.waitFor(() => a.see(bobId) !== undefined);
      // Only the chunks around the start are known, not all 256.
      const enter = a.received.find((m) => m.t === 'enter');
      expect(enter?.t === 'enter' ? enter.chunkRefs.length : 0).toBeLessThanOrEqual(4);

      const checkA = new ViewChecker();
      const checkB = new ViewChecker();
      for (let x = 20; x <= 100; x += 10) {
        expect(await a.moveTo(x, 8)).toEqual({ ok: true });
        checkA.check(a);
        checkB.check(b);
      }
      expect(a.self()).toMatchObject({ x: 100, y: 8 });
      // They lost sight of each other on the way.
      expect(a.see(bobId)).toBeUndefined();
      await b.waitFor(() => b.see(aliceId) === undefined);
      expect(checkB.farthest).toBe(RADIUS);
      // Alice was told about new chunks and fetched them as she walked.
      expect(checkA.addedChunks).toBeGreaterThanOrEqual(3);
      expect(checkA.chunkMessages).toBeGreaterThanOrEqual(3);
      expect(a.mirror.missingChunks()).toEqual([]);
      expect(a.mirror.tileAt(100, 8)).toBeGreaterThanOrEqual(0);
      const view = a.mirror.chunkRefs().map((r) => r.cx);
      expect(Math.min(...view)).toBe(Math.floor((100 - RADIUS) / CHUNK_SIZE));
      expect(Math.max(...view)).toBe(Math.floor((100 + RADIUS) / CHUNK_SIZE));

      // Walking back brings bob into view again.
      expect(await a.moveTo(20, 8)).toEqual({ ok: true });
      await b.waitFor(() => b.see(aliceId) !== undefined);
      checkA.check(a);
      checkB.check(b);
    },
    120_000,
  );
});
