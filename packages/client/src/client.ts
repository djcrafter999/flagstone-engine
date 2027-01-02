import {
  CHUNK_SIZE,
  type CharacterSummary,
  type ClientContent,
  ClientContentSchema,
  type ClientMessage,
  type Codec,
  type CodecName,
  clientCodec,
  type MessageOf,
  PROTOCOL_VERSION,
  type ServerMessage,
  WorldMirror,
} from '@flagstone-engine/protocol';
import {
  type ComponentValue,
  DIRECTION_OFFSETS,
  type Direction,
  findPath,
  type IntentResult,
  type ModuleConfig,
  type ModuleDef,
  Movement,
  Name,
  Position,
  resolveModules,
  Sprite,
} from '@flagstone-engine/sim';
import { collectEffects, type EffectLayerDef, viewBounds } from './effects.ts';
import {
  type ClientContext,
  type ClientModule,
  type ClientModuleApis,
  type Decoration,
  type EntityView,
  entityView,
  isTyping,
  mergeDecorations,
} from './modules.ts';
import { PanelHost } from './panels.ts';
import { MovePredictor, type TilePoint } from './prediction.ts';
import {
  directionForKey,
  fitZoom,
  frameAt,
  highestVisibleFloor,
  interpolate,
  pickAnimation,
  shouldSendStep,
  stepLeadMs,
  tileTable,
} from './presentation.ts';
import type { Renderer } from './renderer.ts';
import { ServerClock } from './server-clock.ts';
import { WalkKeys } from './walk-keys.ts';
import { type ClientMapInfo, mapInfo, TilePropertyIndex } from './world-view.ts';

/** What the browser client starts with. */
export interface StartClientOptions {
  /** Element that receives the canvas and status line. */
  readonly container: HTMLElement;
  readonly renderer: Renderer;
  /** Session token from the auth endpoints. */
  readonly token: string;
  /**
   * The character to play: selected if the account has it, else created.
   * Without it the client stops in the lobby and reports to `lobby`.
   */
  readonly character?: string;
  /** Callbacks for a character screen (the `ui` package). */
  readonly lobby?: LobbyListener;
  /** Server origin; defaults to the page's. */
  readonly serverUrl?: string;
  /** The game config's `modules` list; their client parts are set up. */
  readonly modules?: readonly unknown[];
  /** Shows frame times in a corner. Default: when the page URL has `?stats`. */
  readonly stats?: boolean;
  /** Wire codec. Default: binary, or JSON when the page URL has `?codec=json` (for reading frames in devtools). */
  readonly codec?: CodecName;
}

/** Frame CPU times of the last {@link FRAME_WINDOW} drawn frames (`GameClient.frameStats`). */
export interface FrameStats {
  readonly frames: number;
  readonly averageMs: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

/** How many recent frames `frameStats` covers. */
export const FRAME_WINDOW = 300;

/** Statistics of frame times (ms). */
export function frameStatsOf(times: readonly number[]): FrameStats {
  if (times.length === 0) return { frames: 0, averageMs: 0, p95Ms: 0, maxMs: 0 };
  const sorted = [...times].sort((a, b) => a - b);
  const round = (n: number): number => Math.round(n * 100) / 100;
  return {
    frames: sorted.length,
    averageMs: round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
    p95Ms: round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0),
    maxMs: round(sorted[sorted.length - 1] ?? 0),
  };
}

/** What the page shows about the client, also mirrored to `data-*` attributes on the container for tests. */
export type ClientState = 'loading' | 'connecting' | 'lobby' | 'playing' | 'closed';

/** What a character screen hears from the client. */
export interface LobbyListener {
  /** In the lobby: the account and its characters (after `welcome` and every create or delete). */
  characters?(account: { name: string; role: string }, characters: readonly CharacterSummary[]): void;
  /** A refused create, select or delete: `bad_name`, `name_taken`, `too_many_characters`, ... */
  error?(code: string, message: string): void;
  /** A character was entered. */
  playing?(): void;
  /** The server ended the session for good: `bad_token`, `banned`, `kicked`, ... */
  closed?(code: string, message: string): void;
}

interface StepTile extends TilePoint {
  readonly floor: number;
}

interface StepSeen {
  readonly key: string;
  readonly at: number;
}

/**
 * The browser runtime: connects with a session token, mirrors the world, draws it
 * through the Renderer, and turns WASD/arrows and clicks into intents.
 */
/** The keys that press a focused button or link. */
const PRESS_KEYS: ReadonlySet<string> = new Set(['Enter', 'NumpadEnter', 'Space']);
/** The keys that move the keyboard focus; with Shift, Tab goes back. */
const TAB_KEYS: ReadonlySet<string> = new Set(['Tab', 'ShiftLeft', 'ShiftRight']);

/** The button or link that an event is on, if any. */
function pressable(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest('button, a[href], [role="button"], summary') : null;
}

/** How often held keys are checked between frames and messages. */
const KEY_PUMP_MS = 20;
/** How many recent intent round trips set how early held keys send. */
const ROUND_TRIP_SAMPLES = 5;

/**
 * The running browser client: connection, world state, input, camera and module parts. Made by
 * `startClient`.
 */
