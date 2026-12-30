import { type ClientContent, type ServerMessage, WorldMirror } from '@flagstone-engine/protocol';
import { type IntentResult, type ModuleConfig, type ModuleDef, resolveModules } from '@flagstone-engine/sim';
import { type ComputedEffects, collectEffects, type EffectFrame, type EffectLayerDef } from './effects.ts';
import {
  type ClientContext,
  type ClientModule,
  type ClientModuleApis,
  type Decoration,
  type EntityView,
  entityView,
  type PanelHandle,
} from './modules.ts';
import { type ClientMapInfo, mapInfo, TilePropertyIndex } from './world-view.ts';

/** What a headless client starts with. */
export interface HeadlessOptions {
  readonly content: ClientContent;
  /** The game config's `modules` list (client parts). */
  readonly modules: readonly unknown[];
  /** Set up only these modules (and what they depend on); default all. */
  readonly only?: readonly string[];
  readonly log?: (line: string) => void;
  /** What `ctx.reducedMotion()` answers (default false). */
  readonly reducedMotion?: boolean;
}

/**
 * Client module parts without a page: no DOM, no socket,
 * no renderer. Server messages go in through `receive`; effect layers come
 * out of `effects`. Module tests and `flagstone map render --effects` use
 * it; panels, key bindings and icons are inert.
 */
export interface HeadlessClient {
  readonly mirror: WorldMirror;
  /** IDs of the modules that were set up. */
  readonly modules: readonly string[];
  use<K extends keyof ClientModuleApis>(id: K): ClientModuleApis[K];
  /** Applies a server message as the page would (mirror, events, map listeners, clock). */
  receive(message: ServerMessage): void;
  /** Sets the server time `ctx.clock()` returns. */
  setClock(serverMs: number): void;
  /** Runs `onFrame` handlers. */
  frame(nowMs: number): void;
  /** Runs the effect layers for a frame. `ambient` and `serverMs` are filled in. */
  effects(frame: Omit<EffectFrame, 'ambient' | 'serverMs'>): ComputedEffects;
  /** Decorations the modules give an entity. */
  decorate(id: number): Decoration[];
  /** Intents and commands the modules sent (answered with ok). */
  readonly sent: { readonly kind: 'intent' | 'command'; readonly name: string; readonly data: unknown }[];
}

const noDom = (): never => {
  throw new Error('A headless client has no DOM.');
};

/**
 * Makes a client without a page and sets up the modules' browser parts in it. Panels, key bindings
 * and icons are inert.
 */
