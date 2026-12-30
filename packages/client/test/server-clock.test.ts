import { describe, expect, it } from 'vitest';
import { ServerClock } from '../src/server-clock.ts';

/** A message every 50 ms from `from` to `to` on the page's clock, sent `behind` ms ago (network and skipped ticks). */
function messages(clock: ServerClock, from: number, to: number, behind: (at: number) => number): void {
  for (let at = from; at <= to; at += 50) clock.sample(at - behind(at), at);
}

describe('ServerClock', () => {
  it('goes by the least delayed message and never steps back over jitter', () => {
    const clock = new ServerClock();
    clock.reset(0, 0);
    let last = 0;
    for (let at = 50; at <= 5000; at += 50) {
      clock.sample(at - 20 - (at % 150), at);
      const read = clock.read(at);
      expect(read).toBeGreaterThan(last);
      expect(at - read).toBeLessThanOrEqual(25);
      last = read;
    }
  });

  it('comes back within two seconds after the server skipped ticks', () => {
    const clock = new ServerClock();
    clock.reset(0, 0);
    messages(clock, 50, 2000, () => 20);
    expect(clock.read(2000)).toBe(1980);
    // Stalled for 5 s, then it goes on from the tick it was at.
    messages(clock, 7000, 9000, () => 5020);
    expect(clock.read(9000)).toBe(9000 - 5020);
  });

  it('also comes back when hardly any messages arrive', () => {
    const clock = new ServerClock();
    clock.reset(0, 0);
    clock.sample(15_000, 15_000);
    clock.sample(25_000, 30_000);
    expect(clock.read(31_500)).toBe(26_500);
  });

  it('is not thrown off by messages held up on the way', () => {
    const clock = new ServerClock();
    clock.reset(0, 0);
    messages(clock, 50, 2000, () => 20);
    // Three seconds of messages arrive together.
    for (let sent = 2000; sent <= 5000; sent += 50) {
      clock.sample(sent, 5020);
      expect(clock.read(5020)).toBeGreaterThanOrEqual(5000);
    }
  });
});