export class GameClient {
  readonly mirror = new WorldMirror();
  state: ClientState = 'loading';
  private ws: WebSocket | null = null;
  private codecName: CodecName = 'bin';
  /** A new codec per connection: the binary codec remembers keys. */
  private codec: Codec<ClientMessage, ServerMessage> = clientCodec('bin');
  private content: ClientContent | null = null;
  private readonly renderer: Renderer;
  private readonly container: HTMLElement;
  private readonly status: HTMLElement;
  private readonly walkKeys = new WalkKeys();
  private readonly steps = new Map<number, StepSeen>();
  private readonly drawn = new Set<number>();
  private seq = 0;
  private awaiting: number | null = null;
  /** When each intent without an answer yet was sent, by seq, to measure the round trip to its ack. */
  private readonly sentAt = new Map<number, number>();
  /** When the last answer came. */
  private answeredAt = 0;
  /** The last intent, if a held or tapped key sent it as a step. */
  private keyStep: number | null = null;
  /** The last few intent round trips (ms); held keys send early enough to cover the slowest. */
  private readonly roundTrips: number[] = [];
  private frameHandle = 0;
  private keyTimer: ReturnType<typeof setInterval> | undefined;
  private tileVersion = -1;
  /** The last step sent was queued behind a step in progress by a held key. */
  private queuedByKey = false;
  /** Set by `enter`: the renderer needs the new map's tile table. */
  private newMap = true;
  /** Chunks the renderer holds, by `floor/cx/cy`, with the hash drawn. */
  private readonly drawnChunks = new Map<string, string>();
  /** The player's floor and the highest floor drawn, as of the last frame. */
  private floor = 0;
  private highestFloor = 0;
  /** Global tile IDs of the current map that block movement. */
  private blocking = new Set<number>();
  /** `moveCost` of the current map's global tile IDs that have one other than 1. */
  private moveCosts = new Map<number, number>();
  /** The local player's steps drawn before the server confirms them. */
  private readonly predictor = new MovePredictor();
  private character = '';
  private lobby: LobbyListener = {};
  private account: { name: string; role: string } = { name: '', role: 'player' };
  private created = false;
  private token = '';
  private wsUrl: URL | null = null;
  /** Set by `kick` or a fatal error: the server does not want this client back. */
  private kicked = false;
  /** The server said that it stops (an update, a restart): the client waits for it. */
  private restarting = false;
  /** Where the content came from and its text, to see whether a restarted server has another. */
  private contentUrl: URL | null = null;
  private contentText = '';
  /** The character chosen last, chosen again when a new connection starts without one in the world. */
  private selected: number | null = null;
  private characters: readonly CharacterSummary[] = [];
  private retries = 0;
  private stopped = false;
  private rendererReady = false;
  private panels: PanelHost | null = null;
  private readonly moduleApis = new Map<string, unknown>();
  private readonly decorators: ((e: EntityView) => Decoration | undefined)[] = [];
  /** Entity click handlers, highest priority first (ties: in the order added). */
  private readonly clickHandlers: { handler: (id: number) => boolean; priority: number }[] = [];
  private readonly tileClickHandlers: ((
    tile: { x: number; y: number; floor: number },
    button: 'primary' | 'secondary',
  ) => boolean)[] = [];
  /** `ctx.canStep` rules: each must allow a step before it is sent and drawn. */
  private readonly stepRules: ((from: StepTile, to: StepTile) => boolean)[] = [];
  private readonly frameHandlers: ((now: number) => void)[] = [];
  private readonly effectLayers: EffectLayerDef[] = [];
  private readonly mapListeners: ((map: ClientMapInfo) => void)[] = [];
  private readonly anyEventListeners: ((name: string, data: unknown) => void)[] = [];
  private readonly tileProps = new TilePropertyIndex(this.mirror, () => this.content);
  private readonly frameTimes: number[] = [];
  private frameCursor = 0;
  private readonly serverClock = new ServerClock();
  private instanceKey = '';
  /** Where each drawn entity was drawn in the last frame (between tiles while stepping). */
  private readonly drawnAt = new Map<number, { x: number; y: number; floor: number }>();
  private readonly eventListeners = new Map<string, ((data: unknown) => void)[]>();
  private readonly bindings = new Map<string, (() => void)[]>();
  /** The keys that open and close a panel. */
  private readonly panelKeys = new Set<string>();
  private readonly releases = new Map<string, (() => void)[]>();
  /** The mouse over the canvas, in CSS pixels relative to it (null: elsewhere). */
  private pointer: { x: number; y: number } | null = null;
  private readonly pending = new Map<number, (result: IntentResult) => void>();
  private readonly pendingCommands = new Map<number, (result: { ok: boolean; output: string }) => void>();
  private lastFrameAt = 0;
  /** The system's wish for less motion; `matches` follows it while the page is open. */
  private readonly lessMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(container: HTMLElement, renderer: Renderer) {
    this.container = container;
    this.renderer = renderer;
    this.status = document.createElement('div');
    this.status.className = 'tw-status';
    container.append(this.status);
  }

  async start(options: StartClientOptions): Promise<void> {
    const base = new URL(options.serverUrl ?? window.location.href);
    this.setState('loading', 'Loading...');
    this.contentUrl = new URL('/game/content.json', base);
    this.contentText = await fetchText(this.contentUrl);
    const parsed = ClientContentSchema.safeParse(JSON.parse(this.contentText));
    if (!parsed.success) {
      this.setState('closed', 'The server sent content this client cannot read.');
      return;
    }
    const content = parsed.data;
    this.content = content;
    this.character = options.character ?? '';
    this.lobby = options.lobby ?? {};
    await this.renderer.init(this.container);
    this.rendererReady = true;
    await this.renderer.loadAssets(content.tileSize, content.tilesets, content.sprites);
    this.renderer.setMapText?.(content.mapText);
    this.setupModules(options.modules ?? []);
    this.bindInput();

    const wsUrl = new URL('/ws', base);
    wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
    const codec =
      options.codec ?? (new URLSearchParams(window.location.search).get('codec') === 'json' ? 'json' : 'bin');
    wsUrl.searchParams.set('codec', codec);
    // `?lag=300` in the page URL: a `flagstone dev` server delays this connection's frames.
    const lag = new URLSearchParams(window.location.search).get('lag');
    if (lag !== null && /^\d+$/.test(lag)) wsUrl.searchParams.set('lag', lag);
    this.codecName = codec;
    this.wsUrl = wsUrl;
    this.token = options.token;
    this.connect();
    setInterval(() => this.send({ t: 'ping', id: ++this.seq }), 15_000);
    this.keyTimer = setInterval(() => this.pumpKeys(), KEY_PUMP_MS);
    // A frame that takes long (software rendering on a slow machine) is
    // followed by at least as long without drawing, so input, messages and
    // the key timer keep at least half of the main thread.
    let nextFrameAt = 0;
    const stats =
      (options.stats ?? new URLSearchParams(window.location.search).has('stats')) ? this.statsOverlay() : null;
    let statsAt = 0;
    const loop = (): void => {
      const start = performance.now();
      if (start >= nextFrameAt) {
        this.frame(start);
        const end = performance.now();
        nextFrameAt = end + (end - start);
        this.container.dataset.frameMs = String(Math.round(end - start));
        this.frameTimes[this.frameCursor % FRAME_WINDOW] = end - start;
        this.frameCursor++;
        if (end - statsAt > 500) {
          statsAt = end;
          const s = this.frameStats();
          this.container.dataset.frameP95 = s.p95Ms.toFixed(2);
          this.container.dataset.frames = String(this.frameCursor);
          if (stats !== null)
            stats.textContent = `frame ${s.averageMs.toFixed(1)} ms, p95 ${s.p95Ms.toFixed(1)} ms, max ${s.maxMs.toFixed(1)} ms`;
        }
      }
      this.frameHandle = requestAnimationFrame(loop);
    };
    this.frameHandle = requestAnimationFrame(loop);
  }

  /** Frame CPU times (game update and draw calls) of the last {@link FRAME_WINDOW} frames. */
  frameStats(): FrameStats {
    return frameStatsOf(this.frameTimes.slice(0, Math.min(this.frameCursor, FRAME_WINDOW)));
  }

