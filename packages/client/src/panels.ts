import type { PanelDef, PanelHandle, PanelPosition } from './modules.ts';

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

const CSS = `
.tw-panels { position: absolute; inset: 0; pointer-events: none; font: 12px/1.4 system-ui, sans-serif; color: #eee; }
.tw-dock { position: absolute; display: flex; flex-direction: column; gap: 6px; max-width: ${WIDEST * 100}%; }
.tw-dock > * { flex: none; }
.tw-dock-top-left { top: 8px; left: 8px; }
.tw-dock-top-right { top: 8px; right: 8px; align-items: flex-end; }
.tw-dock-bottom-left { bottom: 28px; left: 8px; }
.tw-dock-bottom-right { bottom: 28px; right: 8px; align-items: flex-end; }
.tw-dock-center { top: 50%; left: 50%; transform: translate(-50%, -50%); align-items: center; z-index: 1; max-height: calc(100% - 64px); }
.tw-hud, .tw-window { pointer-events: auto; }
.tw-window { background: rgba(20, 22, 30, 0.92); border: 1px solid #556; border-radius: 6px; min-width: 160px; }
.tw-dock > .tw-window { flex: 0 1 auto; min-height: 60px; display: flex; flex-direction: column; }
.tw-window-title { flex: none; display: flex; justify-content: space-between; gap: 8px; padding: 3px 8px; background: #2c3040; border-radius: 6px 6px 0 0; font-weight: 600; }
.tw-window-title button { background: none; border: none; color: #aab; cursor: pointer; font: inherit; padding: 0; }
.tw-window-body { padding: 6px 8px; min-height: 0; overflow-y: auto; }
.tw-dock > .tw-window[hidden], .tw-hud[hidden] { display: none; }
`;

type Span = Pick<DOMRect, 'left' | 'right'>;
const across = (a: Span, b: Span): boolean => a.left < b.right && b.left < a.right;

/** Docks HUD elements and module windows over the game canvas. */
export class PanelHost {
  readonly root: HTMLElement;
  private readonly docks = new Map<PanelPosition, HTMLElement>();
  private readonly byKey = new Map<string, PanelHandle>();
  /** Open windows, oldest first. */
  private readonly opened = new Set<HTMLElement>();
  private readonly cleanups: (() => void)[] = [];
  private readonly resized = new ResizeObserver(() => this.layout());
  private readonly status: HTMLElement | undefined;

  /** `status` is a line of text at the bottom of the page that docks must not cover. */
  constructor(container: HTMLElement, status?: HTMLElement) {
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
      if (el.className !== 'tw-hud') break;
      boxes.push(box);
    }
    return boxes;
  }

  /**
   * Keeps the docks clear of each other. The bottom ones sit above the status line where it reaches them.
   * In a narrow page they meet, and the left one (the chat) then sits above the HUD elements at the
   * bottom of the right one (the hotbar) instead of over them. Windows end above the HUD elements
   * under them, inside the page, and scroll.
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
      dock.style.maxHeight = `${Math.max(LEAST, floor - page.top - TOP)}px`;
    }
  }

  /** Shows or hides a window; one that is already shown keeps its place in the opening order. */
  private show(outer: HTMLElement, visible: boolean): void {
    outer.hidden = !visible;
    if (outer.className !== 'tw-window') return;
    if (visible) this.opened.add(outer);
    else this.opened.delete(outer);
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
      this.show(outer, def.open === true);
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
    if (def.key !== undefined && def.hud !== true) this.byKey.set(def.key, handle);
    return handle;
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
    for (const c of this.cleanups.splice(0)) c();
    this.root.remove();
  }
}
