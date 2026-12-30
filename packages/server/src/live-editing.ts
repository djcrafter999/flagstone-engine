import type { EditTarget } from '@flagstone-engine/protocol';
import {
  analyzeMap,
  applyOps,
  CORE_ENTITY_TYPES,
  type EditOp,
  EditOpSchema,
  gidLimit,
  MapFileSchema,
  type PlacedEntity,
  PrefabFileSchema,
  type Problem,
  type Project,
  SpriteFileSchema,
  TilesetFileSchema,
  toJsonSchema,
  validateProject,
} from '@flagstone-engine/schema';
import { type MapInstance, moduleValidateOptions, resolveModules } from '@flagstone-engine/sim';
import type { z } from 'zod';
import { clientContent } from './content.ts';
import type { GameServer } from './game-server.ts';
import { type TemplateCell, worldSync } from './reload.ts';

/**
 * Where live edits are written back (06-editor.md: "The server writes
 * applied operations back to the game's content folder, when writable").
 * `flagstone dev` gives one for the game folder; tests run without.
 */
export interface ProjectWriter {
  /** Writes these game-relative files from the project. */
  write(project: Project, touched: readonly string[]): { written: string[]; deleted: string[] };
  /**
   * Of these changed files, the ones something else changed (their text is
   * not what this writer last wrote). Forgets them as written.
   */
  external(files: readonly string[]): string[];
}

/** Who is editing: one editor session (an account in one browser tab). */
export interface EditorRef {
  readonly session: number;
  readonly accountId: number | null;
  readonly name: string;
  readonly tab: string;
}

/** One undoable step: the operations that undo and redo it, its target and the files it wrote. */
interface Step {
  readonly label: string;
  readonly target: EditTarget | null;
  readonly undo: EditOp[];
  readonly redo: EditOp[];
  readonly files: readonly string[];
}

interface History {
  readonly undo: Step[];
  readonly redo: Step[];
}

/** What happened to one queued request, for the server to answer and broadcast. */
export type EditOutcome =
  | {
      readonly ok: true;
      readonly editor: EditorRef;
      readonly id: number;
      readonly ops: EditOp[];
      readonly target: EditTarget | null;
      readonly files: string[];
      /** Warnings about this edit (TW1074: applies after a restart). */
      readonly notes: Problem[];
    }
  | { readonly ok: false; readonly editor: EditorRef; readonly id: number; readonly problems: Problem[] };

interface Request {
  readonly editor: EditorRef;
  readonly id: number;
  readonly kind: 'edit' | 'undo' | 'redo';
  readonly ops: readonly unknown[];
  readonly label: string;
  readonly target: EditTarget | null;
}

/** What live editing writes to, and whom it tells. */
export interface LiveEditingOptions {
  readonly writer?: ProjectWriter;
  readonly now: () => number;
  readonly log: (line: string) => void;
  /** Definitions the client draws with changed (tilesets, sprites, ...): pages need new content. */
  readonly onContentChanged?: () => void;
  /** Map shape changed (size, floors, layers, tilesets, added or removed maps): the world needs a rebuild. */
  readonly onRestartNeeded?: (reasons: readonly string[]) => void;
}

const MAX_STEPS = 200;
/** Content kinds the client draws with: a change means pages need new content. */
const CLIENT_KINDS = new Set(['tilesets', 'sprites']);

const problemKey = (p: Problem): string => `${p.code}|${p.file ?? ''}|${p.path}|${p.message}`;
const problem = (
  code: string,
  path: string,
  message: string,
  fix: string,
  severity: Problem['severity'] = 'error',
) => ({
  code,
  severity,
  path,
  message,
  fix,
});

/**
 * Live editing in a running server (06-editor.md, live mode). Edits are
 * queued and applied at the start of the next tick, in the order they
 * arrived: server order is authoritative and the last write wins. An edit is applied to the server's project with `applyOps`,
 * refused if it adds `validate` errors, then reaches the world through
 * `worldSync` (players see tiles change, spawners spawn), is written back
 * to the game folder and to the edit log. Undo and redo are kept per
 * editor (account and tab).
 */
