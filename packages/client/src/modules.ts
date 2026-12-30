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
  readonly labelColor?: string;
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
  /** Key (`KeyboardEvent.code`, e.g. `KeyI`) that opens and closes the panel. */
  readonly key?: string;
  readonly position?: PanelPosition;
  /** Open when the game starts (windows only). */
  readonly open?: boolean;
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
   * A key (`KeyboardEvent.code`) binding; ignored while typing in a text field. `release` runs when the key comes up.
   * `Escape` closes the newest open window first: its bindings run only when no window is open.
   * `Enter` and `Space` press the button or link that has the keyboard focus, and no binding runs then.
   */
  bind(code: string, label: string, handler: () => void, release?: () => void): void;
  /** The tile under the mouse (with the floor a click there means), or null when the mouse is off the map view. */
  pointerTile(): { x: number; y: number; floor: number } | null;
  /** Shades tiles on the player's floor (aim previews); the same `key` replaces, an empty list clears. */
  markTiles(key: string, tiles: readonly { readonly x: number; readonly y: number }[], color?: string): void;
  /** Adds bars, a label colour or a highlight to entities each frame. */
  decorate(decorator: (entity: EntityView) => Decoration | undefined): void;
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

/** Merges decorations: bars add up; the last label colour and highlight win. */
export function mergeDecorations(list: readonly (Decoration | undefined)[]): Decoration {
  let bars: { value: number; color: string }[] = [];
  let labelColor: string | undefined;
  let highlight: string | undefined;
  for (const d of list) {
    if (d === undefined) continue;
    if (d.bars !== undefined) bars = [...bars, ...d.bars];
    if (d.labelColor !== undefined) labelColor = d.labelColor;
    if (d.highlight !== undefined) highlight = d.highlight;
  }
  return {
    ...(bars.length > 0 ? { bars } : {}),
    ...(labelColor === undefined ? {} : { labelColor }),
    ...(highlight === undefined ? {} : { highlight }),
  };
}

/** True while the user types in a field, so game keys stay out of the way. */
export function isTyping(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}
