import {
  type ComponentDef,
  type ComponentValue,
  type EventDef,
  type IntentDef,
  type IntentResult,
  type ModuleConfig,
  type ModuleDef,
  Position,
} from '@flagstone-engine/sim';
import type { z } from 'zod';
import type { EffectLayerDef } from './effects.ts';
import type { MapText } from './renderer.ts';
import type { WalkHoldOptions } from './walk-keys.ts';
import type { ClientMapInfo, TileWithProperty } from './world-view.ts';

/**
 * Public APIs of client module parts by module ID, for `ctx.use` in the
 * browser. Each module adds its entry by declaration merging:
 * `declare module '@flagstone-engine/client' { interface ClientModuleApis { chat: ChatClientApi } }`.
 */
// biome-ignore lint/suspicious/noEmptyInterface: filled in by module declaration merging.
export interface ClientModuleApis {}

/** An entity the client mirrors. */
export interface EntityView {
  readonly id: number;
  /** A component's value, parsed by its schema; undefined if absent or not valid. */
  get<C extends ComponentDef>(def: C): ComponentValue<C> | undefined;
  readonly position: { readonly x: number; readonly y: number; readonly floor: number } | undefined;
}

/** World-attached drawing for one entity (drawn in the canvas). */
export interface Decoration {
  readonly bars?: readonly { readonly value: number; readonly color: string }[];
  /** Name tag colour (CSS colour). */
  readonly labelColor?: string;
  /** Shown in place of the entity's name; an empty string hides the tag. The name itself does not change. */
  readonly label?: string;
  /** Moves the name tag up (positive) or down, in screen pixels at every zoom. */
  readonly labelOffset?: number;
  /**
   * What the name tag stands on: the drawn figure and its bars (`figure`, the default), or the top edge of its
   * tile (`tile`), which is the same height for every sprite.
   */
  readonly labelFrom?: 'figure' | 'tile';
  readonly highlight?: string;
}

/** Where a panel docks. Panels at the same place stack. */
export type PanelPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center';

/** A panel or HUD element. Module UI is plain DOM: `mount` fills `el` and may return a cleanup. */
export interface PanelDef {
  readonly id: string;
  readonly title: string;
  /** HUD elements have no frame and are always shown. */
  readonly hud?: boolean;
  /**
   * Key (`KeyboardEvent.code`, e.g. `KeyI`) that opens and closes the panel. A window with a key also gets a
   * button on touch screens (`windowButtons` in the game config), named by its title without the key.
   */
  readonly key?: string;
  readonly position?: PanelPosition;
  /** Open when the game starts (windows only). */
  readonly open?: boolean;
  /**
   * For a window that opens by somebody else's doing (an invitation): it takes the keyboard focus only when
   * the player is in no other window.
   */
  readonly quiet?: boolean;
  /**
   * Gets each key press (`KeyboardEvent.code`) while the window is open, before key bindings do (windows only;
   * not while typing, nor for held keys, walking keys, Escape or a key with Ctrl, Alt or Meta). Return true
   * to keep the key from everything else.
   */
  onKey?(code: string): boolean;
  mount(el: HTMLElement): undefined | (() => void);
}

/** A panel a module added: opens and closes it. `element` is where its content goes. */
export interface PanelHandle {
  open(): void;
  close(): void;
  toggle(): void;
  readonly isOpen: boolean;
  readonly element: HTMLElement;
}

