/** A tile position on the player's floor. */
export interface TilePoint {
  readonly x: number;
  readonly y: number;
}

/** A step the client drew before the server confirmed it. */
export interface Prediction {
  /** The intent that asked for it: a reject of this intent drops the prediction. */
  readonly seq: number;
  readonly from: TilePoint;
  readonly to: TilePoint;
  /** Page time (ms) the predicted step starts. */
  readonly startAt: number;
  readonly durationMs: number;
}

/** Most predictions kept at once: enough for a two-second round trip at 150 ms a tile. */
const MAX_PENDING = 16;

const same = (a: TilePoint, b: TilePoint): boolean => a.x === b.x && a.y === b.y;

/**
 * Optimistic movement for the local player. The client
 * starts drawing a step as soon as it sends the intent; when the server's
 * step for the player arrives with the same tiles it is drawn as if it had
 * started at the predicted time (no jump, no second start), and anything
 * else the server says wins: a different step, a reject, or a prediction
 * that is never confirmed drops back to the server's position.
 */
export class MovePredictor {
  private readonly queue: Prediction[] = [];

  /** Predictions not yet confirmed, oldest first. */
  get pending(): readonly Prediction[] {
    return this.queue;
  }

  /** The last pending prediction: the next predicted step starts where and when it ends. */
  tail(): Prediction | undefined {
    return this.queue.at(-1);
  }

  /**
   * Whether a held key sends its next step while the server's answers are still on their way. That takes a
   * round trip as long as a step: waiting for each answer would then slow the walk down.
   *
   * The server queues one step behind the one it walks, and a second one would replace it. So a step is sent
   * halfway through the last predicted one: the server walks the same steps later, and gets it halfway through
   * its own. If the server falls behind by half a step more than the round trip explains, `wait` lets it catch up.
   *
   * `answers`: the round trip is short enough to go by the server's answers.
   */
  sendAhead(now: number, roundTripMs: number, tickMs: number): 'send' | 'wait' | 'answers' {
    const oldest = this.queue[0];
    const last = this.queue.at(-1);
    if (oldest === undefined || last === undefined) return 'answers';
    if (last.durationMs < 2 * tickMs || roundTripMs + tickMs <= last.durationMs) return 'answers';
    const half = last.durationMs / 2;
    if (this.queue.length >= MAX_PENDING || now - oldest.startAt > roundTripMs + half) return 'wait';
    return now >= last.startAt + half ? 'send' : 'wait';
  }

  /** Adds a prediction. It must chain from the previous one (or from where the player is going). */
  add(prediction: Prediction): void {
    this.queue.push(prediction);
    if (this.queue.length > MAX_PENDING) this.queue.shift();
  }

  /**
   * The server started a step for the player, first seen at `now`. Returns
   * the page time to treat as its start: the predicted start when a pending
   * prediction has the same tiles (it and any before it are then done), else
   * `now`, and predictions that no longer follow from the step are dropped.
   */
  confirm(step: { readonly from: TilePoint; readonly to: TilePoint }, now: number): number {
    const i = this.queue.findIndex((p) => same(p.from, step.from) && same(p.to, step.to));
    if (i >= 0) {
      const start = this.queue[i]?.startAt ?? now;
      this.queue.splice(0, i + 1);
      return Math.min(start, now);
    }
    this.dropUnchained(step.to);
    return now;
  }

  /** The server rejected intent `seq`: its prediction and those after it are dropped. */
  reject(seq: number): void {
    const i = this.queue.findIndex((p) => p.seq === seq);
    if (i >= 0) this.queue.splice(i);
  }

  /**
   * The player asked to stop: predictions that have not started are dropped.
   * False when every one has started, so the last step sent is being drawn: the server must walk it too.
   */
  cancelUnstarted(now: number): boolean {
    const i = this.queue.findIndex((p) => p.startAt > now);
    if (i < 0) return this.queue.length === 0;
    this.queue.splice(i);
    return true;
  }

  /** Drops predictions the server should have confirmed `graceMs` after they ended. */
  expire(now: number, graceMs: number): void {
    const i = this.queue.findIndex((p) => now > p.startAt + p.durationMs + graceMs);
    if (i >= 0) this.queue.splice(i);
  }

  /** Forgets everything (a new map, a teleport, a reconnect). */
  clear(): void {
    this.queue.length = 0;
  }

  /**
   * Where to draw the player. `base` is where the server's state puts it
   * now (its tile, or part way through its step) and `end` the tile that
   * state ends on. Predictions that chain from `end` and have started are
   * drawn on top of it.
   */
  draw(base: TilePoint, end: TilePoint, now: number): TilePoint {
    let at = base;
    let tile = end;
    for (const p of this.queue) {
      if (!same(p.from, tile) || now < p.startAt) break;
      const progress = p.durationMs <= 0 ? 1 : Math.min(1, (now - p.startAt) / p.durationMs);
      at = { x: p.from.x + (p.to.x - p.from.x) * progress, y: p.from.y + (p.to.y - p.from.y) * progress };
      tile = p.to;
      if (progress < 1) break;
    }
    return at;
  }

  /** Where the player will stand when the server state and the predictions have played out. */
  destination(end: TilePoint): TilePoint {
    let tile = end;
    for (const p of this.queue) {
      if (!same(p.from, tile)) break;
      tile = p.to;
    }
    return tile;
  }

  private dropUnchained(from: TilePoint): void {
    const i = this.queue.findIndex((p) => same(p.from, from));
    if (i < 0) this.queue.length = 0;
    else this.queue.splice(0, i);
  }
}
