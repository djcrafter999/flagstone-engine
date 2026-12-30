/**
 * The deterministic simulation core. Pure logic, no I/O.
 */

export {
  Blocker,
  CORE_COMPONENTS,
  type ComponentDef,
  ComponentRegistry,
  type ComponentValue,
  type Direction,
  DirectionSchema,
  defineComponent,
  type FloorPoint,
  FloorPointSchema,
  Movement,
  Name,
  PlayerControlled,
  type Point,
  PointSchema,
  Position,
  Sprite,
  type Step,
  StepSchema,
  type Sync,
  Transient,
  Unsaved,
} from './components.ts';
export { type EntityPresence, EntityStore, type StoreChanges } from './entities.ts';
export { defineEvent, type EmittedEvent, EventBus, type EventDef } from './events.ts';
export { DIRECTION_OFFSETS, TileGrid } from './grid.ts';
export { canonicalJson, hashString } from './hash.ts';
export {
  type InstanceTickResult,
  instanceKeyOf,
  MapInstance,
  TileChangedEvent,
  type TileOverrideChange,
  type TransferRequest,
  type TransferTarget,
} from './instance.ts';
export {
  defineIntent,
  type GuardFailure,
  type IntentCheck,
  type IntentDef,
  type IntentHandler,
  type IntentOutcome,
  IntentRegistry,
  type IntentResult,
  OK,
  type QueuedIntent,
  reject,
} from './intents.ts';
export { hasLineOfSight, lineBetween } from './los.ts';
export {
  type ContentCheckContext,
  defineModule,
  isModuleDef,
  MODULE_ID,
  type ModuleAccess,
  type ModuleApis,
  type ModuleConfig,
  type ModuleDef,
  type ModulePartLike,
  type ModuleSpec,
  moduleValidateOptions,
  type ResolvedModule,
  type ResolveModulesResult,
  resolveModules,
} from './module.ts';
export {
  FaceIntent,
  FloorChangedEvent,
  MoveBlockedEvent,
  MovedEvent,
  MoveToIntent,
  pathOn,
  StepIntent,
  StopIntent,
  TriggerEnteredEvent,
} from './movement.ts';
export { findPath, PATH_BUDGET, type PathOptions, type PathPoint } from './path.ts';
export { Rng } from './rng.ts';
export { type ScheduledTask, Scheduler } from './scheduler.ts';
export {
  type AnyScriptDef,
  defineScript,
  isScriptDef,
  type ScriptContext,
  type ScriptDef,
  ScriptRegistry,
} from './scripts.ts';
export { INDEX_CHUNK, SpatialIndex } from './spatial.ts';
export { type SpawnCharacterOptions, spawnCharacter } from './spawn.ts';
export { defineSystem, orderSystems, type SystemDef } from './systems.ts';
export {
  createWorld,
  INSTANCE_KEY,
  InstanceManager,
  type InstancePolicy,
  type InstanceRequest,
  type Transfer,
  TransferFailedEvent,
  World,
  type WorldOptions,
  type WorldTickResult,
} from './world.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/sim';
