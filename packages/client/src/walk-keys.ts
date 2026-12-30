import type { Direction } from '@flagstone-engine/sim';

/** What `ctx.holdWalking` takes. */
export interface WalkHoldOptions {
  /**
   * What a walking key that is still down does when the hold ends: `walk`
   * (default) goes on walking, `press` waits until the key is pressed again.
   */
  readonly resume?: 'walk' | 'press';
}

/** The walking keys that are down, and the holds that keep them from walking. */
export class WalkKeys {
  /** Keys that are down and walk, by `KeyboardEvent.code`; the newest is last. */
  private readonly down = new Map<string, Direction>();
  /** Keys a `press` hold ended on: their repeats count for nothing until they are pressed again. */
  private readonly spent = new Set<string>();
  /** A key pressed since the last step was sent; kept so a tap shorter than a frame still steps once. */
  private tapped: Direction | null = null;
  private readonly holds = new Set<symbol>();

  /** A walking key went down, or repeats because it is still down. */
  press(code: string, dir: Direction, repeat: boolean): void {
    if (repeat && this.spent.has(code)) return;
    this.spent.delete(code);
    if (!repeat && !this.held) this.tapped = dir;
    if (!this.down.has(code)) this.down.set(code, dir);
  }

  /** A key came up. */
  release(code: string): void {
    this.down.delete(code);
    this.spent.delete(code);
  }

  /** The page lost the keyboard: no key counts as down. */
  clear(): void {
    this.down.clear();
    this.tapped = null;
  }

  /** The tap was used, or refused: it does not step later. */
  dropTap(): void {
    this.tapped = null;
  }

  /** Whether a walking key is down. */
  get anyDown(): boolean {
    return this.down.size > 0;
  }

  /** Whether a hold is on. */
  get held(): boolean {
    return this.holds.size > 0;
  }

  /** The way to walk now, or null: no key, or a hold is on. */
  wanted(): Direction | null {
    if (this.held) return null;
    return [...this.down.values()].at(-1) ?? this.tapped;
  }

  /** Starts a hold; the returned function ends it (a second call does nothing). */
  hold(options: WalkHoldOptions = {}): () => void {
    const id = Symbol('hold');
    this.holds.add(id);
    this.tapped = null;
    return () => {
      if (!this.holds.delete(id) || options.resume !== 'press') return;
      for (const code of this.down.keys()) this.spent.add(code);
      this.down.clear();
    };
  }
}