export class LiveEditing {
  private readonly server: GameServer;
  private readonly options: LiveEditingOptions;
  private queue: Request[] = [];
  private readonly histories = new Map<string, History>();
  private problems: Problem[] | null = null;
  /** Counts applied changes to the project (edits and changes on disk). */
  version = 0;

  constructor(server: GameServer, options: LiveEditingOptions) {
    this.server = server;
    this.options = options;
  }

  private get project(): Project {
    return this.server.project;
  }

  private types() {
    const modules = resolveModules(this.project.config.modules, 'flagstone:server-module', this.project.configFile);
    const options = moduleValidateOptions(modules);
    return {
      ...options,
      entityTypes: options.entityTypes ?? CORE_ENTITY_TYPES,
      contentTypes: options.contentTypes ?? {},
      instancePolicies: options.instancePolicies ?? new Set(['shared']),
      mapProperties: modules.mapProperties,
    };
  }

  private scripts(): Set<string> {
    return new Set(this.server.world.scripts.all().map((s) => s.id));
  }

  /** Validation and map checks of the project as it is now. */
  private check(): Problem[] {
    const problems = validateProject(this.project, { ...this.types(), scripts: this.scripts() });
    if (!problems.some((p) => p.severity === 'error'))
      for (const map of this.project.maps.values()) problems.push(...analyzeMap(this.project, map));
    return problems.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  }

  /** The project's problems now (computed when first needed). */
  currentProblems(): Problem[] {
    this.problems ??= this.check();
    return this.problems;
  }

  private history(editor: EditorRef): History {
    const key = `${editor.accountId ?? editor.name}:${editor.tab}`;
    let h = this.histories.get(key);
    if (h === undefined) {
      h = { undo: [], redo: [] };
      this.histories.set(key, h);
    }
    return h;
  }

  /** Whether this editor has steps to undo and redo. */
  canStep(editor: EditorRef): { canUndo: boolean; canRedo: boolean } {
    const h = this.history(editor);
    return { canUndo: h.undo.length > 0, canRedo: h.redo.length > 0 };
  }

  /** Queues an edit for the next tick. */
  edit(editor: EditorRef, id: number, ops: readonly unknown[], label: string, target: EditTarget | null): void {
    this.queue.push({ editor, id, kind: 'edit', ops, label, target });
  }

  /** Queues an undo (or redo) of the editor's last step for the next tick. */
  step(editor: EditorRef, id: number, redo: boolean): void {
    this.queue.push({ editor, id, kind: redo ? 'redo' : 'undo', ops: [], label: '', target: null });
  }

  /** Forgets an editor's queued requests (it disconnected). */
  forget(session: number): void {
    this.queue = this.queue.filter((r) => r.editor.session !== session);
  }

  /** Applies the queued requests in order. Called by the server at the start of a tick. */
  run(): EditOutcome[] {
    const requests = this.queue;
    this.queue = [];
    return requests.map((r) => this.handle(r));
  }

  private handle(r: Request): EditOutcome {
    const fail = (problems: Problem[]): EditOutcome => ({ ok: false, editor: r.editor, id: r.id, problems });
    if (r.kind === 'edit') {
      const ops = r.ops as EditOp[];
      const result = this.apply(ops, r.target, r.label, r.editor);
      if (!result.ok) return fail(result.problems);
      const h = this.history(r.editor);
      h.undo.push({ label: r.label, target: r.target, undo: result.inverse, redo: [...ops], files: result.touched });
      if (h.undo.length > MAX_STEPS) h.undo.shift();
      h.redo.length = 0;
      return { ok: true, editor: r.editor, id: r.id, ops, target: r.target, files: result.files, notes: result.notes };
    }
    const h = this.history(r.editor);
    const redo = r.kind === 'redo';
    const from = redo ? h.redo : h.undo;
    const step = from.at(-1);
    if (step === undefined)
      return fail([problem('TW1040', '/', redo ? 'Nothing to redo.' : 'Nothing to undo.', 'Make an edit first.')]);
    const ops = redo ? step.redo : step.undo;
    const result = this.apply(ops, step.target, `${redo ? 'Redo' : 'Undo'}: ${step.label}`, r.editor);
    if (!result.ok) return fail(result.problems);
    from.pop();
    (redo ? h.undo : h.redo).push(step);
    return {
      ok: true,
      editor: r.editor,
      id: r.id,
      ops,
      target: step.target,
      files: result.files,
      notes: result.notes,
    };
  }

