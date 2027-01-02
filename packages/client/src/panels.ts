import type { PanelDef, PanelHandle, PanelPosition } from './modules.ts';
import { WindowFocus } from './window-focus.ts';

const STYLE_ID = 'tw-panels-style';
/** Free pixels at the top of the page, and at the bottom where no status line is in the way. */
const TOP = 8;
const BOTTOM = 28;
/** Between a dock and what is in the style it. */
const GAP = 6;
/** The least height left to a column of windows, however full the page is. */
const LEAST = 120;
/** How much of the page a dock may take across (`max-width` in the style). */
const WIDEST = 0.45;
/** Free pixels above and below the windows in the centre (`max-height` in the style). */
const CENTER = 32;

/**
 * A CSS length for text in windows and HUD elements: `px` times the game's `uiTextScale`. Also for what
 * must grow with the text, such as the height of a bar with a number in it.
 */
export function textSize(px: number): string {
  return `calc(${px}px * var(--tw-text-scale, 1))`;
}

const CSS = `
.tw-panels { position: absolute; inset: 0; pointer-events: none; font: ${textSize(12)}/1.4 system-ui, sans-serif; color: #eee; }
/* Browsers give these a size of their own (13.33 px). No weight, so any rule of a game's wins. */
:where(.tw-panels) :where(button, input, select, textarea) { font-size: ${textSize(13.3333)}; }
/* Safari zooms the page in on a field with smaller text. */
@media (pointer: coarse) { :where(.tw-panels) :where(input, select, textarea) { font-size: max(16px, ${textSize(13.3333)}); } }
.tw-dock { position: absolute; display: flex; flex-direction: column; gap: 6px; max-width: ${WIDEST * 100}%; }
.tw-dock > * { flex: none; }
.tw-dock-top-left { top: 8px; left: 8px; }
.tw-dock-top-right { top: 8px; right: 8px; align-items: flex-end; }
.tw-dock-bottom-left { bottom: 28px; left: 8px; }
.tw-dock-bottom-right { bottom: 28px; right: 8px; align-items: flex-end; }
.tw-dock-center { top: 50%; left: 50%; transform: translate(-50%, -50%); align-items: center; z-index: 3; max-height: calc(100% - ${2 * CENTER}px); }
.tw-hud, .tw-window { pointer-events: auto; }
/* Above the HUD elements of the other docks, which meet it on a narrow page (the chat, the bag). */
.tw-window { position: relative; z-index: 1; background: rgba(20, 22, 30, 0.92); border: 1px solid #556; border-radius: 6px; min-width: 160px; }
/* The window opened last, over those of the docks it meets. No weight, so a game's own order wins. */
.tw-window:where([data-front]) { z-index: 2; }
.tw-window:focus { outline: none; }
.tw-window:focus-visible { border-color: #99b; }
.tw-dock > .tw-window { flex: 0 1 auto; min-height: 60px; display: flex; flex-direction: column; }
.tw-window-title { flex: none; display: flex; justify-content: space-between; gap: 8px; padding: 3px 8px; background: #2c3040; border-radius: 6px 6px 0 0; font-weight: 600; }
.tw-window-title button { background: none; border: none; color: #aab; cursor: pointer; font: inherit; padding: 0; }
@media (pointer: coarse) {
  .tw-window-title { align-items: center; padding: 0 0 0 8px; }
  .tw-window-title button { min-width: 44px; min-height: 44px; font-size: 16px; }
}
.tw-window-buttons { position: absolute; top: ${TOP}px; left: 8px; right: 8px; display: flex; flex-wrap: wrap; justify-content: center; gap: 4px; }
.tw-window-buttons button { pointer-events: auto; min-width: 36px; min-height: 36px; padding: 0 8px; background: rgba(20, 22, 30, 0.85); color: #dde; border: 1px solid #556; border-radius: 6px; font: inherit; cursor: pointer; touch-action: manipulation; }
.tw-window-buttons button[aria-pressed="true"] { background: #2c3040; border-color: #ffd479; color: #fff; }
.tw-window-buttons:empty { display: none; }
@media not all and (pointer: coarse) { .tw-window-buttons[data-show="touch"] { display: none; } }
/* Before the player is in the world the buttons would open empty windows. */
[data-state]:not([data-state="playing"]) > .tw-panels > .tw-window-buttons { visibility: hidden; }
.tw-window-body { padding: 6px 8px; min-height: 0; overflow-y: auto; }
.tw-dock > .tw-window[hidden], .tw-hud[hidden] { display: none; }
`;

/** What a page's panels are told about the game. */
export interface PanelHostOptions {
  /** When to show a row of buttons, one for each window that has a key. Default `touch`. */
  readonly windowButtons?: 'touch' | 'always' | 'never';
  /** How much larger the text of windows and HUD elements is. Default 1. */
  readonly uiTextScale?: number;
}

/** A window's title without the key that opens it: `Bag (I)` with `KeyI` is `Bag`. */
export function buttonLabel(title: string, key: string): string {
  const end = `(${key.replace(/^(Key|Digit)/, '')})`;
  return title.endsWith(end) ? title.slice(0, -end.length).trimEnd() : title;
}

