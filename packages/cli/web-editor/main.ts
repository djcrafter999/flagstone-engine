// Browser entry of the live editor that `flagstone dev` serves at
// /editor/ (06-editor.md). Lives in the cli package next to the game's
// entry (decision 0012), which may depend on the editor and the renderer.
import { startEditor } from '@flagstone-engine/editor';
import { PixiRenderer } from '@flagstone-engine/renderer-pixi';

const container = document.querySelector<HTMLDivElement>('#app');
if (container === null) throw new Error('Missing #app element.');
void startEditor({ container, renderer: new PixiRenderer() });
