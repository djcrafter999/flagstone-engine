import { describe, expect, it } from 'vitest';
import { MovePredictor, type Prediction } from '../src/prediction.ts';

const p = (
  seq: number,
  from: [number, number],
  to: [number, number],
  startAt: number,
  durationMs = 400,
): Prediction => ({
  seq,
  from: { x: from[0], y: from[1] },
  to: { x: to[0], y: to[1] },
  startAt,
  durationMs,
});

/** 200 ms steps east, one after another from 1000 ms on. */
const walk = (steps: number, durationMs = 200): MovePredictor => {
  const m = new MovePredictor();
  for (let i = 0; i < steps; i++) m.add(p(i, [i, 5], [i + 1, 5], 1000 + i * durationMs, durationMs));
  return m;
};

describe('sending held steps before the answers', () => {
  it('goes by the answers when they come within a step', () => {
    expect(new MovePredictor().sendAhead(1000, 400, 50)).toBe('answers');
    expect(walk(1).sendAhead(1190, 150, 50)).toBe('answers');
    // A step of one tick leaves no room for a step that comes a tick early.
    expect(walk(1, 50).sendAhead(1040, 400, 50)).toBe('answers');
  });

  it('sends halfway through the last step when they take longer', () => {
    expect(walk(1).sendAhead(1090, 200, 50)).toBe('wait');
    expect(walk(1).sendAhead(1100, 200, 50)).toBe('send');
    expect(walk(2).sendAhead(1290, 400, 50)).toBe('wait');
    expect(walk(2).sendAhead(1300, 400, 50)).toBe('send');
  });

  it('waits for a server that fell behind, so that no step replaces another there', () => {
    expect(walk(2).sendAhead(1300, 200, 50)).toBe('send');
    expect(walk(2).sendAhead(1301, 200, 50)).toBe('wait');
    expect(walk(16).sendAhead(4100, 5000, 50)).toBe('wait');
  });
});

describe('MovePredictor', () => {
  it('draws a predicted step from the moment it was sent', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    expect(m.draw({ x: 5, y: 5 }, { x: 5, y: 5 }, 1000)).toEqual({ x: 5, y: 5 });
    expect(m.draw({ x: 5, y: 5 }, { x: 5, y: 5 }, 1200)).toEqual({ x: 5.5, y: 5 });
    // Waits on the tile for the server rather than overshooting.
    expect(m.draw({ x: 5, y: 5 }, { x: 5, y: 5 }, 1900)).toEqual({ x: 6, y: 5 });
  });

  it('confirms a matching server step with the predicted start, so drawing does not jump', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    expect(m.confirm({ from: { x: 5, y: 5 }, to: { x: 6, y: 5 } }, 1150)).toBe(1000);
    expect(m.pending).toHaveLength(0);
  });

  it('chains a second predicted step after the first and keeps it when the first is confirmed', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    m.add(p(2, [6, 5], [7, 5], 1400));
    expect(m.draw({ x: 5, y: 5 }, { x: 5, y: 5 }, 1600)).toEqual({ x: 6.5, y: 5 });
    expect(m.confirm({ from: { x: 5, y: 5 }, to: { x: 6, y: 5 } }, 1150)).toBe(1000);
    expect(m.pending.map((x) => x.seq)).toEqual([2]);
    // The server's step (drawn from its predicted start) has ended; the next prediction carries on.
    expect(m.draw({ x: 6, y: 5 }, { x: 6, y: 5 }, 1600)).toEqual({ x: 6.5, y: 5 });
    expect(m.destination({ x: 6, y: 5 })).toEqual({ x: 7, y: 5 });
  });

  it('lets a different server step win and drops predictions that no longer follow', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    m.add(p(2, [6, 5], [7, 5], 1400));
    expect(m.confirm({ from: { x: 5, y: 5 }, to: { x: 5, y: 6 } }, 1150)).toBe(1150);
    expect(m.pending).toHaveLength(0);
  });

  it('drops a rejected step and the ones queued after it', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    m.add(p(2, [6, 5], [7, 5], 1400));
    m.reject(2);
    expect(m.pending.map((x) => x.seq)).toEqual([1]);
    m.reject(1);
    expect(m.draw({ x: 5, y: 5 }, { x: 5, y: 5 }, 1300)).toEqual({ x: 5, y: 5 });
  });

  it('cancels steps that have not started when the player stops', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    m.add(p(2, [6, 5], [7, 5], 1400));
    expect(m.cancelUnstarted(1300)).toBe(true);
    expect(m.pending.map((x) => x.seq)).toEqual([1]);
  });

  it('keeps the last step sent when it is already drawn, and says so', () => {
    const m = new MovePredictor();
    expect(m.cancelUnstarted(1000)).toBe(true);
    m.add(p(1, [5, 5], [6, 5], 1000));
    expect(m.cancelUnstarted(1000)).toBe(false);
    expect(m.pending.map((x) => x.seq)).toEqual([1]);
  });

  it('expires predictions the server never confirmed', () => {
    const m = new MovePredictor();
    m.add(p(1, [5, 5], [6, 5], 1000));
    m.expire(1900, 500);
    expect(m.pending).toHaveLength(1);
    m.expire(1901, 500);
    expect(m.pending).toHaveLength(0);
  });

  it('ignores predictions that do not start where the server state ends', () => {
    const m = new MovePredictor();
    m.add(p(1, [9, 9], [10, 9], 1000));
    expect(m.draw({ x: 5, y: 5 }, { x: 5, y: 5 }, 1200)).toEqual({ x: 5, y: 5 });
  });
});
