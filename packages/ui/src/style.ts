/**
 * Default look of the UI kit. Games override the `--tw-ui-*` variables.
 * `--tw-ui-accent` (buttons, links) and `--tw-ui-danger` (delete buttons,
 * errors) are unset by default: white on a button needs a darker shade
 * than a link on the dark panel, and one value can't be both.
 */
export const UI_STYLE = `
.tw-ui {
  --tw-ui-bg: #1c1c2a;
  --tw-ui-fg: #e8e8f0;
  --tw-ui-radius: 6px;
  --tw-ui-font: 14px system-ui, sans-serif;
  position: absolute;
  inset: 0;
  /* Above the game's HUD and windows, which are in the page before a character is chosen. */
  z-index: 10;
  display: grid;
  grid-template-rows: minmax(0, 1fr);
  place-items: center;
  pointer-events: none;
  font: var(--tw-ui-font);
  color: var(--tw-ui-fg);
}
.tw-ui:empty { display: none; }
.tw-ui-panel {
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: min(280px, calc(100vw - 36px));
  max-width: calc(100vw - 36px);
  /* A page too short for it, as with a keyboard open, scrolls it. */
  max-height: calc(100% - 36px);
  overflow-y: auto;
  padding: 18px;
  background: var(--tw-ui-bg);
  border-radius: var(--tw-ui-radius);
  box-shadow: 0 4px 24px #0008;
}
.tw-ui-panel h1 { margin: 0 0 4px; font-size: 1.3em; }
.tw-ui-panel label { display: flex; flex-direction: column; gap: 4px; }
.tw-ui-panel input, .tw-ui-panel button { font: inherit; padding: 6px 10px; border-radius: 4px; }
/* Safari zooms the page in on a field with smaller text. */
@media (pointer: coarse) { .tw-ui-panel input { font-size: max(16px, 1em); } }
.tw-ui-panel button { border: 0; background: var(--tw-ui-accent, #4a68d8); color: #fff; cursor: pointer; }
.tw-ui-panel button:disabled { opacity: 0.5; cursor: default; }
.tw-ui-panel button.tw-ui-link { background: none; color: var(--tw-ui-accent, #6a8cff); padding: 0; }
.tw-ui-panel button.tw-ui-danger { background: var(--tw-ui-danger, #c93c3c); }
.tw-ui-panel > * { flex: none; }
.tw-ui-row { display: flex; gap: 8px; align-items: center; }
.tw-ui-row input { min-width: 0; }
.tw-ui-panel ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.tw-ui-panel li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.tw-ui-name { flex: 1; font-weight: 600; }
.tw-ui-error { margin: 0; color: var(--tw-ui-danger, #e05a5a); }
.tw-ui-notice { margin: 0; opacity: 0.8; }
`;