export function headlessClient(options: HeadlessOptions): HeadlessClient {
  const { content } = options;
  const mirror = new WorldMirror();
  const apis = new Map<string, unknown>();
  const layers: EffectLayerDef[] = [];
  const frameHandlers: ((now: number) => void)[] = [];
  const mapListeners: ((map: ClientMapInfo) => void)[] = [];
  const anyListeners: ((name: string, data: unknown) => void)[] = [];
  const listeners = new Map<string, ((data: unknown) => void)[]>();
  const decorators: ((e: EntityView) => Decoration | undefined)[] = [];
  const sent: { kind: 'intent' | 'command'; name: string; data: unknown }[] = [];
  const tileProps = new TilePropertyIndex(mirror, () => content);
  let clock = 0;
  let instance = '';
  const log = options.log ?? (() => {});

  const { modules, problems } = resolveModules<ClientModule>(
    options.modules,
    'flagstone:client-module',
    'flagstone.config.ts',
  );
  for (const p of problems) log(`${p.code} ${p.path}: ${p.message}`);
  const wanted = new Set<string>();
  const want = (id: string): void => {
    if (wanted.has(id)) return;
    const m = modules.find((x) => x.def.id === id);
    if (m === undefined) return;
    wanted.add(id);
    for (const dep of m.def.dependsOn) want(dep);
  };
  for (const id of options.only ?? modules.map((m) => m.def.id)) want(id);

  const use = <K extends keyof ClientModuleApis>(id: K): ClientModuleApis[K] => {
    if (!apis.has(id)) throw new Error(`Module '${String(id)}' is not set up in this headless client.`);
    // Registered under this ID by the module that declared this API type.
    return apis.get(id) as ClientModuleApis[K];
  };
  const inertPanel: PanelHandle = {
    open() {},
    close() {},
    toggle() {},
    isOpen: false,
    get element(): HTMLElement {
      return noDom();
    },
  };

  for (const m of modules) {
    if (!wanted.has(m.def.id)) continue;
    const def = m.def;
    const declared = new Set([...def.dependsOn, ...def.optionalDependsOn]);
    const ctx: ClientContext<ModuleDef> = {
      module: def,
      config: m.config as ModuleConfig<ModuleDef>,
      has: (id) => apis.has(id),
      use: <K extends keyof ClientModuleApis>(id: K): ClientModuleApis[K] => {
        if (!declared.has(id)) throw new Error(`Module '${def.id}' uses '${id}' without declaring it.`);
        return use(id);
      },
      content: (type) => {
        const schema = def.contentTypes?.[type];
        const out = new Map<string, unknown>();
        if (schema === undefined) return out;
        for (const [id, value] of Object.entries(content.content[type] ?? {})) {
          const parsed = schema.safeParse(value);
          if (parsed.success) out.set(id, parsed.data);
        }
        return out;
      },
      self: () => mirror.self,
      entity: (id) => {
        const raw = mirror.entities.get(id);
        return raw === undefined ? undefined : entityView(id, raw);
      },
      entities: () => [...mirror.entities].map(([id, raw]) => entityView(id, raw)),
      send: (intent, data) => {
        sent.push({ kind: 'intent', name: intent.name, data });
        return Promise.resolve<IntentResult>({ ok: true });
      },
      command: (line) => {
        sent.push({ kind: 'command', name: line, data: null });
        return Promise.resolve({ ok: true, output: '' });
      },
      on: (event, listener) => {
        const list = listeners.get(event.name) ?? [];
        list.push((data) => {
          const parsed = event.schema.safeParse(data);
          if (parsed.success) listener(parsed.data);
        });
        listeners.set(event.name, list);
      },
      panel: () => inertPanel,
      openPanel: () => false,
      bind: () => {},
      pointerTile: () => null,
      markTiles: () => {},
      decorate: (d) => decorators.push(d),
      mapText: content.mapText,
      floatText: () => {},
      onEntityClick: () => {},
      onTileClick: () => {},
      canStep: () => {},
      holdWalking: () => () => {},
      onFrame: (h) => frameHandlers.push(h),
      effect: (layer) => layers.push(layer),
      map: () => mapInfo(mirror, instance),
      onMapEnter: (h) => mapListeners.push(h),
      onAnyEvent: (h) => anyListeners.push(h),
      clock: () => clock,
      tilesWith: (key) => tileProps.tilesWith(key),
      where: (id) => entityView(id, mirror.entities.get(id) ?? {}).position,
      log: (line) => log(`[${def.id}] ${line}`),
      reducedMotion: () => options.reducedMotion ?? false,
      icon: noDom,
    };
    apis.set(def.id, m.part === undefined ? undefined : m.part.setup(ctx));
  }

  const mapChanged = (): void => {
    const info = mapInfo(mirror, instance);
    if (info !== null) for (const h of mapListeners) h(info);
  };

  return {
    mirror,
    modules: [...apis.keys()],
    use,
    receive(message) {
      mirror.apply(message);
      if (message.t === 'enter') {
        instance = message.instance;
        clock = Math.max(clock, (message.tick * 1000) / content.tickRate);
        mapChanged();
      } else if (message.t === 'delta') clock = Math.max(clock, (message.tick * 1000) / content.tickRate);
      else if (message.t === 'mapProperties') mapChanged();
      else if (message.t === 'event') {
        for (const l of listeners.get(message.name) ?? []) l(message.data);
        for (const l of anyListeners) l(message.name, message.data);
      }
    },
    setClock(ms) {
      clock = ms;
    },
    frame(nowMs) {
      for (const h of frameHandlers) h(nowMs);
    },
    effects(frame) {
      return collectEffects(layers, { ...frame, serverMs: clock });
    },
    decorate(id) {
      const raw = mirror.entities.get(id);
      if (raw === undefined) return [];
      const view = entityView(id, raw);
      return decorators.map((d) => d(view)).filter((d): d is Decoration => d !== undefined);
    },
    sent,
  };
}
