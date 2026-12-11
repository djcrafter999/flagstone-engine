import { describe, expect, it } from 'vitest';
import { Scheduler } from '../src/index.ts';

describe('Scheduler', () => {
  it('runs tasks after and every N ms, in due then creation order, and cancels', () => {
    let tick = 0;
    const s = new Scheduler(
      () => tick,
      (ms) => Math.max(1, Math.ceil(ms / 50)),
    );
    const log: string[] = [];
    s.after(100, () => log.push(`a@${tick}`));
    const b = s.every(50, () => log.push(`b@${tick}`));
    s.after(60, () => log.push(`c@${tick}`));
    s.after(0, () => log.push(`d@${tick}`));
    for (tick = 1; tick <= 4; tick++) {
      if (tick === 3) s.cancel(b);
      s.run(tick);
    }
    expect(log).toEqual(['b@1', 'd@1', 'a@2', 'b@2', 'c@2']);
    expect(s.size).toBe(0);
  });

  it('lets a task cancel a later one due in the same tick, and run late tasks once', () => {
    let tick = 0;
    const s = new Scheduler(
      () => tick,
      () => 1,
    );
    const log: string[] = [];
    let second = s.after(1, () => log.push('second'));
    s.after(1, () => {
      log.push('first');
      s.cancel(second);
    });
    second = s.after(1, () => log.push('third'));
    tick = 5;
    s.run(tick);
    expect(log).toEqual(['second', 'first']);
  });
});