  private statsOverlay(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'tw-stats';
    el.style.cssText =
      'position:absolute;right:4px;bottom:4px;padding:2px 6px;font:11px monospace;color:#fff;background:rgba(0,0,0,.6);pointer-events:none;z-index:10';
    this.container.append(el);
    return el;
  }

  /**
   * Opens the socket and says hello. After an unexpected disconnect it
   * tries again with backoff (0.5 s doubling to 8 s); the server keeps the
   * character for its linger time and resumes it with a fresh `enter`.
   */
  private connect(): void {
    const content = this.content;
    if (this.stopped || this.wsUrl === null || content === null) return;
    this.setState('connecting', this.retries === 0 ? 'Connecting...' : 'Reconnecting...');
    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.codec = clientCodec(this.codecName);
    ws.addEventListener('open', () =>
      this.send({ t: 'hello', protocol: PROTOCOL_VERSION, gameId: content.id, token: this.token }),
    );
    ws.addEventListener('message', (event) => this.onFrame(event.data));
    ws.addEventListener('close', (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.kicked || this.stopped) {
        if (this.state !== 'closed') this.setState('closed', `Disconnected${event.reason ? `: ${event.reason}` : ''}.`);
        return;
      }
      this.retryLater();
    });
  }

  private retryLater(): void {
    const delay = Math.min(8000, 500 * 2 ** this.retries);
    this.retries++;
    const why = this.restarting ? 'The server is restarting' : 'Connection lost';
    this.setState('connecting', `${why}. Reconnecting in ${Math.ceil(delay / 1000)} s...`);
    setTimeout(() => void this.reconnect(), delay);
  }

  /**
   * Connects again. A server that stopped on purpose may come back with an update, which this page's
   * code and content do not fit, so the page then loads again instead.
   */
  private async reconnect(): Promise<void> {
    if (this.stopped) return;
    if (this.restarting) {
      let updated: boolean;
      try {
        updated = await this.gameUpdated();
      } catch {
        if (!this.stopped) this.retryLater();
        return;
      }
      if (this.stopped) return;
      if (updated) {
        window.location.reload();
        return;
      }
    }
    this.connect();
  }

  /** Whether the server now has other content, or a page that loads other scripts. Throws while it is down. */
  private async gameUpdated(): Promise<boolean> {
    if (this.contentUrl === null) return false;
    if ((await fetchText(this.contentUrl)) !== this.contentText) return true;
    const scripts = [...document.querySelectorAll('script[type="module"][src]')].map((s) => s.getAttribute('src'));
    const page = await fetchText(new URL(window.location.pathname, window.location.href));
    return scripts.some((src) => src !== null && !page.includes(src));
  }

  stop(): void {
    this.stopped = true;
    cancelAnimationFrame(this.frameHandle);
    clearInterval(this.keyTimer);
    this.ws?.close();
    // A renderer that never started (the content did not load) has nothing to take down.
    if (this.rendererReady) this.renderer.destroy();
    this.panels?.destroy();
    this.status.remove();
  }

  /** IDs of the modules whose client parts (or definitions) this page set up. */
  get modules(): string[] {
    return [...this.moduleApis.keys()];
  }

  /** A client module's public API. */
  use<K extends keyof ClientModuleApis>(id: K): ClientModuleApis[K] {
    if (!this.moduleApis.has(id)) throw new Error(`Module '${String(id)}' is not enabled on this page.`);
    // Registered under this ID by the module that declared this API type.
    return this.moduleApis.get(id) as ClientModuleApis[K];
  }

  private setupModules(entries: readonly unknown[]): void {
    const content = this.content;
    if (content === null) return;
    const { modules, problems } = resolveModules<ClientModule>(
      entries,
      'flagstone:client-module',
      'flagstone.config.ts',
    );
    for (const p of problems) console.error(`${p.code} ${p.path}: ${p.message} Fix: ${p.fix}`);
    if (modules.length === 0) return;
    const panels = new PanelHost(this.container, this.status, {
      windowButtons: content.windowButtons,
      uiTextScale: content.uiTextScale,
    });
    this.panels = panels;
    for (const m of modules) {
      const def = m.def;
      const declared = new Set([...def.dependsOn, ...def.optionalDependsOn]);
      const ctx: ClientContext<ModuleDef> = {
        module: def,
        config: m.config as ModuleConfig<ModuleDef>,
        has: (id) => this.moduleApis.has(id),
        use: <K extends keyof ClientModuleApis>(id: K): ClientModuleApis[K] => {
          if (!declared.has(id)) throw new Error(`Module '${def.id}' uses '${id}' without declaring it.`);
          return this.use(id);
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
        self: () => this.mirror.self,
        entity: (id) => {
          const raw = this.mirror.entities.get(id);
          return raw === undefined ? undefined : entityView(id, raw);
        },
        entities: () => [...this.mirror.entities].map(([id, raw]) => entityView(id, raw)),
        send: (intent, data) =>
          new Promise<IntentResult>((resolve) => {
            const seq = ++this.seq;
            this.pending.set(seq, resolve);
            this.send({ t: 'intent', seq, name: intent.name, data });
          }),
        command: (line) =>
          new Promise((resolve) => {
            const id = ++this.seq;
            this.pendingCommands.set(id, resolve);
            this.send({ t: 'command', id, line });
          }),
        on: (event, listener) => {
          const list = this.eventListeners.get(event.name) ?? [];
          list.push((data) => {
            const parsed = event.schema.safeParse(data);
            if (parsed.success) listener(parsed.data);
          });
          this.eventListeners.set(event.name, list);
        },
        panel: (p) => {
          if (p.key !== undefined) this.panelKeys.add(p.key);
          return panels.add(p);
        },
        openPanel: (id) => panels.open(id),
        bind: (code, _label, handler, release) => {
          const list = this.bindings.get(code) ?? [];
          list.push(handler);
          this.bindings.set(code, list);
          if (release !== undefined) this.releases.set(code, [...(this.releases.get(code) ?? []), release]);
        },
        pointerTile: () => {
          if (this.pointer === null) return null;
          const tile = this.renderer.screenToTile(this.pointer.x, this.pointer.y);
          return { ...tile, floor: this.floorAt(tile.x, tile.y) };
        },
        markTiles: (key, tiles, color = '#ffd479') => {
          const self = this.mirror.self === null ? undefined : this.mirror.entities.get(this.mirror.self);
          const floor = entityView(this.mirror.self ?? 0, self ?? {}).position?.floor ?? 0;
          this.renderer.markTiles(`${def.id}:${key}`, floor, tiles, color);
        },
        decorate: (d) => this.decorators.push(d),
        mapText: content.mapText,
        floatText: (at, text, color, ms = 1000) => {
          const where = typeof at === 'number' ? entityView(at, this.mirror.entities.get(at) ?? {}).position : at;
          if (where !== undefined)
            this.renderer.floatText({ ...where, text, color, ms }, this.lastFrameAt || performance.now());
        },
        onEntityClick: (handler, priority = 0) => {
          const at = this.clickHandlers.findIndex((h) => h.priority < priority);
          this.clickHandlers.splice(at === -1 ? this.clickHandlers.length : at, 0, { handler, priority });
        },
        onTileClick: (h) => this.tileClickHandlers.push(h),
        canStep: (rule) => this.stepRules.push(rule),
        holdWalking: (hold) => {
          const end = this.walkKeys.hold(hold);
          this.cancelQueuedStep();
          return end;
        },
        onFrame: (h) => this.frameHandlers.push(h),
        effect: (layer) => this.effectLayers.push(layer),
        map: () => mapInfo(this.mirror, this.instanceKey),
        onMapEnter: (h) => this.mapListeners.push(h),
        onAnyEvent: (h) => this.anyEventListeners.push(h),
        clock: () => this.clock(),
        tilesWith: (key) => this.tileProps.tilesWith(key),
        where: (id) => this.drawnAt.get(id) ?? entityView(id, this.mirror.entities.get(id) ?? {}).position,
        log: (line) => console.info(`[${def.id}] ${line}`),
        reducedMotion: () => this.lessMotion.matches,
        icon: (spriteId, animation = 'idle', size = 32) => spriteIcon(content, spriteId, animation, size),
      };
      this.moduleApis.set(def.id, m.part === undefined ? undefined : m.part.setup(ctx));
    }
    this.container.dataset.modules = this.modules.join(',');
  }

  private setState(state: ClientState, text: string): void {
    this.state = state;
    this.container.dataset.state = state;
    this.status.textContent = text;
  }

  private send(message: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(this.codec.encode(message));
  }

  private intent(name: string, data: unknown): void {
    this.queuedByKey = false;
    this.keyStep = null;
    this.awaiting = ++this.seq;
    this.sentAt.set(this.awaiting, performance.now());
    this.send({ t: 'intent', seq: this.awaiting, name, data });
  }

  /** Records when the client first saw an entity's current step; interpolation and key timing count from then. */
  private observeStep(
    id: number,
    step: { startTick: number; from?: { x: number; y: number }; to: { x: number; y: number } },
    now: number,
  ): StepSeen {
    const key = `${step.startTick}:${step.to.x},${step.to.y}`;
    let entry = this.steps.get(id);
    if (entry?.key !== key) {
      const from = step.from ?? null;
      const at = id === this.mirror.self && from !== null ? this.predictor.confirm({ from, to: step.to }, now) : now;
      entry = { key, at };
      this.steps.set(id, entry);
    }
    return entry;
  }

  /**
   * Key input runs on messages, key presses and a short timer as well as
   * on animation frames, so walking keeps its pace when frames are slow
   * (a busy or software-rendered browser) instead of waiting a frame per step.
   */
  private pumpKeys(): void {
    if (this.content === null || this.state !== 'playing' || this.mirror.self === null) return;
    const now = performance.now();
    const self = this.mirror.entities.get(this.mirror.self);
    const mov = Movement.schema.safeParse(self?.[Movement.id]);
    if (mov.success && mov.data.step !== null) this.observeStep(this.mirror.self, mov.data.step, now);
    this.handleKeys(now, 1000 / this.content.tickRate);
    // The tile the player stands on, for tests and tools; kept current between frames.
    const pos = Position.schema.safeParse(self?.[Position.id]);
    if (pos.success) this.container.dataset.self = `${pos.data.x},${pos.data.y}`;
    this.container.dataset.tick = String(this.mirror.tick);
    if (this.roundTrips.length > 0) this.container.dataset.rtt = String(Math.round(Math.max(...this.roundTrips)));
    if (mov.success && mov.data.step !== null) this.container.dataset.stepTick = String(mov.data.step.startTick);
  }

  /** Selects the character named in the options, creating it once if the account lacks it. */
  /** Creates a character on the account (lobby only); the answer arrives through `lobby.characters` or `lobby.error`. */
  createCharacter(name: string): void {
    this.send({ t: 'createCharacter', name });
  }

  deleteCharacter(id: number): void {
    this.send({ t: 'deleteCharacter', id });
  }

  selectCharacter(id: number): void {
    this.selected = id;
    this.send({ t: 'selectCharacter', id });
  }

  private chooseCharacter(characters: readonly CharacterSummary[]): void {
    this.characters = characters;
    if (this.character === '') {
      this.setState('lobby', 'Choose a character.');
      this.lobby.characters?.(this.account, characters);
      return;
    }
    const wanted = this.character.toLowerCase();
    const found = characters.find((c) => c.name.toLowerCase() === wanted);
    if (found !== undefined) this.send({ t: 'selectCharacter', id: found.id });
    else if (!this.created) {
      this.created = true;
      this.send({ t: 'createCharacter', name: this.character });
    }
  }

  private onFrame(data: unknown): void {
    const frame = typeof data === 'string' ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
    if (frame === null) return;
    const decoded = this.codec.decode(frame);
    if (!decoded.ok) return;
    const message = decoded.message;
    this.mirror.apply(message);
    if (this.content !== null && (message.t === 'enter' || message.t === 'delta' || message.t === 'pong')) {
      const tick = message.t === 'pong' ? message.serverTick : message.tick;
      this.serverClock.sample((tick * 1000) / this.content.tickRate, performance.now());
    }
    switch (message.t) {
      case 'welcome':
        this.retries = 0;
        this.restarting = false;
        // An answer that the old connection still owed never comes; keys would wait for it for good.
        this.awaiting = null;
        this.sentAt.clear();
        // A new server (restart) counts ticks from its own start.
        this.serverClock.reset((message.serverTick * 1000) / (this.content?.tickRate ?? 20), performance.now());
        this.account = message.account;
        this.predictor.clear();
        this.container.dataset.serverModules = message.modules.map((m) => m.id).join(',');
        if (message.resumed !== null) this.selected = message.resumed;
        else if (message.characters.some((c) => c.id === this.selected)) {
          this.characters = message.characters;
          this.send({ t: 'selectCharacter', id: this.selected ?? 0 });
        } else this.chooseCharacter(message.characters);
        break;
      case 'characters':
        this.chooseCharacter(message.characters);
        break;
      case 'enter':
        this.predictor.clear();
        this.newMap = true;
        this.instanceKey = message.instance;
        this.mapChanged();
        this.setState('playing', `Playing as ${this.selfName() ?? '?'}. WASD or arrows to walk, click to move.`);
        this.lobby.playing?.();
        break;
      case 'ack':
      case 'reject': {
        const sentAt = this.sentAt.get(message.seq);
        if (sentAt !== undefined) {
          this.sentAt.delete(message.seq);
          this.answeredAt = performance.now();
          this.roundTrips.push(this.answeredAt - sentAt);
          if (this.roundTrips.length > ROUND_TRIP_SAMPLES) this.roundTrips.shift();
        }
        if (message.seq === this.awaiting) this.awaiting = null;
        if (message.t === 'reject') this.predictor.reject(message.seq);
        const resolve = this.pending.get(message.seq);
        this.pending.delete(message.seq);
        resolve?.(message.t === 'ack' ? { ok: true } : { ok: false, code: message.code });
        break;
      }
      case 'event':
        for (const listener of this.eventListeners.get(message.name) ?? []) listener(message.data);
        for (const listener of this.anyEventListeners) listener(message.name, message.data);
        break;
      case 'mapProperties':
        this.mapChanged();
        break;
      case 'commandResult': {
        const resolve = this.pendingCommands.get(message.id);
        this.pendingCommands.delete(message.id);
        resolve?.({ ok: message.ok, output: message.output });
        break;
      }
      case 'error':
        if (message.fatal) {
          this.kicked = true;
          this.setState('closed', `${message.code}: ${message.message}`);
          this.lobby.closed?.(message.code, message.message);
        } else if (this.state === 'lobby') {
          this.selected = null;
          this.lobby.error?.(message.code, message.message);
        } else if (this.state === 'connecting' && this.character === '' && this.selected !== null) {
          // The character could not come back by itself (a full map): show the characters and why.
          this.selected = null;
          this.chooseCharacter(this.characters);
          this.lobby.error?.(message.code, message.message);
        } else if (this.state !== 'playing') this.setState('closed', `${message.code}: ${message.message}`);
        break;
      case 'kick':
        // A planned stop (an update, a restart) puts nobody out: the close that follows starts the retries.
        if (message.reason === 'shutdown') {
          this.restarting = true;
          break;
        }
        this.kicked = true;
        this.setState('closed', `Kicked: ${message.reason}.`);
        this.lobby.closed?.('kicked', message.reason);
        break;
    }
    for (const ref of this.mirror.chunksToRequest())
      this.send({ t: 'needChunk', floor: ref.floor, cx: ref.cx, cy: ref.cy });
    this.pumpKeys();
  }

  /** Server time in ms: the latest tick, advanced smoothly in between. */
  clock(): number {
    return this.serverClock.read(performance.now());
  }

  private mapChanged(): void {
    const info = mapInfo(this.mirror, this.instanceKey);
    if (info === null) return;
    for (const h of this.mapListeners) h(info);
  }

  private selfName(): string | undefined {
    const self = this.mirror.self === null ? undefined : this.mirror.entities.get(this.mirror.self);
    const name = Name.schema.safeParse(self?.[Name.id]);
    return name.success ? name.data.name : undefined;
  }

  /** Whether a key opens a window or runs a module's binding. */
  private bindsKey(code: string): boolean {
    return (this.bindings.get(code)?.length ?? 0) > 0 || this.panelKeys.has(code);
  }

  private bindInput(): void {
    // A button keeps the focus after a mouse click; the player then goes on with the game, so keys stay the game's.
    let clicked: Element | null = null;
    window.addEventListener(
      'pointerdown',
      (event) => {
        clicked = pressable(event.target);
      },
      true,
    );
    window.addEventListener('focusin', (event) => {
      if (event.target !== clicked) clicked = null;
    });
    // Browsers draw a focus ring on a clicked button from the next key press on, so it lets go of the focus then.
    const letGo = () => {
      if (!(clicked instanceof HTMLElement) || document.activeElement !== clicked) return;
      const inWindow = clicked.closest<HTMLElement>('.tw-window');
      clicked.blur();
      inWindow?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', (event) => {
      if (isTyping(event.target)) return;
      // Enter and Space press the button or link that the player went to with the keyboard.
      const target = pressable(event.target);
      if (target !== null && target !== clicked && PRESS_KEYS.has(event.code)) {
        // Browsers press a link with Enter only.
        if (event.code === 'Space' && target instanceof HTMLAnchorElement) {
          event.preventDefault();
          if (!event.repeat) target.click();
        }
        // Browsers press a button again and again while Enter is held: one press is one answer.
        if (event.repeat) event.preventDefault();
        return;
      }
      const dir = directionForKey(event.code);
      // Unless the game has a use for them, Tab goes on from the clicked button, and Enter and Space press it.
      const buttonKey = TAB_KEYS.has(event.code) || PRESS_KEYS.has(event.code);
      if (!buttonKey || dir !== undefined || (this.state === 'playing' && this.bindsKey(event.code))) letGo();
      if (dir === undefined) {
        if (event.repeat || this.state !== 'playing') return;
        // Escape closes one window at a time; bindings get it once none is open.
        if (event.code === 'Escape' && this.panels?.closeNewest() === true) {
          event.preventDefault();
          return;
        }
        const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
        if (plain && this.panels?.offerKey(event.code) === true) {
          letGo();
          event.preventDefault();
          return;
        }
        const handlers = this.bindings.get(event.code) ?? [];
        const panel = this.panels?.key(event.code) ?? false;
        for (const h of handlers) h();
        if (panel || handlers.length > 0) event.preventDefault();
        return;
      }
      event.preventDefault();
      this.walkKeys.press(event.code, dir, event.repeat);
      this.pumpKeys();
    });
    window.addEventListener('keyup', (event) => {
      for (const h of this.releases.get(event.code) ?? []) h();
      this.walkKeys.release(event.code);
      if (!this.walkKeys.anyDown) this.cancelQueuedStep();
    });
    window.addEventListener('blur', () => this.walkKeys.clear());
    this.renderer.canvas.addEventListener('pointermove', (event) => {
      const rect = this.renderer.canvas.getBoundingClientRect();
      this.pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      // The tile under the mouse, for tests and agents (like data-self).
      const tile = this.renderer.screenToTile(this.pointer.x, this.pointer.y);
      this.container.dataset.pointer = `${tile.x},${tile.y}`;
    });
    this.renderer.canvas.addEventListener('pointerleave', () => {
      this.pointer = null;
    });
    this.renderer.canvas.addEventListener('contextmenu', (event) => {
      if (this.state !== 'playing') return;
      const rect = this.renderer.canvas.getBoundingClientRect();
      const tile = this.renderer.screenToTile(event.clientX - rect.left, event.clientY - rect.top);
      if (this.clickTile(tile.x, tile.y, 'secondary')) event.preventDefault();
    });
    this.renderer.canvas.addEventListener('click', (event) => {
      if (this.state !== 'playing') return;
      const rect = this.renderer.canvas.getBoundingClientRect();
      const tile = this.renderer.screenToTile(event.clientX - rect.left, event.clientY - rect.top);
      if (this.clickTile(tile.x, tile.y, 'primary')) return;
      if (this.clickEntity(tile.x, tile.y)) return;
      if (this.walkKeys.held) return;
      const floor = this.floorAt(tile.x, tile.y);
      const first = this.firstStep(tile, floor);
      if (first !== null && !this.mayStep(first.from, first.to)) return;
      this.intent('core:moveTo', { x: tile.x, y: tile.y, floor });
      if (first !== null) this.predictPath(first.from, first.to);
    });
  }

  /**
   * Sends the next step for a held (or just tapped) key. While a step is in
   * progress the next one is sent near its end, early enough to cover the
   * measured intent round trip (`stepLeadMs`), so a slow frame or network
   * does not leave the server idle between steps. When the round trip is as
   * long as a step, steps go out at the pace they are drawn (`sendAhead`);
   * releasing the key cancels a step queued that way (`cancelQueuedStep`), so a
   * short tap still moves one tile.
   */
  private handleKeys(now: number, tickMs: number): void {
    const dir = this.walkKeys.wanted();
    if (dir === null || this.mirror.self === null) return;
    const self = this.mirror.entities.get(this.mirror.self);
    const mov = Movement.schema.safeParse(self?.[Movement.id]);
    if (!mov.success) return;
    const step = mov.data.step;
    const roundTripMs = Math.max(0, ...this.roundTrips);
    // The last step was drawn before its answer, and a key sent it: the next one follows from it.
    const chained = this.keyStep !== null && this.predictor.tail()?.seq === this.keyStep;
    // Every step has its answer and the server stands still: it lost one, and what is drawn past it is wrong.
    if (chained && this.awaiting === null && step === null && mov.data.path.length === 0)
      if (now - this.answeredAt > 2 * tickMs) this.predictor.clear();
    const ahead = chained ? this.predictor.sendAhead(now, roundTripMs, tickMs) : 'answers';
    if (ahead === 'wait') return;
    const seen = this.steps.get(this.mirror.self);
    const remainingMs = step === null ? null : step.ticks * tickMs - (now - (seen?.at ?? now));
    if (
      ahead === 'answers' &&
      !shouldSendStep({
        awaiting: this.awaiting !== null,
        pathLength: mov.data.path.length,
        remainingMs,
        leadMs: step === null ? tickMs : stepLeadMs(step.ticks * tickMs, tickMs, roundTripMs),
      })
    )
      return;
    this.walkKeys.dropTap();
    const from = this.nextStepFrom(step);
    const offset = DIRECTION_OFFSETS[dir];
    if (from !== null && !this.mayStep(from, { x: from.x + offset.x, y: from.y + offset.y, floor: from.floor })) {
      this.container.dataset.prediction = 'refused';
      return;
    }
    this.intent('core:step', { dir });
    this.keyStep = this.awaiting;
    this.queuedByKey = step !== null || ahead === 'send';
    // Why a key step was or was not predicted, for tests and agents.
    this.container.dataset.prediction = this.predictStep(dir, now, tickMs, mov.data.speedMs, step, seen?.at ?? now);
  }

  /** The local player's tile, if it has one. */
  private selfTile(): { x: number; y: number; floor: number } | null {
    const self = this.mirror.self === null ? undefined : this.mirror.entities.get(this.mirror.self);
    const pos = Position.schema.safeParse(self?.[Position.id]);
    return pos.success ? pos.data : null;
  }

  /** The tile the player's next step starts from: where the predicted steps, else the step in progress, end. */
  private nextStepFrom(step: { to: TilePoint } | null): StepTile | null {
    const pos = this.selfTile();
    if (pos === null) return null;
    const from = this.predictor.tail()?.to ?? step?.to ?? pos;
    return { x: from.x, y: from.y, floor: pos.floor };
  }

  /** Whether every module's `canStep` rule allows a step. */
  private mayStep(from: StepTile, to: StepTile): boolean {
    return this.stepRules.every((rule) => rule(from, to));
  }

  /** Whether the client expects the player to be able to step onto a tile: walkable, and no walker on it or entering it. */
  private canPredictOnto(x: number, y: number, floor: number): boolean {
    if (!this.walkable(x, y, floor)) return false;
    for (const [id, c] of this.mirror.entities) {
      if (id === this.mirror.self || c[Movement.id] === undefined) continue;
      const pos = Position.schema.safeParse(c[Position.id]);
      if (!pos.success || pos.data.floor !== floor) continue;
      if (pos.data.x === x && pos.data.y === y) return false;
      const mov = Movement.schema.safeParse(c[Movement.id]);
      if (mov.success && mov.data.step?.to.x === x && mov.data.step.to.y === y) return false;
    }
    return true;
  }

  /** Predicts a step: it starts when the step in progress (server or predicted) ends. */
  private predictStep(
    dir: Direction,
    now: number,
    tickMs: number,
    speedMs: number,
    step: { from: TilePoint; to: TilePoint; ticks: number } | null,
    stepSeenAt: number,
  ): 'predicted' | 'not_ready' | 'blocked' | 'occupied' | 'diagonal' {
    const from = this.nextStepFrom(step);
    if (from === null || this.awaiting === null) return 'not_ready';
    const tail = this.predictor.tail();
    const offset = DIRECTION_OFFSETS[dir];
    const to = { x: from.x + offset.x, y: from.y + offset.y };
    if (!this.walkable(to.x, to.y, from.floor)) return 'blocked';
    if (!this.canPredictOnto(to.x, to.y, from.floor)) return 'occupied';
    if (offset.x !== 0 && offset.y !== 0 && this.content?.allowDiagonal !== true) return 'diagonal';
    const ends =
      tail === undefined ? (step === null ? now : stepSeenAt + step.ticks * tickMs) : tail.startAt + tail.durationMs;
    this.predictor.add({
      seq: this.awaiting,
      from,
      to,
      startAt: Math.max(now, ends),
      durationMs: this.stepMs(speedMs, to.x, to.y, from.floor, tickMs),
    });
    return 'predicted';
  }

  /** The local player's movement, if it can move. */
  private selfMovement(): ComponentValue<typeof Movement> | null {
    const self = this.mirror.self === null ? undefined : this.mirror.entities.get(this.mirror.self);
    const mov = Movement.schema.safeParse(self?.[Movement.id]);
    return mov.success ? mov.data : null;
  }

  /** The first step of the path a click asks for, as far as the client can tell: null for another floor or no way. */
  private firstStep(target: TilePoint, floor: number): { from: StepTile; to: StepTile } | null {
    const map = this.mirror.map;
    const mov = this.selfMovement();
    if (map === null || this.content === null || mov === null) return null;
    const from = this.nextStepFrom(mov.step);
    if (from === null || floor !== from.floor) return null;
    const path = findPath(
      from,
      { x: target.x, y: target.y, floor },
      {
        width: map.width,
        height: map.height,
        allowDiagonal: this.content.allowDiagonal,
        isBlocked: (x, y, f) => !this.walkable(x, y, f),
        cost: (x, y, f) => this.moveCostAt(x, y, f),
        minCost: Math.min(1, ...this.moveCosts.values()),
        maxNodes: 4000,
      },
    );
    const to = path?.[0];
    return to === undefined || to.floor !== from.floor ? null : { from, to };
  }

  /** Predicts the first step of a click-to-move path when the player stands still. */
  private predictPath(from: StepTile, to: StepTile): void {
    const mov = this.selfMovement();
    if (this.content === null || this.awaiting === null || mov === null) return;
    if (mov.step !== null || this.predictor.pending.length > 0) return;
    if (!this.canPredictOnto(to.x, to.y, to.floor)) return;
    const tickMs = 1000 / this.content.tickRate;
    const now = performance.now();
    this.predictor.add({
      seq: this.awaiting,
      from: { x: from.x, y: from.y },
      to: { x: to.x, y: to.y },
      startAt: now,
      durationMs: this.stepMs(mov.speedMs, to.x, to.y, to.floor, tickMs),
    });
  }

  /** How long the server will take for a step onto a tile, as `ticksFor` rounds it. */
  private stepMs(speedMs: number, x: number, y: number, floor: number, tickMs: number): number {
    return Math.max(1, Math.ceil((speedMs * this.moveCostAt(x, y, floor)) / tickMs)) * tickMs;
  }

  /** The highest `moveCost` of a cell's tiles, as the server's grid takes it. */
  private moveCostAt(x: number, y: number, floor: number): number {
    if (this.moveCosts.size === 0) return 1;
    const layers = this.mirror.map?.layers.length ?? 0;
    let cost: number | undefined;
    for (let l = 0; l < layers; l++) {
      const c = this.moveCosts.get(this.mirror.tileAt(x, y, floor, l));
      if (c !== undefined) cost = Math.max(cost ?? c, c);
    }
    return cost ?? 1;
  }

  /** When the last key is let go or a hold starts, drops a step a held key queued behind the current one. */
  private cancelQueuedStep(): void {
    if (!this.queuedByKey || this.state !== 'playing') return;
    this.queuedByKey = false;
    // A step already drawn goes on: the server can still have it queued, and a stop would draw the player back.
    if (!this.predictor.cancelUnstarted(performance.now())) return;
    this.send({ t: 'intent', seq: ++this.seq, name: 'core:stop', data: {} });
  }

  /** How long past its end a prediction waits for the server before it is dropped. */
  private predictionGraceMs(tickMs: number): number {
    return Math.max(500, 2 * Math.max(0, ...this.roundTrips) + 2 * tickMs);
  }

  /** Offers a tile click to module handlers; true if one took it. */
  private clickTile(x: number, y: number, button: 'primary' | 'secondary'): boolean {
    const tile = { x, y, floor: this.floorAt(x, y) };
    return this.tileClickHandlers.some((h) => h(tile, button));
  }

  /** Offers a click to module handlers for each entity on the tile (others before self). */
  private clickEntity(x: number, y: number): boolean {
    if (this.clickHandlers.length === 0) return false;
    const ids = [...this.mirror.entities]
      .filter(([id, raw]) => {
        const p = entityView(id, raw).position;
        return p !== undefined && p.x === x && p.y === y && p.floor <= this.highestFloor;
      })
      .map(([id]) => id)
      .sort((a, b) => (a === this.mirror.self ? 1 : b === this.mirror.self ? -1 : a - b));
    for (const id of ids) for (const h of this.clickHandlers) if (h.handler(id)) return true;
    return false;
  }

  /** Whether a cell has a tile and none that blocks movement. */
  private walkable(x: number, y: number, floor: number): boolean {
    const layers = this.mirror.map?.layers.length ?? 0;
    let any = false;
    for (let l = 0; l < layers; l++) {
      const gid = this.mirror.tileAt(x, y, floor, l);
      if (gid > 0) any = true;
      if (this.blocking.has(gid)) return false;
    }
    return any;
  }

  /**
   * The floor a click on a tile means: the player's if it can stand there,
   * else the highest drawn floor it can stand on, else the player's.
   */
  private floorAt(x: number, y: number): number {
    const map = this.mirror.map;
    if (map === null || this.walkable(x, y, this.floor)) return this.floor;
    const drawn = [...map.floors].filter((f) => f <= this.highestFloor).sort((a, b) => b - a);
    return drawn.find((f) => this.walkable(x, y, f)) ?? this.floor;
  }

  /** The renderer's chunks follow the mirror's: chunks in view whose data is loaded, at their current hash. */
  private syncChunks(): void {
    const map = this.mirror.map;
    if (map === null) return;
    const want = new Map<string, MessageOf<ServerMessage, 'chunk'>>();
    for (const r of this.mirror.chunkRefs()) {
      const chunk = this.mirror.chunk(r.floor, r.cx, r.cy);
      if (chunk !== undefined) want.set(`${r.floor}/${r.cx}/${r.cy}`, chunk);
    }
    for (const [key] of this.drawnChunks) {
      if (want.has(key)) continue;
      const [f = 0, cx = 0, cy = 0] = key.split('/').map(Number);
      this.renderer.removeChunk(f, cx, cy);
      this.drawnChunks.delete(key);
    }
    for (const [key, chunk] of want) {
      if (this.drawnChunks.get(key) === chunk.hash) continue;
      this.renderer.setChunk({
        floor: chunk.floor,
        cx: chunk.cx,
        cy: chunk.cy,
        size: CHUNK_SIZE,
        layers: chunk.layers.map((l, i) => ({ pass: map.layers[i]?.pass ?? 'ground', tiles: l.tiles })),
      });
      this.drawnChunks.set(key, chunk.hash);
    }
  }

  private frame(now: number): void {
    const content = this.content;
    const map = this.mirror.map;
    if (content === null || map === null || this.state !== 'playing') return;
    if (this.newMap) {
      const table = tileTable(content.tilesets, map.tilesets);
      this.renderer.setMap(table);
      this.blocking = new Set(
        table.flatMap((def, gid) =>
          def !== undefined && content.tilesets.find((t) => t.id === def.tileset)?.tiles[String(def.index)]?.blocksMove
            ? [gid]
            : [],
        ),
      );
      this.moveCosts = new Map(
        table.flatMap((def, gid) => {
          const cost =
            def === undefined
              ? undefined
              : content.tilesets.find((t) => t.id === def.tileset)?.tiles[String(def.index)]?.moveCost;
          return cost === undefined || cost === 1 ? [] : [[gid, cost] as const];
        }),
      );
      this.drawnChunks.clear();
      this.tileVersion = -1;
      this.newMap = false;
    }
    if (this.tileVersion !== this.mirror.tileVersion) {
      this.syncChunks();
      this.tileVersion = this.mirror.tileVersion;
    }
    const stepMs = 1000 / content.tickRate;
    const still = this.lessMotion.matches;
    this.renderer.setReducedMotion?.(still);
    const seen = new Set<number>();
    let camera: { x: number; y: number } | null = null;
    let floor = 0;
    for (const [id, c] of this.mirror.entities) {
      const pos = Position.schema.safeParse(c[Position.id]);
      const sprite = Sprite.schema.safeParse(c[Sprite.id]);
      if (!pos.success || !sprite.success) continue;
      const mov = Movement.schema.safeParse(c[Movement.id]);
      const step = mov.success ? mov.data.step : null;
      let progress = 0;
      if (step !== null) {
        const entry = this.observeStep(id, step, now);
        progress = (now - entry.at) / (step.ticks * stepMs);
      }
      const isSelf = id === this.mirror.self;
      let at = interpolate(pos.data, step, progress);
      let walking = step !== null && progress < 1;
      if (isSelf && this.predictor.pending.length > 0) {
        this.predictor.expire(now, this.predictionGraceMs(stepMs));
        const predicted = this.predictor.draw(at, step?.to ?? pos.data, now);
        if (predicted.x !== at.x || predicted.y !== at.y) walking = true;
        at = predicted;
      }
      this.drawnAt.set(id, { x: at.x, y: at.y, floor: pos.data.floor });
      const sheet = content.sprites.find((s) => s.id === sprite.data.spriteId);
      const animation =
        sheet === undefined
          ? undefined
          : pickAnimation(
              sheet.animations,
              step === null && !walking ? sprite.data.animation : 'walk',
              pos.data.facing,
            );
      const name = Name.schema.safeParse(c[Name.id]);
      const view = this.decorators.length === 0 ? undefined : entityView(id, c);
      const decoration = view === undefined ? {} : mergeDecorations(this.decorators.map((d) => d(view)));
      this.renderer.setSprite(id, {
        ...(name.success ? { label: name.data.name } : {}),
        ...decoration,
        x: at.x,
        y: at.y,
        floor: pos.data.floor,
        spriteId: sprite.data.spriteId,
        // Walking keeps its steps: they show who moves.
        frame: animation === undefined ? 0 : frameAt(animation, now, still && !walking),
        isSelf,
      });
      seen.add(id);
      if (isSelf) {
        camera = at;
        floor = pos.data.floor;
        // Where the player is drawn, for tests (data-self is the server's tile).
        this.container.dataset.selfDrawn = `${at.x.toFixed(2)},${at.y.toFixed(2)}`;
      }
    }
    for (const id of this.drawn) {
      if (!seen.has(id)) {
        this.renderer.removeSprite(id);
        this.steps.delete(id);
        this.drawnAt.delete(id);
      }
    }
    this.handleKeys(now, stepMs);
    this.drawn.clear();
    for (const id of seen) this.drawn.add(id);
    const view = this.renderer.viewSize();
    if (camera !== null)
      this.renderer.setCamera(
        camera.x,
        camera.y,
        fitZoom(view.width, view.height, content.tileSize, content.minTiles.across, content.minTiles.down),
      );
    if (camera !== null) {
      const tx = Math.round(camera.x);
      const ty = Math.round(camera.y);
      const layers = map.layers.length;
      const highest = highestVisibleFloor(map.floors, floor, content.roofHiding, (f) => {
        for (let l = 0; l < layers; l++) if (this.mirror.tileAt(tx, ty, f, l) > 0) return true;
        return false;
      });
      this.renderer.setVisibleFloors(highest);
      this.floor = floor;
      this.highestFloor = highest;
      this.container.dataset.floor = String(floor);
      this.container.dataset.roof = highest < Math.max(...map.floors) ? 'hidden' : 'shown';
    }
    this.lastFrameAt = now;
    for (const h of this.frameHandlers) h(now);
    if (this.effectLayers.length > 0 && this.renderer.setEffects !== undefined) {
      const t = this.renderer.viewTransform();
      this.renderer.setEffects(
        collectEffects(this.effectLayers, {
          nowMs: now,
          serverMs: this.clock(),
          tileSize: content.tileSize,
          ...t,
          bounds: viewBounds(t, content.tileSize),
          mapId: this.mirror.mapId ?? '',
          floor: this.floor,
          highestFloor: this.highestFloor,
          underRoof: this.highestFloor < Math.max(...map.floors),
        }),
      );
    }
    this.renderer.render(now);
    this.container.dataset.entities = String(seen.size);
    // Names of the drawn entities, sorted, for tests and tools that look at the page.
    const names: string[] = [];
    for (const id of seen) {
      const name = Name.schema.safeParse(this.mirror.entities.get(id)?.[Name.id]);
      if (name.success) names.push(name.data.name);
    }
    this.container.dataset.names = names.sort().join(',');
  }
}