type Span = Pick<DOMRect, 'left' | 'right'>;
const across = (a: Span, b: Span): boolean => a.left < b.right && b.left < a.right;

/** Docks HUD elements and module windows over the game canvas. */
export class PanelHost {
  readonly root: HTMLElement;
  private readonly docks = new Map<PanelPosition, HTMLElement>();
  private readonly byKey = new Map<string, PanelHandle>();
  private readonly windows = new Map<string, PanelHandle>();
  /** The row of buttons for windows that have a key; undefined when the game wants none. */
  private readonly buttonRow: HTMLElement | undefined;
  private readonly buttons = new Map<HTMLElement, HTMLElement>();
  /** Open windows, oldest first. */
  private readonly opened = new Set<HTMLElement>();
  /** The window drawn over the others. */
  private front: HTMLElement | undefined;
  private readonly focus = new Map<HTMLElement, WindowFocus>();
  /** The windows. Asked instead of the class, which a game or module may change for its own style. */
  private readonly defs = new Map<HTMLElement, PanelDef>();
  private readonly cleanups: (() => void)[] = [];
  private readonly resized = new ResizeObserver(() => this.layout());
  private readonly status: HTMLElement | undefined;

  /** `status` is a line of text at the bottom of the page that docks must not cover. */
  constructor(container: HTMLElement, status?: HTMLElement, options: PanelHostOptions = {}) {
    this.status = status;
    if (document.getElementById(STYLE_ID) === null) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = CSS;
      document.head.append(style);
    }
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    this.root = document.createElement('div');
    this.root.className = 'tw-panels';
    container.append(this.root);
    container.style.setProperty('--tw-text-scale', String(options.uiTextScale ?? 1));
    const show = options.windowButtons ?? 'touch';
    if (show !== 'never') {
      this.buttonRow = document.createElement('div');
      this.buttonRow.className = 'tw-window-buttons';
      this.buttonRow.dataset.show = show;
      this.root.append(this.buttonRow);
      this.resized.observe(this.buttonRow);
    }
    this.resized.observe(this.root);
    if (status !== undefined) this.resized.observe(status);
  }

  private dock(position: PanelPosition): HTMLElement {
    let dock = this.docks.get(position);
    if (dock === undefined) {
      dock = document.createElement('div');
      dock.className = `tw-dock tw-dock-${position}`;
      this.root.append(dock);
      this.docks.set(position, dock);
    }
    return dock;
  }

  /** The HUD elements at the bottom of a bottom dock, up to its first window. */
  private hudOf(dock: HTMLElement | undefined): DOMRect[] {
    const boxes: DOMRect[] = [];
    for (const el of [...(dock?.children ?? [])].reverse()) {
      const box = el.getBoundingClientRect();
      if (box.height === 0) continue;
      if (el instanceof HTMLElement && this.defs.has(el)) break;
      boxes.push(box);
    }
    return boxes;
  }

  /**
   * Keeps the docks clear of each other. The bottom ones sit above the status line where it reaches them.
   * In a narrow page they meet, and the left one (the chat) then sits above the HUD elements at the
   * bottom of the right one (the hotbar) instead of over them. Windows end above the HUD elements
   * under them, inside the page, and scroll. The top ones start below the window buttons. The centre
   * may cover the chat, but not the hotbar: a window that would reach it moves up, then scrolls.
   */
  private layout(): void {
    const page = this.root.getBoundingClientRect();
    if (page.height === 0) return;
    const left = this.docks.get('bottom-left');
    const right = this.docks.get('bottom-right');
    const line = this.status?.getBoundingClientRect();
    // A page of its own may put the line elsewhere: only one in the lower half is in the way.
    const inTheWay = line !== undefined && line.height > 0 && line.top > page.top + page.height / 2 ? line : undefined;
    /** Puts a bottom dock above the boxes it would cover, `bottom` pixels up at least. */
    const lift = (dock: HTMLElement | undefined, boxes: readonly DOMRect[]): void => {
      if (dock === undefined) return;
      const box = dock.getBoundingClientRect();
      const tops = boxes.filter((b) => across(b, box)).map((b) => page.bottom - b.top + GAP);
      const bottom = Math.max(BOTTOM, ...tops);
      dock.style.bottom = `${bottom}px`;
      dock.style.maxHeight = `${Math.max(LEAST, page.height - bottom - TOP)}px`;
    };
    const status = inTheWay === undefined ? [] : [inTheWay];
    lift(right, status);
    lift(left, [...status, ...this.hudOf(right)]);

    const row = this.buttonRow?.getBoundingClientRect().height ?? 0;
    const top = row === 0 ? TOP : TOP + row + GAP;
    const hud = [...this.hudOf(left), ...this.hudOf(right)];
    for (const side of ['top-left', 'top-right'] as const) {
      const dock = this.docks.get(side);
      if (dock === undefined) continue;
      // The widest the dock can get, so that opening a window does not move the limit.
      const width = page.width * WIDEST;
      const box =
        side === 'top-left'
          ? { left: page.left, right: page.left + width }
          : { left: page.right - width, right: page.right };
      const floor = Math.min(page.bottom - BOTTOM, ...hud.filter((b) => across(b, box)).map((b) => b.top - GAP));
      dock.style.maxHeight = `${Math.max(LEAST, floor - page.top - top)}px`;
      dock.style.top = `${top}px`;
    }

    const center = this.docks.get('center');
    if (center === undefined) return;
    const middle = center.getBoundingClientRect();
    const under = this.hudOf(right).filter((b) => across(b, middle));
    const end = Math.min(page.height - CENTER, ...under.map((b) => b.top - GAP - page.top));
    center.style.maxHeight = `${Math.max(LEAST, end - CENTER)}px`;
    center.style.top = `${Math.min(page.height / 2, end - center.getBoundingClientRect().height / 2)}px`;
  }

  /** Draws a window over the others. */
  private bringToFront(outer: HTMLElement | undefined): void {
    if (this.front === outer) return;
    this.front?.removeAttribute('data-front');
    outer?.setAttribute('data-front', '');
    this.front = outer;
  }

  /** Shows or hides a window; one that is already shown keeps its place in the opening order. */
  private show(outer: HTMLElement, visible: boolean): void {
    const focus = this.focus.get(outer);
    const changes = outer.hidden === visible;
    if (changes && !visible) focus?.release();
    outer.hidden = !visible;
    if (!this.defs.has(outer)) return;
    if (changes && visible) focus?.take(this.defs.get(outer)?.quiet);
    this.buttons.get(outer)?.setAttribute('aria-pressed', String(visible));
    if (visible) this.opened.add(outer);
    else this.opened.delete(outer);
    if (changes) {
      if (visible) this.bringToFront(outer);
      else if (this.front === outer) this.bringToFront([...this.opened].at(-1));
    }
  }

  add(def: PanelDef): PanelHandle {
    const outer = document.createElement('div');
    outer.dataset.panel = def.id;
    let body = outer;
    if (def.hud === true) outer.className = 'tw-hud';
    else {
      outer.className = 'tw-window';
      const title = document.createElement('div');
      title.className = 'tw-window-title';
      const name = document.createElement('span');
      name.textContent = def.title;
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'x';
      close.title = 'Close';
      title.append(name, close);
      body = document.createElement('div');
      body.className = 'tw-window-body';
      outer.append(title, body);
      outer.setAttribute('role', 'dialog');
      outer.setAttribute('aria-label', def.title);
      this.defs.set(outer, def);
      this.show(outer, def.open === true);
      this.focus.set(outer, new WindowFocus(outer, body));
      close.addEventListener('click', () => this.show(outer, false));
    }
    this.dock(def.position ?? (def.hud === true ? 'top-left' : 'center')).append(outer);
    this.resized.observe(outer);
    const cleanup = def.mount(body);
    if (cleanup !== undefined) this.cleanups.push(cleanup);
    const handle: PanelHandle = {
      open: () => this.show(outer, true),
      close: () => this.show(outer, false),
      toggle: () => this.show(outer, outer.hidden !== false),
      get isOpen() {
        return !outer.hidden;
      },
      element: body,
    };
    if (def.hud !== true) {
      this.windows.set(def.id, handle);
      if (def.key !== undefined) {
        this.byKey.set(def.key, handle);
        this.addButton(def, def.key, outer, handle);
      }
    }
    return handle;
  }

  private addButton(def: PanelDef, key: string, outer: HTMLElement, handle: PanelHandle): void {
    if (this.buttonRow === undefined) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = buttonLabel(def.title, key);
    button.title = def.title;
    button.dataset.opens = def.id;
    button.setAttribute('aria-pressed', String(handle.isOpen));
    button.addEventListener('click', () => handle.toggle());
    this.buttons.set(outer, button);
    this.buttonRow.append(button);
  }

  /** Opens a window by its panel ID; false if there is none (a HUD element is no window). */
  open(id: string): boolean {
    const panel = this.windows.get(id);
    if (panel === undefined) return false;
    panel.open();
    // It may have been open already, behind another one.
    const outer = panel.element.closest<HTMLElement>('.tw-window');
    if (outer !== null) {
      this.bringToFront(outer);
      this.focus.get(outer)?.take();
    }
    return true;
  }

  /** Offers a key to the open windows that want keys (`PanelDef.onKey`), newest first; true if one took it. */
  offerKey(code: string): boolean {
    return [...this.opened].reverse().some((outer) => this.defs.get(outer)?.onKey?.(code) === true);
  }

  /** Toggles the panel bound to a key; true if there was one. */
  key(code: string): boolean {
    const panel = this.byKey.get(code);
    panel?.toggle();
    return panel !== undefined;
  }

  /** Closes the window that opened last, like its x; false if none is open. HUD elements stay. */
  closeNewest(): boolean {
    const newest = [...this.opened].at(-1);
    if (newest === undefined) return false;
    this.show(newest, false);
    return true;
  }

  destroy(): void {
    this.resized.disconnect();
    for (const f of this.focus.values()) f.destroy();
    for (const c of this.cleanups.splice(0)) c();
    this.root.remove();
  }
}