/** What a module's client part receives (05-modules.md). */
export interface ClientContext<M extends ModuleDef> {
  readonly module: M;
  readonly config: ModuleConfig<M>;
  use<K extends keyof ClientModuleApis>(id: K): ClientModuleApis[K];
  has(id: string): boolean;
  /** The game's objects of one of this module's content types, parsed by its schema. */
  content<K extends keyof NonNullable<M['contentTypes']> & string>(
    type: K,
  ): ReadonlyMap<string, z.output<NonNullable<M['contentTypes']>[K]>>;
  /** The player's own entity, once playing. */
  self(): number | null;
  entity(id: number): EntityView | undefined;
  entities(): EntityView[];
  /** Sends an intent; resolves with the server's ack or reject. */
  send<S extends z.ZodType>(def: IntentDef<S>, data: z.input<S>): Promise<IntentResult>;
  /** Runs a command line (slash commands, admin commands). */
  command(line: string): Promise<{ ok: boolean; output: string }>;
  /** A broadcast event from the server; data that does not match the schema is dropped. */
  on<S extends z.ZodType>(def: EventDef<S>, listener: (data: z.output<S>) => void): void;
  panel(def: PanelDef): PanelHandle;
  /**
   * Opens a window by its panel ID, also another module's (`quests:log`), for a game's own buttons. False if no
   * window has that ID. A window that the server fills (a shop, a trade, a dialogue) has nothing in it this way.
   */
  openPanel(id: string): boolean;
  /**
   * A key (`KeyboardEvent.code`) binding; ignored while typing in a text field. `release` runs when the key comes up.
   * `Escape` closes the newest open window first: its bindings run only when no window is open.
   * `Enter` and `Space` press the button or link that has the keyboard focus, and no binding runs then.
   */
  bind(code: string, label: string, handler: () => void, release?: () => void): void;
  /** The tile under the mouse (with the floor a click there means), or null when the mouse is off the map view. */
  pointerTile(): { x: number; y: number; floor: number } | null;
  /** Shades tiles on the player's floor (aim previews); the same `key` replaces, an empty list clears. */
  markTiles(key: string, tiles: readonly { readonly x: number; readonly y: number }[], color?: string): void;
  /** Adds bars, a highlight, or another name tag (text, colour, place) to entities each frame. */
  decorate(decorator: (entity: EntityView) => Decoration | undefined): void;
  /** The game's `mapText`: names and floating text on the map (sizes in screen pixels). */
  readonly mapText: MapText;
  floatText(at: number | { x: number; y: number; floor: number }, text: string, color: string, ms?: number): void;
  /**
   * A click on an entity's tile. Return true to handle it (no walking
   * there). Handlers with a higher `priority` are asked first (default 0;
   * dialogue uses 10 so talking wins over targeting).
   */
  onEntityClick(handler: (id: number) => boolean, priority?: number): void;
  /**
   * A click on a map tile (`primary`: left button; `secondary`: right
   * button). Asked before entity clicks; return true to handle it (no
   * walking, no browser menu). Use it for modes such as building.
   */
  onTileClick(
    handler: (tile: { x: number; y: number; floor: number }, button: 'primary' | 'secondary') => boolean,
  ): void;
  /**
   * Adds a rule for the player's own steps, asked before a step from a key or
   * a click is sent and drawn. If any rule returns false, nothing is sent and
   * the player stands still. Use it for steps that the server refuses (a
   * rope, a stun), which would otherwise be drawn and taken back; keep the
   * server's guard, because a browser can be changed. A held key asks again
   * all the time and walks on once the rules allow it. For a click only the
   * first step is asked, and none when the way is not known here (to another
   * floor). Rules run often, so keep them quick.
   */
  canStep(
    rule: (
      from: { readonly x: number; readonly y: number; readonly floor: number },
      to: { readonly x: number; readonly y: number; readonly floor: number },
    ) => boolean,
  ): void;
  /**
   * Keeps walking keys and ground clicks from walking until the returned
   * function is called. A step in progress ends on its tile. A path that is
   * being walked goes on: send `StopIntent` to end it too. With several
   * holds the player walks again when the last one ends. `resume` says what
   * a key that is still down does then.
   */
  holdWalking(options?: WalkHoldOptions): () => void;
  /** Runs every drawn frame. */
  onFrame(handler: (nowMs: number) => void): void;
  /**
   * Adds an effect layer: `draw` runs every frame and
   * returns renderer-neutral items (`world`, `screen` slots) or an ambient
   * and lights (`light` slot).
   */
  effect(layer: EffectLayerDef): void;
  /** The current map (id, size, `properties`), or null before entering one. */
  map(): ClientMapInfo | null;
  /** Runs when the player enters a map (also after a reconnect), and when the map's properties change. */
  onMapEnter(handler: (map: ClientMapInfo) => void): void;
  /** Every broadcast event by name, unparsed (cues: a sound or burst on any module's event). */
  onAnyEvent(listener: (name: string, data: unknown) => void): void;
  /** Server time in ms: the server tick times the tick length, advanced smoothly between ticks. */
  clock(): number;
  /** Where an entity is drawn this frame: between tiles while it steps (lights and emitters follow it). */
  where(id: number): { x: number; y: number; floor: number } | undefined;
  /** Loaded tiles whose tileset gives them `properties[key]` (a torch tile's `light`). */
  tilesWith(key: string): readonly TileWithProperty[];
  log(line: string): void;
  /**
   * Whether the player's system asks for less motion (`prefers-reduced-motion`). Ask each time: it can change while
   * the page is open. The engine's own effects follow it; a game's effects should too.
   */
  reducedMotion(): boolean;
  /** A small canvas with a sprite's first frame of `animation` (default `idle`), `size` px square (default 32). */
  icon(spriteId: string, animation?: string, size?: number): HTMLCanvasElement;
}

/** The client part of a module: `export const chat = defineClient(chatModule, (ctx) => api)`. */
export interface ClientModule<M extends ModuleDef = ModuleDef, Api = unknown> {
  readonly kind: 'flagstone:client-module';
  readonly def: M;
  readonly setup: (ctx: ClientContext<M>) => Api;
}

/** Declares the client part of a module. `setup` runs once per page, in dependency order. */
export function defineClient<M extends ModuleDef, Api>(
  def: M,
  setup: (ctx: ClientContext<M>) => Api,
): ClientModule<M, Api> {
  return { kind: 'flagstone:client-module', def, setup };
}

/** Reads component values out of the mirror's raw records. */
export function entityView(id: number, raw: Readonly<Record<string, unknown>>): EntityView {
  const cache = new Map<string, unknown>();
  const get = <C extends ComponentDef>(def: C): ComponentValue<C> | undefined => {
    if (!cache.has(def.id)) {
      const parsed = def.schema.safeParse(raw[def.id]);
      cache.set(def.id, parsed.success ? parsed.data : undefined);
    }
    // Cached by component ID: parsed by this def's schema.
    return cache.get(def.id) as ComponentValue<C> | undefined;
  };
  const pos = get(Position);
  return { id, get, position: pos === undefined ? undefined : { x: pos.x, y: pos.y, floor: pos.floor } };
}

/** Merges decorations: bars add up; of every other field the last one set wins. */
export function mergeDecorations(list: readonly (Decoration | undefined)[]): Decoration {
  let bars: { value: number; color: string }[] = [];
  let out: Decoration = {};
  for (const d of list) {
    if (d === undefined) continue;
    if (d.bars !== undefined) bars = [...bars, ...d.bars];
    const { labelColor, label, labelOffset, labelFrom, highlight } = d;
    out = {
      ...out,
      ...(labelColor === undefined ? {} : { labelColor }),
      ...(label === undefined ? {} : { label }),
      ...(labelOffset === undefined ? {} : { labelOffset }),
      ...(labelFrom === undefined ? {} : { labelFrom }),
      ...(highlight === undefined ? {} : { highlight }),
    };
  }
  return bars.length > 0 ? { ...out, bars } : out;
}

/** True while the user types in a field, so game keys stay out of the way. */
export function isTyping(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}
