/** The editor's look: a tool bar, the map view and a side panel. */
export const EDITOR_STYLE = `
.tw-ed { position: fixed; inset: 0; display: grid; grid-template-rows: auto 1fr auto; grid-template-columns: 1fr 360px;
  font: 13px system-ui, sans-serif; color: #e8e8f0; background: #101018; }
.tw-ed button, .tw-ed select, .tw-ed input, .tw-ed textarea { font: inherit; color: inherit; background: #262636;
  border: 1px solid #3a3a52; border-radius: 4px; padding: 3px 6px; }
.tw-ed button { cursor: pointer; }
.tw-ed button:disabled { opacity: 0.45; cursor: default; }
.tw-ed button.tw-ed-on { background: #4a5cff; border-color: #6a7cff; }
.tw-ed button.tw-ed-danger { background: #6a2a2a; }
.tw-ed textarea { width: 100%; box-sizing: border-box; font-family: monospace; }
.tw-ed-bar { grid-column: 1 / 3; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 6px 8px;
  background: #1a1a28; border-bottom: 1px solid #2a2a3e; }
.tw-ed-bar .tw-ed-group { display: flex; gap: 3px; align-items: center; padding-right: 8px; border-right: 1px solid #2a2a3e; }
.tw-ed-view { position: relative; overflow: hidden; }
.tw-ed-view canvas { display: block; image-rendering: pixelated; }
.tw-ed-side { overflow: auto; background: #161622; border-left: 1px solid #2a2a3e; display: flex; flex-direction: column; }
.tw-ed-tabs { display: flex; gap: 2px; padding: 6px; position: sticky; top: 0; background: #161622; z-index: 1; }
.tw-ed-tabs button { flex: 1; }
.tw-ed-panel { padding: 8px; display: flex; flex-direction: column; gap: 8px; }
.tw-ed-panel h3 { margin: 6px 0 0; font-size: 12px; text-transform: uppercase; opacity: 0.7; }
.tw-ed-status { grid-column: 1 / 3; padding: 4px 8px; background: #1a1a28; border-top: 1px solid #2a2a3e;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 12px; }
.tw-ed-status .tw-ed-msg { flex: 1; overflow: hidden; text-overflow: ellipsis; }
.tw-ed-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.tw-ed-fields { display: flex; flex-direction: column; gap: 6px; padding-left: 6px; border-left: 2px solid #2a2a3e; }
.tw-ed-field { display: flex; flex-direction: column; gap: 3px; }
.tw-ed-field > .tw-ed-label { display: flex; gap: 6px; align-items: center; font-weight: 600; }
.tw-ed-required::after { content: ' *'; color: #ff8a8a; }
.tw-ed-help { opacity: 0.6; font-size: 12px; }
.tw-ed-small { padding: 1px 6px !important; font-size: 12px !important; }
.tw-ed-array { display: flex; flex-direction: column; gap: 4px; }
.tw-ed-item { display: flex; flex-direction: column; gap: 3px; padding: 4px; background: #1d1d2c; border-radius: 4px; }
.tw-ed-item.tw-ed-row { flex-direction: row; }
.tw-ed-item-bar { display: flex; gap: 4px; align-items: center; opacity: 0.8; }
.tw-ed-const { opacity: 0.8; }
.tw-ed-bad { border-color: #e05a5a !important; }
.tw-ed-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 1px; max-height: 260px; overflow: auto; }
.tw-ed-list li { padding: 3px 6px; border-radius: 3px; cursor: pointer; display: flex; gap: 6px; }
.tw-ed-list li:hover { background: #262636; }
.tw-ed-list li.tw-ed-sel { background: #34408a; }
.tw-ed-list .tw-ed-dim { opacity: 0.55; margin-left: auto; font-size: 12px; }
.tw-ed-sheet { position: relative; image-rendering: pixelated; background-repeat: no-repeat; cursor: crosshair;
  outline: 1px solid #3a3a52; user-select: none; }
.tw-ed-sheet .tw-ed-pick { position: absolute; outline: 2px solid #ffd166; pointer-events: none; }
.tw-ed-sheet .tw-ed-blocked { position: absolute; background: #ff303055; pointer-events: none; }
.tw-ed-swatch { image-rendering: pixelated; background-repeat: no-repeat; outline: 1px solid #3a3a52; display: inline-block; }
.tw-ed-problem { padding: 4px 6px; border-radius: 3px; cursor: pointer; border-left: 3px solid #e05a5a; background: #1d1d2c; }
.tw-ed-problem.tw-ed-warning { border-left-color: #ffd166; }
.tw-ed-problem:hover { background: #262636; }
.tw-ed-problem small { display: block; opacity: 0.7; }
.tw-ed-refused { color: #ff8a8a; }
.tw-ed-login { display: flex; flex-direction: column; gap: 8px; max-width: 280px; margin: 60px auto; font-family: sans-serif; color: #ddd; }
`;
