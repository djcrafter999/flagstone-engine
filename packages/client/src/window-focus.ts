import { isTyping } from './modules.ts';

const CONTROLS = 'button, a[href], input, select, textarea, summary, [tabindex]';

/**
 * What tells a control apart from the others in its window after a redraw: the `data-*` attributes of the
 * control and of what it is in, its tag and its text. Numbers in the text may change ("Buy 10", "Buy 4").
 */
function nameOf(control: Element, body: Element): string {
  const parts = [control.tagName, control.tagName === 'BUTTON' ? (control.textContent ?? '').replace(/\d+/g, '#') : ''];
  for (let el: Element | null = control; el !== null && el !== body; el = el.parentElement)
    if (el instanceof HTMLElement) parts.push(JSON.stringify(Object.entries(el.dataset).sort()));
  return parts.join('\n');
}

const namesakes = (body: Element, name: string): HTMLElement[] =>
  [...body.querySelectorAll<HTMLElement>(CONTROLS)].filter((c) => nameOf(c, body) === name);

/** The control that had the focus last, and how to find it again. */
interface Held {
  control: Element;
  name: string;
  /** Its place among controls with the same name, and how many there were. */
  index: number;
  of: number;
}

/**
 * The keyboard focus of one window. An opened window takes the focus itself, not its first button, so
 * walking keys go on working and Enter presses nothing by accident. A redraw keeps the focus on the same
 * control, or on the window when that control is gone. Closing gives the focus back.
 */
export class WindowFocus {
  private readonly outer: HTMLElement;
  private readonly body: HTMLElement;
  private readonly redrawn = new MutationObserver(() => this.keep());
  private held: Held | undefined;
  private returnTo: HTMLElement | undefined;

  constructor(outer: HTMLElement, body: HTMLElement) {
    this.outer = outer;
    this.body = body;
    outer.tabIndex = -1;
    outer.addEventListener('focusin', (event) => {
      const control = event.target;
      // A button that was clicked with the mouse is not where the keyboard is.
      if (control instanceof HTMLElement && body.contains(control)) this.hold(control);
      else this.held = undefined;
    });
    outer.addEventListener('focusout', (event) => {
      const control = event.target;
      // Some browsers also say this for a control that a redraw removes; that one is still held.
      queueMicrotask(() => {
        if (control instanceof Element && control.isConnected && this.held?.control === control)
          if (document.activeElement !== control) this.held = undefined;
      });
    });
    this.redrawn.observe(body, { childList: true, subtree: true });
  }

  private hold(control: HTMLElement, byKeyboard = control.matches(':focus-visible')): void {
    const name = byKeyboard ? nameOf(control, this.body) : '';
    const same = byKeyboard ? namesakes(this.body, name) : [];
    this.held = { control, name, index: same.indexOf(control), of: same.length };
  }

  /** After a redraw: puts the focus back if the control that had it is gone. */
  private keep(): void {
    const held = this.held;
    if (held === undefined) return;
    if (held.control.isConnected) {
      if (held.of > 0 && held.control instanceof HTMLElement) this.hold(held.control, true);
      return;
    }
    this.held = undefined;
    const active = document.activeElement;
    if (this.outer.hidden || (active !== null && active !== document.body)) return;
    // With another number of namesakes nobody knows which one it was: rather the window than the wrong button.
    const same = held.of > 0 ? namesakes(this.body, held.name) : [];
    const again = same.length === held.of ? same[held.index] : undefined;
    again?.focus({ preventScroll: true });
    if (again !== undefined && document.activeElement === again) this.hold(again, true);
    else this.outer.focus({ preventScroll: true });
  }

  /** The window opened: takes the focus, unless the player is typing or (`quiet`) busy in another window. */
  take(quiet = false): void {
    const active = document.activeElement;
    if (!this.outer.isConnected || isTyping(active) || this.outer.contains(active)) return;
    const elsewhere = active instanceof HTMLElement && active !== document.body ? active : undefined;
    const inWindow = elsewhere?.closest<HTMLElement>('.tw-window') ?? undefined;
    if (quiet && inWindow !== undefined) return;
    // Not back to a button that was only clicked: Enter would press it.
    this.returnTo = elsewhere?.matches(':focus-visible') === true ? elsewhere : inWindow;
    this.outer.focus({ preventScroll: true });
  }

  /** Call before the window is hidden: gives the focus back to where it was, or to the game. */
  release(): void {
    const active = document.activeElement;
    const back = this.returnTo;
    this.returnTo = undefined;
    this.held = undefined;
    if (!(active instanceof HTMLElement) || !this.outer.contains(active)) return;
    active.blur();
    if (back?.isConnected === true && back.closest<HTMLElement>('.tw-window')?.hidden !== true)
      back.focus({ preventScroll: true });
  }

  destroy(): void {
    this.redrawn.disconnect();
  }
}