/** A canvas showing the first frame of a sprite's animation, for panels (item icons). */
function spriteIcon(content: ClientContent, spriteId: string, animation: string, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  canvas.style.imageRendering = 'pixelated';
  const sheet = content.sprites.find((s) => s.id === spriteId);
  if (sheet === undefined) return canvas;
  const frame = (sheet.animations[animation] ?? sheet.animations.idle)?.frames[0] ?? 0;
  const image = new Image();
  image.addEventListener('load', () => {
    const g = canvas.getContext('2d');
    if (g === null) return;
    const columns = Math.max(1, Math.floor(image.naturalWidth / sheet.frameWidth));
    const sx = (frame % columns) * sheet.frameWidth;
    const sy = Math.floor(frame / columns) * sheet.frameHeight;
    const scale = Math.min(size / sheet.frameWidth, size / sheet.frameHeight);
    const w = sheet.frameWidth * scale;
    const h = sheet.frameHeight * scale;
    g.imageSmoothingEnabled = false;
    g.drawImage(image, sx, sy, sheet.frameWidth, sheet.frameHeight, (size - w) / 2, (size - h) / 2, w, h);
  });
  image.src = sheet.image;
  return canvas;
}

/** The body of a GET; throws when the server cannot be reached or answers with an error. */
async function fetchText(url: URL): Promise<string> {
  const response = await fetch(url, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${url.pathname} answered ${response.status}.`);
  return response.text();
}

/** Starts the client in a page. Throws when the game cannot be loaded, and leaves nothing in the page then. */
export async function startClient(options: StartClientOptions): Promise<GameClient> {
  const client = new GameClient(options.container, options.renderer);
  try {
    await client.start(options);
  } catch (error) {
    client.stop();
    throw error;
  }
  return client;
}
