import type { PanelDef, PanelHandle, PanelPosition } from './modules.ts';

const STYLE_ID = 'tw-panels-style';
const CSS = `
.tw-panels { position: absolute; inset: 0; pointer-events: none; font: 12px/1.4 system-ui, sans-serif; color: #eee; }
.tw-dock { position: absolute; display: flex; flex-direction: column; gap: 6px; max-width: 45%; }
.tw-dock-top-left { top: 8px; left: 8px; }
.tw-dock-top-right { top: 8px; right: 8px; align-items: flex-end; }
.tw-dock-bottom-left { bottom: 28px; left: 8px; }
.tw-dock-bottom-right { bottom: 28px; right: 8px; align-items: flex-end; }
.tw-dock-center { top: 50%; left: 50%; transform: translate(-50%, -50%); align-items: center; z-index: 1; }
.tw-hud, .tw-window { pointer-events: auto; }
.tw-window { background: rgba(20, 22, 30, 0.92); border: 1px solid #556; border-radius: 6px; min-width: 160px; }
.tw-window-title { display: flex; justify-content: space-between; gap: 8px; padding: 3px 8px; background: #2c3040; border-radius: 6px 6px 0 0; font-weight: 600; }
.tw-window-title button { background: none; border: none; color: #aab; cursor: pointer; font: inherit; padding: 0; }
.tw-window-body { padding: 6px 8px; }
.tw-window[hidden], .tw-hud[hidden] { display: none; }
`;

/** Docks HUD elements and module windows over the game canvas. */
export class PanelHost {
  readonly root: HTMLElement;
  private readonly docks = new Map<PanelPosition, HTMLElement>();
  private readonly byKey = new Map<string, PanelHandle>();
  private readonly cleanups: (() => void)[] = [];

  constructor(container: HTMLElement) {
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
      outer.hidden = def.open !== true;
      close.addEventListener('click', () => {
        outer.hidden = true;
      });
    }
    this.dock(def.position ?? (def.hud === true ? 'top-left' : 'center')).append(outer);
    const cleanup = def.mount(body);
    if (cleanup !== undefined) this.cleanups.push(cleanup);
    const handle: PanelHandle = {
      open: () => {
        outer.hidden = false;
      },
      close: () => {
        outer.hidden = true;
      },
      toggle: () => {
        outer.hidden = !outer.hidden;
      },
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

  destroy(): void {
    for (const c of this.cleanups.splice(0)) c();
    this.root.remove();
  }
}
