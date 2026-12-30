import type { Bot } from '@flagstone-engine/bots';

/** A tile on the player's map. */
export interface CaptureTile {
  readonly x: number;
  readonly y: number;
}

/**
 * The player the browser plays as (`flagstone capture --as`): the script
 * drives the real client with the mouse and keyboard, as a person would.
 */
export interface CapturePlayer {
  readonly name: string;
  /** Where the client shows the player: `#app[data-self]`. */
  at(): Promise<CaptureTile>;
  /** Clicks a tile in view and waits until the player stands there (default 15 s). */
  walkTo(x: number, y: number, options?: { readonly timeoutMs?: number }): Promise<void>;
  /** Clicks a tile in view: what is on it (a creature to fight, an item to pick up), else the ground. */
  click(x: number, y: number, options?: { readonly button?: 'left' | 'right' }): Promise<void>;
  /** Presses a key (Playwright names: KeyI, Enter, ArrowLeft, ...). */
  press(key: string): Promise<void>;
  /** Holds a key down for a while (walking with WASD or the arrows). */
  hold(key: string, ms: number): Promise<void>;
  /** Says a chat line (needs the chat module). */
  say(text: string): Promise<void>;
  /** A `data-*` attribute of the client's `#app` element (state, self, floor, names, target, ...), or null. */
  attribute(name: string): Promise<string | null>;
  /** The text of a module panel (`[data-panel=id]`), or null while it is closed. */
  panel(id: string): Promise<string | null>;
  /**
   * Clicks the first button in an open module panel whose text contains `text` (upper and lower case count):
   * buys, answers in a dialogue, builds. Waits for the button (default 5 s); the capture fails when there is none.
   */
  button(panelId: string, text: string, options?: { readonly timeoutMs?: number }): Promise<void>;
}

/** What a capture script gets: the browser player, bots, the server and the camera. */
export interface CaptureContext {
  readonly player: CapturePlayer;
  /** The game server's URL. */
  readonly url: string;
  /** Connects a bot (`@flagstone-engine/bots`) as another player, in real time. */
  bot(name: string): Promise<Bot>;
  /** Runs an admin command line (teleport, lighting:time, weather:set, ...); throws if it fails. */
  admin(line: string): Promise<string>;
  wait(ms: number): Promise<void>;
  /** Waits until `check` holds (default 15 s); throws with `message` when it does not. */
  waitFor(
    check: () => boolean | Promise<boolean>,
    options?: { readonly timeoutMs?: number; readonly message?: string },
  ): Promise<void>;
  /** Saves a PNG of the game view (or the whole page) as `<out>/<name>.png`; returns its path. */
  shot(name: string, options?: { readonly clip?: 'canvas' | 'page' }): Promise<string>;
  /** Starts recording the game view, `fps` frames a second (default 10, at most 25). */
  record(options?: { readonly fps?: number }): void;
  /** Stops recording and writes `<out>/<name>.gif`; returns its path. */
  stop(name: string): Promise<string>;
  /** A check: the capture fails (exit code 1) with `message` unless `ok` holds. */
  expect(ok: unknown, message: string): void;
}

/** A capture script: what `capture()` marks. */
export type CaptureScript = (c: CaptureContext) => Promise<void>;

/** The mark `capture()` puts on a script (a global symbol, so copies of this package agree). */
const CAPTURE_MARK = Symbol.for('flagstone.capture');

/** Marks a function as the capture script of its module: `export const walk = capture(async (c) => { ... })`. */
export function capture(script: CaptureScript): CaptureScript {
  Object.defineProperty(script, CAPTURE_MARK, { value: true });
  return script;
}

/** The capture script a module exports: its one export marked with `capture()`. */
export function captureScriptOf(module: Record<string, unknown>): CaptureScript | string {
  const marked = Object.entries(module).filter(
    (e): e is [string, CaptureScript] => typeof e[1] === 'function' && CAPTURE_MARK in e[1],
  );
  const [first] = marked;
  if (marked.length === 1 && first !== undefined) return first[1];
  return marked.length === 0
    ? 'it exports no function marked with capture()'
    : `it exports ${marked.length} capture scripts (${marked.map(([n]) => n).join(', ')}); keep one per file`;
}

/** Thrown by `expect` and `waitFor` in a capture script. */
export class CaptureCheckError extends Error {
  override readonly name = 'CaptureCheckError';
}