  private apply(
    ops: readonly EditOp[],
    target: EditTarget | null,
    label: string,
    editor: EditorRef,
  ):
    | { ok: true; inverse: EditOp[]; touched: string[]; files: string[]; notes: Problem[] }
    | { ok: false; problems: Problem[] } {
    const result = target === null ? this.applyTemplate(ops) : this.applyInstance(ops, target);
    if (!result.ok) return result;
    try {
      this.server.storage.appendEdit({
        at: this.options.now(),
        accountId: editor.accountId,
        actor: editor.name,
        label,
        target: target?.instance ?? null,
        ops: [...ops],
      });
    } catch (e) {
      this.options.log(`edit log write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.version += 1;
    this.options.log(
      `${editor.name}: ${label} (${ops.length} operation(s)${target === null ? '' : ` on ${target.instance}`})`,
    );
    return result;
  }

  /** An edit of the map templates and content: applied, checked, synced into the world and written back. */
  private applyTemplate(
    ops: readonly EditOp[],
  ):
    | { ok: true; inverse: EditOp[]; touched: string[]; files: string[]; notes: Problem[] }
    | { ok: false; problems: Problem[] } {
    const project = this.project;
    const { entityTypes, contentTypes } = this.types();
    const parsed: z.output<typeof EditOpSchema>[] = [];
    for (const [i, op] of ops.entries()) {
      const p = EditOpSchema.safeParse(op);
      if (!p.success)
        return {
          ok: false,
          problems: [
            problem(
              'TW1040',
              `/${i}/${p.error.issues[0]?.path.join('/') ?? ''}`,
              `Invalid edit operation: ${p.error.issues[0]?.message ?? ''}`,
              'See the operation formats in docs/06-editor.md.',
            ),
          ],
        };
      parsed.push(p.data);
    }
    // Content that the running world uses cannot be removed (06-editor.md, safety).
    for (const [i, op] of parsed.entries()) {
      if (op.op !== 'removeContent') continue;
      const users = this.server.modules.contentUsers(op.type, op.id);
      if (users.length > 0)
        return {
          ok: false,
          problems: [
            problem(
              'TW1070',
              `/${i}`,
              `${op.id} is in use: ${users.slice(0, 10).join(', ')}${users.length > 10 ? `, and ${users.length - 10} more` : ''}.`,
              'Remove those uses first, or remove it while the server is stopped.',
            ),
          ],
        };
    }
    // What the world needs to hear about afterwards.
    const entitiesBefore = new Map<string, PlacedEntity[]>();
    const shapeBefore = new Map<string, string>();
    for (const op of parsed) {
      const mapId = 'mapId' in op ? op.mapId : op.type === 'maps' ? op.id : undefined;
      const map = mapId === undefined ? undefined : project.maps.get(mapId);
      if (mapId === undefined) continue;
      if (map !== undefined && !entitiesBefore.has(mapId)) entitiesBefore.set(mapId, structuredClone(map.entities));
      if (!shapeBefore.has(mapId)) shapeBefore.set(mapId, map === undefined ? 'none' : shapeOf(map.meta));
    }
    // The errors there were before, so only new ones refuse the edit.
    const before = new Set(
      this.currentProblems()
        .filter((p) => p.severity === 'error')
        .map(problemKey),
    );
    const result = applyOps(project, ops, { entityTypes, contentTypes });
    if (!result.ok) return result;
    const checks = this.check();
    const added = checks.filter((p) => p.severity === 'error' && !before.has(problemKey(p)));
    if (added.length > 0) {
      const undone = applyOps(project, result.inverse, { entityTypes, contentTypes });
      if (!undone.ok)
        this.options.log(`could not take back a refused edit: ${undone.problems.map((p) => p.message).join('; ')}`);
      return { ok: false, problems: added };
    }
    this.problems = checks;

    // Into the running world.
    const notes: Problem[] = [];
    const restart: string[] = [];
    for (const [mapId, shape] of shapeBefore) {
      const map = project.maps.get(mapId);
      const now = map === undefined ? 'none' : shapeOf(map.meta);
      if (now !== shape)
        restart.push(
          shape === 'none' ? `map ${mapId} added` : now === 'none' ? `map ${mapId} removed` : `map ${mapId}`,
        );
    }
    // A whole map replaced in place: its tiles are not diffed, so it is rebuilt too.
    for (const op of parsed)
      if (op.op === 'putContent' && op.type === 'maps' && !restart.some((r) => r.split(' ')[1] === op.id))
        restart.push(`map ${op.id}`);
    const restarting = new Set(restart.map((r) => r.split(' ')[1]));
    const cells = new Map<string, TemplateCell[]>();
    let tilesets = false;
    let clientDefs = false;
    for (const op of parsed) {
      if (op.op === 'setTiles') {
        const list = cells.get(op.mapId) ?? [];
        for (const c of op.cells) list.push({ x: c.x, y: c.y, floor: op.floor, layer: op.layer });
        cells.set(op.mapId, list);
      } else if (op.op === 'putContent' || op.op === 'removeContent') {
        if (op.type === 'tilesets') tilesets = true;
        if (CLIENT_KINDS.has(op.type)) clientDefs = true;
      }
    }
    if (tilesets) worldSync.tilesets(this.server);
    for (const [mapId, list] of cells) if (!restarting.has(mapId)) worldSync.tiles(this.server, mapId, list);
    for (const [mapId, was] of entitiesBefore) {
      const map = project.maps.get(mapId);
      if (map === undefined || restarting.has(mapId)) continue;
      if (JSON.stringify(was) !== JSON.stringify(map.entities)) worldSync.placed(this.server, mapId, was);
    }
    if (restart.length > 0) {
      notes.push(
        problem(
          'TW1074',
          '/',
          `Applies after a restart: ${restart.join(', ')}.`,
          'Restart the server when it suits the players.',
          'warning',
        ),
      );
      this.options.onRestartNeeded?.(restart);
    }
    if (clientDefs) this.options.onContentChanged?.();

    const out = this.options.writer?.write(project, result.touched) ?? { written: [], deleted: [] };
    return {
      ok: true,
      inverse: result.inverse,
      touched: result.touched,
      files: [...out.written, ...out.deleted].sort(),
      notes,
    };
  }

  /** Tiles of one running instance (its overrides); the template is unchanged. */
  private applyInstance(
    ops: readonly EditOp[],
    target: EditTarget,
  ):
    | { ok: true; inverse: EditOp[]; touched: string[]; files: string[]; notes: Problem[] }
    | { ok: false; problems: Problem[] } {
    const instance: MapInstance | undefined = this.server.world.instances.list().find((i) => i.key === target.instance);
    if (instance === undefined)
      return {
        ok: false,
        problems: [
          problem(
            'TW1072',
            '/target',
            `No running instance ${target.instance}.`,
            'Pick a running instance from the target list.',
          ),
        ],
      };
    if (!instance.map.meta.persistence.tiles)
      return {
        ok: false,
        problems: [
          problem(
            'TW1071',
            '/target',
            `${instance.mapId} does not save tile overrides (persistence.tiles is off).`,
            'Set `persistence.tiles: true` in the map settings, or edit the template.',
          ),
        ],
      };
    const map = instance.map;
    const limit = gidLimit(this.project, map.meta.tilesets);
    const parsed: { floor: number; layer: string; cells: { x: number; y: number; tile: number }[] }[] = [];
    for (const [i, op] of ops.entries()) {
      const p = EditOpSchema.safeParse(op);
      if (!p.success || p.data.op !== 'setTiles' || p.data.mapId !== instance.mapId)
        return {
          ok: false,
          problems: [
            problem(
              'TW1072',
              `/${i}`,
              `An edit of instance ${target.instance} can only hold setTiles on ${instance.mapId}.`,
              'Edit placed entities, content and map settings on the template.',
            ),
          ],
        };
      const { floor, layer, cells } = p.data;
      if (!map.meta.floors.includes(floor) || !map.meta.layers.some((l) => l.id === layer))
        return {
          ok: false,
          problems: [
            problem(
              'TW1016',
              `/${i}`,
              `${instance.mapId} has no floor ${floor} or layer '${layer}'.`,
              `Floors: ${map.meta.floors.join(', ')}; layers: ${map.meta.layers.map((l) => l.id).join(', ')}.`,
            ),
          ],
        };
      for (const [j, c] of cells.entries())
        if (c.x >= map.meta.width || c.y >= map.meta.height || c.tile >= limit)
          return {
            ok: false,
            problems: [
              problem(
                c.tile >= limit ? 'TW1004' : 'TW1016',
                `/${i}/cells/${j}`,
                c.tile >= limit
                  ? `Tile ID ${c.tile} is beyond the map's tilesets (1-${limit - 1}).`
                  : `(${c.x}, ${c.y}) is outside the ${map.meta.width}x${map.meta.height} map.`,
                'Keep cells inside the map and tiles from its tilesets.',
              ),
            ],
          };
      parsed.push({ floor, layer, cells });
    }
    const inverse: EditOp[] = [];
    for (const op of parsed) {
      const old = op.cells.map((c) => ({ x: c.x, y: c.y, tile: instance.tileAt(c.x, c.y, op.floor, op.layer) }));
      inverse.unshift({
        op: 'setTiles',
        mapId: instance.mapId,
        floor: op.floor,
        layer: op.layer,
        cells: old.reverse(),
      });
      for (const c of op.cells) instance.setTile(c.x, c.y, op.floor, op.layer, c.tile);
    }
    return { ok: true, inverse, touched: [], files: [], notes: [] };
  }

  /**
   * Files under the game folder changed on disk and the project was
   * reloaded from them. Steps whose files someone else changed are
   * dropped, since undoing them would overwrite that change.
   */
  filesChanged(files: readonly string[]): { external: string[]; droppedSteps: number } {
    const external = this.options.writer?.external(files) ?? [...files];
    let droppedSteps = 0;
    if (external.length > 0) {
      const hit = new Set(external);
      for (const h of this.histories.values())
        for (const list of [h.undo, h.redo]) {
          const keep = list.filter((s) => !s.files.some((f) => hit.has(f)));
          droppedSteps += list.length - keep.length;
          list.splice(0, list.length, ...keep);
        }
      this.version += 1;
    }
    this.problems = null;
    return { external, droppedSteps };
  }

  /** The whole game as the editor page needs it. */
  snapshot(editor: EditorRef | null): Record<string, unknown> {
    const project = this.project;
    const h = editor === null ? { undo: [], redo: [] } : this.history(editor);
    const { entityTypes, contentTypes } = this.types();
    const client = clientContent(project, this.version, contentTypes);
    return {
      version: this.version,
      problems: this.currentProblems(),
      canUndo: h.undo.length > 0,
      canRedo: h.redo.length > 0,
      undoLabel: h.undo.at(-1)?.label ?? null,
      redoLabel: h.redo.at(-1)?.label ?? null,
      game: {
        id: project.config.id,
        name: project.config.name,
        tileSize: project.config.tileSize,
        playerSprite: project.config.player.sprite,
        startMap: project.config.startMap,
        tilesets: client.tilesets.map((t) => {
          const def = project.tilesets.get(t.id);
          if (def === undefined) return { ...t, file: '', value: {} };
          const { id: _id, file, imagePath: _image, ...value } = def;
          return { ...t, file, value };
        }),
        sprites: client.sprites.map((c) => {
          const def = project.sprites.get(c.id);
          if (def === undefined) return { ...c, file: '', value: {} };
          const { id: _id, file, imagePath: _image, ...value } = def;
          return { ...c, file, value };
        }),
        maps: [...project.maps.values()]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map((m) => ({
            id: m.id,
            dir: m.dir,
            meta: m.meta,
            entities: m.entities,
            chunks: Object.fromEntries([...m.chunks].map(([key, layers]) => [key, Object.fromEntries(layers)])),
          })),
        instances: this.server.world.instances.list().map((i) => ({
          key: i.key,
          mapId: i.mapId,
          instance: i.instanceKey,
          players: this.server.players().filter((p) => p.online && p.instance === i.key).length,
        })),
        prefabs: [...project.prefabs.values()]
          .sort((a, b) => a.id.localeCompare(b.id))
          .map(({ id, file, ...rest }) => ({ id, file, value: rest })),
        scripts: [...this.scripts()].sort(),
        contentTypes: Object.keys(contentTypes).sort(),
        entityTypes: Object.keys(entityTypes).sort(),
        content: Object.fromEntries(
          [...project.content]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([type, entries]) => [
              type,
              [...entries.values()]
                .sort((a, b) => a.id.localeCompare(b.id))
                .map((e) => ({ id: e.id, file: e.file, path: e.path, raw: e.raw })),
            ]),
        ),
      },
    };
  }

  /** JSON Schemas for the forms: core formats, module content types and placed entity props. */
  schemas(): EditorSchemas {
    const { entityTypes, contentTypes, instancePolicies, mapProperties } = this.types();
    const maps = toJsonSchema(MapFileSchema);
    const props = maps['properties'];
    const policy = typeof props === 'object' && props !== null ? Reflect.get(props, 'instancePolicy') : undefined;
    // The form offers the policies this game has (the file format allows any name).
    if (typeof policy === 'object' && policy !== null) Reflect.set(policy, 'enum', [...instancePolicies].sort());
    // Map properties that modules own get their schemas (the rest stay free).
    const free = typeof props === 'object' && props !== null ? Reflect.get(props, 'properties') : undefined;
    if (typeof free === 'object' && free !== null && Object.keys(mapProperties).length > 0)
      Reflect.set(
        free,
        'properties',
        Object.fromEntries(Object.entries(mapProperties).map(([k, s]) => [k, toJsonSchema(s)])),
      );
    const map = (r: Readonly<Record<string, z.ZodType>>) =>
      Object.fromEntries(
        Object.entries(r)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, s]) => [k, toJsonSchema(s)]),
      );
    return {
      core: {
        tilesets: toJsonSchema(TilesetFileSchema),
        sprites: toJsonSchema(SpriteFileSchema),
        prefabs: toJsonSchema(PrefabFileSchema),
        maps,
      },
      content: map(contentTypes),
      entities: map(entityTypes),
    };
  }
}

/** JSON Schemas for the editor's forms: core files, module content types and placed entity types. */
export interface EditorSchemas {
  readonly core: Readonly<Record<string, Record<string, unknown>>>;
  readonly content: Readonly<Record<string, Record<string, unknown>>>;
  readonly entities: Readonly<Record<string, Record<string, unknown>>>;
}

const shapeOf = (m: {
  width: number;
  height: number;
  floors: readonly number[];
  layers: readonly unknown[];
  tilesets: readonly string[];
}): string => JSON.stringify([m.width, m.height, m.floors, m.layers, m.tilesets]);
