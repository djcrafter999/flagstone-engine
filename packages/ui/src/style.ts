/** Default look of the UI kit. Games override the `--tw-ui-*` variables. */
export const UI_STYLE = `
.tw-ui {
  --tw-ui-bg: #1c1c2a;
  --tw-ui-fg: #e8e8f0;
  --tw-ui-accent: #6a8cff;
  --tw-ui-danger: #e05a5a;
  --tw-ui-radius: 6px;
  --tw-ui-font: 14px system-ui, sans-serif;
  position: absolute;
  inset: 0;
  display: grid;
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
  min-width: 280px;
  padding: 18px;
  background: var(--tw-ui-bg);
  border-radius: var(--tw-ui-radius);
  box-shadow: 0 4px 24px #0008;
}
.tw-ui-panel h1 { margin: 0 0 4px; font-size: 1.3em; }
.tw-ui-panel label { display: flex; flex-direction: column; gap: 4px; }
.tw-ui-panel input, .tw-ui-panel button { font: inherit; padding: 6px 10px; border-radius: 4px; }
.tw-ui-panel button { border: 0; background: var(--tw-ui-accent); color: #fff; cursor: pointer; }
.tw-ui-panel button:disabled { opacity: 0.5; cursor: default; }
.tw-ui-panel button.tw-ui-link { background: none; color: var(--tw-ui-accent); padding: 0; }
.tw-ui-panel button.tw-ui-danger { background: var(--tw-ui-danger); }
.tw-ui-row { display: flex; gap: 8px; align-items: center; }
.tw-ui-panel ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.tw-ui-panel li { display: flex; gap: 8px; align-items: center; }
.tw-ui-name { flex: 1; font-weight: 600; }
.tw-ui-error { margin: 0; color: var(--tw-ui-danger); }
.tw-ui-notice { margin: 0; opacity: 0.8; }
`;
