/** How long a better (less delayed) message still counts after the next one arrived. */
const WINDOW_MS = 1000;
/** From this far off on, the clock jumps back; below it, it runs slower until it is right. */
const JUMP_MS = 200;
/** How much slower. */
const SLEW = 0.1;

/**
 * Server time in the page. Every message says which tick the server was at
 * when it sent it, a little late by the network's delay, so the least
 * delayed message of the last second is the best guess. Only of the last
 * second: a server that stalled skips ticks and stays behind for good.
 * Times are in ms; `now` is the page's clock.
 */
export class ServerClock {
  /** Server time minus page time of the recent messages. */
  private samples: { readonly offset: number; expires: number }[] = [];
  private offset = 0;
  private readAt = 0;

  /** Starts over with a new connection: the server may have restarted. */
  reset(serverMs: number, now: number): void {
    this.samples = [];
    this.offset = serverMs - now;
    this.readAt = now;
    this.sample(serverMs, now);
  }

  /** A message arrived that the server sent at `serverMs`. */
  sample(serverMs: number, now: number): void {
    // One counts until a second after its successor, not after itself: messages that waited out a network
    // hiccup arrive in one burst, and the last of them is right again.
    const last = this.samples.at(-1);
    if (last !== undefined) last.expires = now + WINDOW_MS;
    this.samples.push({ offset: serverMs - now, expires: Number.POSITIVE_INFINITY });
  }

  /** Server time now. It runs ahead at once, and goes back only when it is far off. */
  read(now: number): number {
    this.samples = this.samples.filter((s) => s.expires > now);
    if (this.samples.length > 0) {
      const best = Math.max(...this.samples.map((s) => s.offset));
      const ahead = this.offset - best;
      if (ahead <= 0 || ahead >= JUMP_MS) this.offset = best;
      else this.offset = Math.max(best, this.offset - Math.max(0, now - this.readAt) * SLEW);
    }
    this.readAt = now;
    return Math.max(0, now + this.offset);
  }
}
