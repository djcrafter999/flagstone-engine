/**
 * Browser runtime: connection, state mirror, input, camera and the Renderer
 * interface.
 */

export {
  type ClientState,
  FRAME_WINDOW,
  type FrameStats,
  frameStatsOf,
  GameClient,
  type LobbyListener,
  type StartClientOptions,
  startClient,
} from './client.ts';
export {
  type ComputedEffects,
  collectEffects,
  type EffectBlend,
  type EffectCircle,
  type EffectColor,
  type EffectFrame,
  type EffectItem,
  type EffectLayerDef,
  type EffectLight,
  type EffectLine,
  type EffectRect,
  type EffectSprite,
  falloff,
  hash01,
  type LightOutput,
  mixColor,
  multiplyColor,
  NO_EFFECTS,
  parseColor,
  seedOf,
  type ViewTransform,
  viewBounds,
} from './effects.ts';
export { type RasterFrame, type RasterOptions, type RgbaImage, rasterizeEffects } from './effects-raster.ts';
export { type HeadlessClient, type HeadlessOptions, headlessClient } from './headless.ts';
export {
  type ClientContext,
  type ClientModule,
  type ClientModuleApis,
  type Decoration,
  defineClient,
  type EntityView,
  entityView,
  isTyping,
  mergeDecorations,
  type PanelDef,
  type PanelHandle,
  type PanelPosition,
} from './modules.ts';
export { PanelHost, type PanelHostOptions, textSize } from './panels.ts';
export {
  type AnimationDef,
  anchorPixels,
  directionForKey,
  drawnTop,
  fitZoom,
  frameAt,
  highestVisibleFloor,
  interpolate,
  pickAnimation,
  type StepTiming,
  shouldSendStep,
  snapToDevice,
  stepLeadMs,
  type TilesetInfo,
  tileFrameAt,
  tileTable,
} from './presentation.ts';
export type {
  FloatingText,
  MapText,
  Marker,
  Renderer,
  RendererChunk,
  RendererSpriteSheet,
  RendererTileDef,
  RendererTileset,
  RenderPass,
  SpriteState,
} from './renderer.ts';
export type { WalkHoldOptions } from './walk-keys.ts';
export { type ClientMapInfo, mapInfo, TilePropertyIndex, type TileWithProperty } from './world-view.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/client';
