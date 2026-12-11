import type { Problem } from '@flagstone-engine/schema';
import type { JSX } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Json } from './json-schema.ts';
import { defaultValue } from './json-schema.ts';
import { refIds } from './map-view.ts';
import {
  type EditorGame,
  type EditorMap,
  type EditorTileset,
  firstGids,
  type JsonSchema,
  type TileProps,
} from './model.ts';
import { SchemaForm } from './schema-form.tsx';
import type { EditorStore } from './store.ts';
import { clipToPrefab, copyArea } from './tools.ts';

const NAME = /^[a-z0-9_-]+$/;

/** Props that make a list row or card act as a button: click, Enter or Space. */
function pressable(action: () => void): {
  role: 'button';
  tabIndex: number;
  onClick: () => void;
  onKeyDown: (e: KeyboardEvent) => void;
} {
  return {
    role: 'button',
    tabIndex: 0,
    onClick: action,
    onKeyDown: (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        action();
      }
    },
  };
}

/** Where a tile sits in its tileset image. */
function tileOrigin(t: EditorTileset, tileSize: number, index: number): { x: number; y: number } {
  const col = index % t.columns;
  const row = Math.floor(index / t.columns);
  return { x: t.margin + col * (tileSize + t.spacing), y: t.margin + row * (tileSize + t.spacing) };
}

/** A small picture of one tile. */
export function TileSwatch(props: {
  game: EditorGame;
  tileset: EditorTileset;
  index: number;
  scale?: number;
}): JSX.Element {
  const ts = props.game.tileSize;
  const scale = props.scale ?? 2;
  const o = tileOrigin(props.tileset, ts, props.index);
  const rows = Math.ceil(props.tileset.count / props.tileset.columns);
  const w = props.tileset.margin * 2 + props.tileset.columns * ts + (props.tileset.columns - 1) * props.tileset.spacing;
  const h = props.tileset.margin * 2 + rows * ts + (rows - 1) * props.tileset.spacing;
  return (
    <span
      class="tw-ed-swatch"
      style={{
        width: `${ts * scale}px`,
        height: `${ts * scale}px`,
        backgroundImage: `url("${props.tileset.image}")`,
        backgroundSize: `${w * scale}px ${h * scale}px`,
        backgroundPosition: `-${o.x * scale}px -${o.y * scale}px`,
      }}
    />
  );
}

// ---------------------------------------------------------------- Tiles

/** Tileset panel: pick tiles or blocks for the brush, edit per-tile properties, prefabs. */
export function TilesPanel({ store }: { store: EditorStore }): JSX.Element | null {
  const game = store.game.value;
  const map = store.map.value;
  if (game === null || map === null) return null;
  const tileset = game.tilesets.find((t) => t.id === store.tilesetId.value) ?? game.tilesets[0];
  return (
    <div class="tw-ed-panel" data-panel="tiles">
      <div class="tw-ed-row">
        <select
          data-control="tileset"
          value={tileset?.id ?? ''}
          onChange={(e) => {
            store.tilesetId.value = e.currentTarget.value;
            store.tileIndex.value = null;
          }}
        >
          {game.tilesets.map((t) => (
            <option key={t.id} value={t.id}>
              {t.id}
              {map.meta.tilesets.includes(t.id) ? '' : ' (not on this map)'}
            </option>
          ))}
        </select>
      </div>
      {tileset !== undefined && <TilesetSheet store={store} game={game} map={map} tileset={tileset} />}
      {tileset !== undefined && store.tileIndex.value !== null && (
        <TileProperties
          key={`${tileset.id}/${store.tileIndex.value}`}
          store={store}
          game={game}
          tileset={tileset}
          index={store.tileIndex.value}
        />
      )}
      <Prefabs store={store} game={game} map={map} />
    </div>
  );
}

function TilesetSheet(props: {
  store: EditorStore;
  game: EditorGame;
  map: EditorMap;
  tileset: EditorTileset;
}): JSX.Element {
  const { store, game, map, tileset } = props;
  const ts = game.tileSize;
  const rows = Math.ceil(tileset.count / tileset.columns);
  const width = tileset.margin * 2 + tileset.columns * ts + (tileset.columns - 1) * tileset.spacing;
  const height = tileset.margin * 2 + rows * ts + (rows - 1) * tileset.spacing;
  const scale = Math.max(1, Math.min(3, Math.floor(330 / width)));
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const first = firstGids(game, map.meta.tilesets).get(tileset.id);
  const indexAt = (e: MouseEvent): number => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const col = Math.floor(((e.clientX - rect.left) / scale - tileset.margin) / (ts + tileset.spacing));
    const row = Math.floor(((e.clientY - rect.top) / scale - tileset.margin) / (ts + tileset.spacing));
    return Math.min(
      tileset.count - 1,
      Math.max(0, row * tileset.columns + Math.min(tileset.columns - 1, Math.max(0, col))),
    );
  };
  const finish = (a: number, b: number): void => {
    store.tileIndex.value = b;
    if (first === undefined) {
      store.status.value = `${tileset.id} is not one of this map's tilesets; add it to the map to paint with it.`;
      return;
    }
    const c0 = Math.min(a % tileset.columns, b % tileset.columns);
    const c1 = Math.max(a % tileset.columns, b % tileset.columns);
    const r0 = Math.min(Math.floor(a / tileset.columns), Math.floor(b / tileset.columns));
    const r1 = Math.max(Math.floor(a / tileset.columns), Math.floor(b / tileset.columns));
    const tiles: number[][] = [];
    for (let r = r0; r <= r1; r++) {
      const row: number[] = [];
      for (let c = c0; c <= c1; c++) {
        const index = r * tileset.columns + c;
        row.push(index < tileset.count ? first + index : 0);
      }
      tiles.push(row);
    }
    store.brush.value = { width: c1 - c0 + 1, height: r1 - r0 + 1, tiles };
    if (store.tool.value !== 'rect' && store.tool.value !== 'fill') store.tool.value = 'brush';
  };
  const brush = store.brush.value;
  const picked: { x: number; y: number }[] = [];
  if (first !== undefined)
    for (const row of brush.tiles)
      for (const gid of row) {
        const index = gid - first;
        if (index >= 0 && index < tileset.count) picked.push(tileOrigin(tileset, ts, index));
      }
  const blocked = Object.entries(tileset.tiles)
    .filter(([, p]) => p.blocksMove)
    .map(([i]) => tileOrigin(tileset, ts, Number(i)));
  return (
    <div
      role="application"
      aria-label={`Tiles of ${tileset.id}`}
      class="tw-ed-sheet"
      data-sheet={tileset.id}
      style={{
        width: `${width * scale}px`,
        height: `${height * scale}px`,
        backgroundImage: `url("${tileset.image}")`,
        backgroundSize: `${width * scale}px ${height * scale}px`,
      }}
      onMouseDown={(e) => {
        const i = indexAt(e);
        setDrag({ a: i, b: i });
      }}
      onMouseMove={(e) => {
        if (drag !== null) setDrag({ a: drag.a, b: indexAt(e) });
      }}
      onMouseUp={(e) => {
        const b = indexAt(e);
        finish(drag?.a ?? b, b);
        setDrag(null);
      }}
    >
      {store.overlay.value === 'collision' &&
        blocked.map((o) => (
          <span
            key={`b${o.x}_${o.y}`}
            class="tw-ed-blocked"
            style={{
              left: `${o.x * scale}px`,
              top: `${o.y * scale}px`,
              width: `${ts * scale}px`,
              height: `${ts * scale}px`,
            }}
          />
        ))}
      {picked.map((o) => (
        <span
          key={`p${o.x}_${o.y}`}
          class="tw-ed-pick"
          style={{
            left: `${o.x * scale}px`,
            top: `${o.y * scale}px`,
            width: `${ts * scale}px`,
            height: `${ts * scale}px`,
          }}
        />
      ))}
    </div>
  );
}

/** Per-tile flags, tags and animation of one tile, saved into the tileset file. */
function TileProperties(props: {
  store: EditorStore;
  game: EditorGame;
  tileset: EditorTileset;
  index: number;
}): JSX.Element {
  const { store, game, tileset, index } = props;
  const stored: TileProps = tileset.value.tiles[String(index)] ?? {};
  const [draft, setDraft] = useState<TileProps>(stored);
  const [frame, setFrame] = useState(0);
  const animation = draft.animation ?? [];
  useEffect(() => {
    if (animation.length === 0) return;
    const total = animation.reduce((n, f) => n + f.ms, 0);
    const timer = setInterval(() => {
      const t = performance.now() % Math.max(1, total);
      let acc = 0;
      for (let i = 0; i < animation.length; i++) {
        acc += animation[i]?.ms ?? 0;
        if (t < acc) {
          setFrame(i);
          return;
        }
      }
    }, 50);
    return () => clearInterval(timer);
  }, [JSON.stringify(animation)]);
  const set = (patch: Partial<TileProps>): void => setDraft({ ...draft, ...patch });
  const save = (): void => {
    const tiles: Record<string, TileProps> = { ...tileset.value.tiles };
    const clean: Record<string, unknown> = { ...draft };
    if (clean['animation'] !== undefined && (draft.animation ?? []).length === 0) delete clean['animation'];
    tiles[String(index)] = clean as TileProps;
    void store.edit(
      [{ op: 'putContent', type: 'tilesets', id: tileset.id, value: { ...tileset.value, tiles } }],
      `Tile ${index} of ${tileset.id}`,
    );
  };
  const shown = animation.length > 0 ? (animation[frame]?.tile ?? index) : index;
  return (
    <div class="tw-ed-fields" data-tile-props={String(index)}>
      <div class="tw-ed-row">
        <TileSwatch game={game} tileset={tileset} index={shown} scale={3} />
        <strong>
          Tile {index} of {tileset.id}
        </strong>
      </div>
      <label class="tw-ed-row">
        <input
          data-field="blocksMove"
          type="checkbox"
          checked={draft.blocksMove === true}
          onChange={(e) => set({ blocksMove: e.currentTarget.checked })}
        />
        blocks movement
      </label>
      <label class="tw-ed-row">
        <input
          data-field="blocksSight"
          type="checkbox"
          checked={draft.blocksSight === true}
          onChange={(e) => set({ blocksSight: e.currentTarget.checked })}
        />
        blocks sight
      </label>
      <label class="tw-ed-row">
        <input
          data-field="tall"
          type="checkbox"
          checked={draft.tall === true}
          onChange={(e) => set({ tall: e.currentTarget.checked })}
        />
        tall (drawn with sprites)
      </label>
      <label class="tw-ed-row">
        move cost
        <input
          data-field="moveCost"
          type="number"
          step="any"
          min="0.1"
          style={{ width: '70px' }}
          value={draft.moveCost === undefined ? '' : String(draft.moveCost)}
          placeholder="1"
          onInput={(e) => {
            const v = e.currentTarget.value;
            const { moveCost: _m, ...rest } = draft;
            setDraft(v === '' ? rest : { ...rest, moveCost: Number(v) });
          }}
        />
      </label>
      <label class="tw-ed-row">
        tags
        <input
          data-field="tags"
          type="text"
          value={(draft.tags ?? []).join(', ')}
          placeholder="water, safe_zone"
          onInput={(e) => {
            const tags = e.currentTarget.value
              .split(',')
              .map((t) => t.trim())
              .filter((t) => t !== '');
            const { tags: _t, ...rest } = draft;
            setDraft(tags.length === 0 ? rest : { ...rest, tags });
          }}
        />
      </label>
      <h3>Animation</h3>
      {animation.map((f, i) => (
        <div class="tw-ed-row" key={String(i)} data-frame={String(i)}>
          <TileSwatch game={game} tileset={tileset} index={f.tile} />
          tile
          <input
            type="number"
            min="0"
            max={String(tileset.count - 1)}
            style={{ width: '60px' }}
            value={String(f.tile)}
            onInput={(e) =>
              set({ animation: animation.map((g, j) => (j === i ? { ...g, tile: Number(e.currentTarget.value) } : g)) })
            }
          />
          ms
          <input
            type="number"
            min="1"
            style={{ width: '70px' }}
            value={String(f.ms)}
            onInput={(e) =>
              set({ animation: animation.map((g, j) => (j === i ? { ...g, ms: Number(e.currentTarget.value) } : g)) })
            }
          />
          <button
            type="button"
            class="tw-ed-small"
            onClick={() => set({ animation: animation.filter((_, j) => j !== i) })}
          >
            x
          </button>
        </div>
      ))}
      <div class="tw-ed-row">
        <button
          type="button"
          class="tw-ed-small"
          data-action="add-frame"
          onClick={() =>
            set({
              animation: [
                ...animation,
                {
                  tile:
                    animation.length === 0 ? index : Math.min(tileset.count - 1, (animation.at(-1)?.tile ?? index) + 1),
                  ms: animation.at(-1)?.ms ?? 300,
                },
              ],
            })
          }
        >
          + Frame
        </button>
        <button
          type="button"
          data-action="save-tile"
          onClick={save}
          disabled={JSON.stringify(draft) === JSON.stringify(stored)}
        >
          Save tile
        </button>
      </div>
    </div>
  );
}

function Prefabs(props: { store: EditorStore; game: EditorGame; map: EditorMap }): JSX.Element {
  const { store, game, map } = props;
  const [name, setName] = useState('');
  const sel = store.selection.value;
  const save = (): void => {
    if (sel === null) return;
    const layers = store.selectAllLayers.value ? map.meta.layers.map((l) => l.id) : [store.layer.value];
    const clip = copyArea(map, store.floor.value, layers, sel);
    const value = clipToPrefab(game, map, clip);
    void store
      .edit([{ op: 'putContent', type: 'prefabs', id: `${game.id}:${name}`, value }], `Save prefab ${name}`)
      .then((ok) => {
        if (ok) {
          store.stampPrefab.value = `${game.id}:${name}`;
          setName('');
        }
      });
  };
  return (
    <div class="tw-ed-fields" data-prefabs="">
      <h3>Prefabs</h3>
      <ul class="tw-ed-list">
        {game.prefabs.map((p) => (
          <li
            key={p.id}
            data-prefab={p.id}
            class={store.stampPrefab.value === p.id ? 'tw-ed-sel' : ''}
            {...pressable(() => {
              store.stampPrefab.value = p.id;
              store.tool.value = 'stamp';
            })}
          >
            {p.id}
            <span class="tw-ed-dim">
              {p.value.width}x{p.value.height}
            </span>
          </li>
        ))}
        {game.prefabs.length === 0 && <li class="tw-ed-dim">No prefabs yet.</li>}
      </ul>
      <div class="tw-ed-row">
        <input
          data-control="prefab-name"
          type="text"
          placeholder="name"
          value={name}
          onInput={(e) => setName(e.currentTarget.value.trim())}
        />
        <button
          type="button"
          data-action="save-prefab"
          disabled={sel === null || !NAME.test(name) || game.prefabs.some((p) => p.id === `${game.id}:${name}`)}
          title={sel === null ? 'Select an area with the select tool (S) first.' : ''}
          onClick={save}
        >
          Save selection as prefab
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Entities

/** Entity palette, the map's entities, and the selected entity's property form. */
export function EntitiesPanel({ store }: { store: EditorStore }): JSX.Element | null {
  const game = store.game.value;
  const map = store.map.value;
  const schemas = store.schemas.value;
  if (game === null || map === null) return null;
  const selected = map.entities.find((e) => e.id === store.selectedEntity.value);
  return (
    <div class="tw-ed-panel" data-panel="entities">
      <h3>Place</h3>
      <div class="tw-ed-row">
        <select
          data-control="entity-type"
          value={store.placeType.value}
          onChange={(e) => (store.placeType.value = e.currentTarget.value)}
        >
          {game.entityTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button
          type="button"
          class={store.tool.value === 'entity' ? 'tw-ed-on' : ''}
          onClick={() => (store.tool.value = 'entity')}
        >
          Place / move (N)
        </button>
      </div>
      <span class="tw-ed-help">
        {typeof schemas?.entities[store.placeType.value]?.['description'] === 'string'
          ? String(schemas.entities[store.placeType.value]?.['description'])
          : ''}
      </span>
      <h3>On this map ({map.entities.length})</h3>
      <ul class="tw-ed-list" data-entity-list="">
        {map.entities.map((e) => (
          <li
            key={e.id}
            data-entity={e.id}
            class={e.id === store.selectedEntity.value ? 'tw-ed-sel' : ''}
            {...pressable(() => {
              store.selectedEntity.value = e.id;
              store.jump(e.x, e.y, e.floor);
            })}
          >
            {e.id}
            <span class="tw-ed-dim">
              {e.type} ({e.x}, {e.y}
              {e.floor === 0 ? '' : `, floor ${e.floor}`})
            </span>
          </li>
        ))}
      </ul>
      {selected !== undefined && schemas !== null && (
        <EntityForm
          key={`${map.id}/${selected.id}/${store.snapshot.value?.version ?? 0}`}
          store={store}
          game={game}
          map={map}
          schema={schemas.entities[selected.type] ?? {}}
          id={selected.id}
        />
      )}
    </div>
  );
}

function EntityForm(props: {
  store: EditorStore;
  game: EditorGame;
  map: EditorMap;
  schema: JsonSchema;
  id: string;
}): JSX.Element | null {
  const { store, game, map, schema } = props;
  const entity = map.entities.find((e) => e.id === props.id);
  const [draft, setDraft] = useState(() => (entity === undefined ? null : structuredClone(entity)));
  if (entity === undefined || draft === null) return null;
  const refs = (t: string): string[] => refIds(game, t);
  const changed = JSON.stringify(draft) !== JSON.stringify(entity);
  const save = (): void => {
    const ops =
      draft.id === entity.id
        ? [
            {
              op: 'updateEntity' as const,
              mapId: map.id,
              id: entity.id,
              patch: { x: draft.x, y: draft.y, floor: draft.floor, props: draft.props },
            },
          ]
        : [
            { op: 'removeEntity' as const, mapId: map.id, id: entity.id },
            { op: 'addEntity' as const, mapId: map.id, entity: draft, index: map.entities.indexOf(entity) },
          ];
    void store.edit(ops, `Edit ${entity.id}`).then((ok) => {
      if (ok) store.selectedEntity.value = draft.id;
    });
  };
  const num = (key: 'x' | 'y' | 'floor', value: string): void => setDraft({ ...draft, [key]: Number(value) });
  return (
    <div class="tw-ed-fields" data-entity-form={entity.id}>
      <h3>
        {entity.type} {entity.id}
      </h3>
      <label class="tw-ed-row">
        id
        <input
          data-field="/id"
          type="text"
          value={draft.id}
          onInput={(e) => setDraft({ ...draft, id: e.currentTarget.value })}
        />
      </label>
      <div class="tw-ed-row">
        x{' '}
        <input
          data-field="/x"
          type="number"
          style={{ width: '60px' }}
          value={String(draft.x)}
          onInput={(e) => num('x', e.currentTarget.value)}
        />
        y{' '}
        <input
          data-field="/y"
          type="number"
          style={{ width: '60px' }}
          value={String(draft.y)}
          onInput={(e) => num('y', e.currentTarget.value)}
        />
        floor
        <select value={String(draft.floor)} onChange={(e) => num('floor', e.currentTarget.value)}>
          {map.meta.floors.map((f) => (
            <option key={String(f)} value={String(f)}>
              {f}
            </option>
          ))}
        </select>
      </div>
      <SchemaForm
        schema={schema}
        root={schema}
        value={draft.props}
        refs={refs}
        path="/props"
        onChange={(v) => setDraft({ ...draft, props: (v ?? {}) as Record<string, unknown> })}
      />
      <div class="tw-ed-row">
        <button type="button" data-action="save-entity" disabled={!changed} onClick={save}>
          Save
        </button>
        <button type="button" disabled={!changed} onClick={() => setDraft(structuredClone(entity))}>
          Revert
        </button>
        <button
          type="button"
          class="tw-ed-danger"
          data-action="delete-entity"
          onClick={() =>
            void store
              .edit([{ op: 'removeEntity', mapId: map.id, id: entity.id }], `Delete ${entity.id}`)
              .then((ok) => {
                if (ok) store.selectedEntity.value = null;
              })
          }
        >
          Delete
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Content

const CORE_TYPES = ['tilesets', 'sprites', 'prefabs'];

interface Item {
  readonly id: string;
  readonly file: string;
  readonly raw: unknown;
}

function itemsOf(game: EditorGame, type: string): Item[] {
  if (type === 'tilesets') return game.tilesets.map((t) => ({ id: t.id, file: t.file, raw: t.value }));
  if (type === 'prefabs') return game.prefabs.map((p) => ({ id: p.id, file: p.file, raw: p.value }));
  if (type === 'sprites') return game.sprites.map((s) => ({ id: s.id, file: s.file, raw: s.value }));
  return (game.content[type] ?? []).map((e) => ({
    id: e.id,
    file: e.path === '/' ? e.file : `${e.file}#${e.path}`,
    raw: e.raw,
  }));
}

/** A stored object without the keys the file adds around it (`id`, `$schema`). */
const body = (raw: unknown): Record<string, unknown> => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const { id: _id, $schema: _schema, ...rest } = raw as Record<string, unknown>;
  return rest;
};

/** Content browser: list, search, create, edit, duplicate and delete any content type through generated forms. */
export function ContentPanel({ store }: { store: EditorStore }): JSX.Element | null {
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const game = store.game.value;
  const schemas = store.schemas.value;
  if (game === null || schemas === null) return null;
  const types = [...game.contentTypes, ...CORE_TYPES];
  const focus = store.contentFocus.value ?? { type: types[0] ?? 'tilesets', id: null };
  const items = itemsOf(game, focus.type).filter((i) => i.id.includes(query.trim()));
  const schema = schemas.content[focus.type] ?? schemas.core[focus.type] ?? {};
  const current = itemsOf(game, focus.type).find((i) => i.id === focus.id);
  const refs = (t: string): string[] => refIds(game, t);
  const create = (): void => {
    const id = `${game.id}:${name}`;
    const value = defaultValue(schema, schema, refs);
    void store.edit([{ op: 'putContent', type: focus.type, id, value }], `New ${focus.type} ${name}`).then((ok) => {
      if (ok) {
        store.contentFocus.value = { type: focus.type, id };
        setName('');
      }
    });
  };
  return (
    <div class="tw-ed-panel" data-panel="content">
      <div class="tw-ed-row">
        <select
          data-control="content-type"
          value={focus.type}
          onChange={(e) => (store.contentFocus.value = { type: e.currentTarget.value, id: null })}
        >
          {types.map((t) => (
            <option key={t} value={t}>
              {t} ({itemsOf(game, t).length})
            </option>
          ))}
        </select>
        <input
          data-control="content-search"
          type="search"
          placeholder="search"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <ul class="tw-ed-list" data-content-list={focus.type}>
        {items.map((i) => (
          <li
            key={i.id}
            data-content={i.id}
            class={i.id === focus.id ? 'tw-ed-sel' : ''}
            {...pressable(() => (store.contentFocus.value = { type: focus.type, id: i.id }))}
          >
            {i.id}
            <span class="tw-ed-dim">{i.file.replace(/^content\//, '')}</span>
          </li>
        ))}
      </ul>
      {focus.type !== 'tilesets' && focus.type !== 'sprites' && (
        <div class="tw-ed-row">
          <input
            data-control="content-name"
            type="text"
            placeholder="new name"
            value={name}
            onInput={(e) => setName(e.currentTarget.value.trim())}
          />
          <button
            type="button"
            data-action="new-content"
            disabled={!NAME.test(name) || itemsOf(game, focus.type).some((i) => i.id === `${game.id}:${name}`)}
            onClick={create}
          >
            New {focus.type}
          </button>
        </div>
      )}
      {current !== undefined && (
        <ContentEditor
          key={`${focus.type}/${current.id}/${JSON.stringify(current.raw)}`}
          store={store}
          game={game}
          type={focus.type}
          item={current}
          schema={schema}
        />
      )}
    </div>
  );
}

function ContentEditor(props: {
  store: EditorStore;
  game: EditorGame;
  type: string;
  item: Item;
  schema: JsonSchema;
}): JSX.Element {
  const { store, game, type, item, schema } = props;
  const original = useMemo(() => body(item.raw), [item.raw]);
  const [draft, setDraft] = useState<Record<string, unknown>>(original);
  const [mode, setMode] = useState<'form' | 'json'>('form');
  const [text, setText] = useState(JSON.stringify(original, null, 2));
  const [textError, setTextError] = useState('');
  const [copyName, setCopyName] = useState('');
  const refs = (t: string): string[] => refIds(game, t);
  const changed = JSON.stringify(draft) !== JSON.stringify(original);
  const setBoth = (v: Record<string, unknown>): void => {
    setDraft(v);
    setText(JSON.stringify(v, null, 2));
  };
  return (
    <div class="tw-ed-fields" data-content-form={item.id}>
      <h3>{item.id}</h3>
      <span class="tw-ed-help">{item.file}</span>
      <div class="tw-ed-row">
        <button type="button" class={mode === 'form' ? 'tw-ed-on' : ''} onClick={() => setMode('form')}>
          Form
        </button>
        <button
          type="button"
          data-action="json-mode"
          class={mode === 'json' ? 'tw-ed-on' : ''}
          onClick={() => setMode('json')}
        >
          JSON
        </button>
      </div>
      {mode === 'form' ? (
        <SchemaForm
          schema={schema}
          root={schema}
          value={draft}
          refs={refs}
          path=""
          onChange={(v) => setBoth((v ?? {}) as Record<string, unknown>)}
        />
      ) : (
        <>
          <textarea
            data-field="json"
            rows={16}
            value={text}
            onInput={(e) => {
              const t = e.currentTarget.value;
              setText(t);
              try {
                const parsed: unknown = JSON.parse(t);
                if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
                  throw new Error('Expected a JSON object.');
                setDraft(parsed as Record<string, unknown>);
                setTextError('');
              } catch (error) {
                setTextError(error instanceof Error ? error.message : String(error));
              }
            }}
          />
          {textError !== '' && <span class="tw-ed-refused">{textError}</span>}
        </>
      )}
      <div class="tw-ed-row">
        <button
          type="button"
          data-action="save-content"
          disabled={!changed || textError !== ''}
          onClick={() =>
            void store.edit([{ op: 'putContent', type, id: item.id, value: draft as Json }], `Edit ${item.id}`)
          }
        >
          Save
        </button>
        <button type="button" disabled={!changed} onClick={() => setBoth(original)}>
          Revert
        </button>
        <button
          type="button"
          class="tw-ed-danger"
          data-action="delete-content"
          onClick={() =>
            void store.edit([{ op: 'removeContent', type, id: item.id }], `Delete ${item.id}`).then((ok) => {
              if (ok) store.contentFocus.value = { type, id: null };
            })
          }
        >
          Delete
        </button>
      </div>
      {type !== 'tilesets' && type !== 'sprites' && (
        <div class="tw-ed-row">
          <input
            type="text"
            placeholder="copy name"
            value={copyName}
            onInput={(e) => setCopyName(e.currentTarget.value.trim())}
          />
          <button
            type="button"
            data-action="duplicate-content"
            disabled={!NAME.test(copyName)}
            onClick={() => {
              const id = `${game.id}:${copyName}`;
              void store
                .edit([{ op: 'putContent', type, id, value: draft as Json }], `Duplicate ${item.id}`)
                .then((ok) => {
                  if (ok) {
                    store.contentFocus.value = { type, id };
                    setCopyName('');
                  }
                });
            }}
          >
            Duplicate
          </button>
        </div>
      )}
      {store.refused.value.length > 0 && (
        <div class="tw-ed-refused" data-refused="">
          {store.refused.value.map((p) => (
            <div key={`${p.code}${p.path}`}>
              {p.code} {p.path}: {p.message} {p.fix}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Problems

/** Where a problem is, for jumping to it. */
export function locate(
  game: EditorGame,
  p: Problem,
):
  | { kind: 'entity'; map: string; id: string }
  | { kind: 'cell'; map: string; x: number; y: number; floor: number }
  | { kind: 'map'; map: string }
  | { kind: 'content'; type: string; id: string }
  | null {
  const file = p.file;
  if (file === undefined) return null;
  for (const map of game.maps) {
    if (!file.startsWith(`${map.dir}/`)) continue;
    if (file === `${map.dir}/entities.json`) {
      const index = Number(/^\/(\d+)/.exec(p.path)?.[1] ?? Number.NaN);
      const entity = map.entities[index];
      return entity === undefined ? { kind: 'map', map: map.id } : { kind: 'entity', map: map.id, id: entity.id };
    }
    const chunk = /chunks\/(-?\d+)\/(\d+)_(\d+)\.json$/.exec(file);
    if (chunk !== null) {
      const row = Number(/^\/layers\/[^/]+\/(\d+)/.exec(p.path)?.[1] ?? 0);
      const col = Number(/^\/layers\/[^/]+\/\d+\/(\d+)/.exec(p.path)?.[1] ?? 0);
      return {
        kind: 'cell',
        map: map.id,
        floor: Number(chunk[1]),
        x: Number(chunk[2]) * 32 + col,
        y: Number(chunk[3]) * 32 + row,
      };
    }
    return { kind: 'map', map: map.id };
  }
  const tileset = game.tilesets.find((t) => t.file === file);
  if (tileset !== undefined) return { kind: 'content', type: 'tilesets', id: tileset.id };
  const prefab = game.prefabs.find((x) => x.file === file);
  if (prefab !== undefined) return { kind: 'content', type: 'prefabs', id: prefab.id };
  for (const [type, entries] of Object.entries(game.content)) {
    const hit = entries.find(
      (e) => e.file === file && (e.path === '/' || p.path === e.path || p.path.startsWith(`${e.path}/`)),
    );
    if (hit !== undefined) return { kind: 'content', type, id: hit.id };
  }
  return null;
}

/** Live validation results; clicking one jumps to what it names. */
export function ProblemsPanel({ store }: { store: EditorStore }): JSX.Element | null {
  const game = store.game.value;
  const problems = store.snapshot.value?.problems ?? [];
  const go = (p: Problem): void => {
    if (game === null) return;
    const at = locate(game, p);
    if (at === null) {
      store.status.value = `${p.code}: ${p.message}`;
      return;
    }
    if (at.kind === 'content') {
      store.contentFocus.value = { type: at.type, id: at.id };
      store.panel.value = 'content';
      return;
    }
    if (store.mapId.value !== at.map) store.openMap(at.map);
    if (at.kind === 'entity') {
      const e = game.maps.find((m) => m.id === at.map)?.entities.find((x) => x.id === at.id);
      store.selectedEntity.value = at.id;
      store.panel.value = 'entities';
      if (e !== undefined) store.jump(e.x, e.y, e.floor);
    } else if (at.kind === 'cell') store.jump(at.x, at.y, at.floor);
  };
  return (
    <div class="tw-ed-panel" data-panel="problems">
      {problems.length === 0 && <p data-no-problems="">No problems. `flagstone validate` would pass.</p>}
      {problems.map((p, i) => (
        <div
          key={String(i)}
          class={p.severity === 'warning' ? 'tw-ed-problem tw-ed-warning' : 'tw-ed-problem'}
          data-problem={p.code}
          {...pressable(() => go(p))}
        >
          <strong>{p.code}</strong> {p.message}
          <small>
            {p.file ?? ''}
            {p.line === undefined ? '' : `:${p.line}`} {p.path}
          </small>
          <small>Fix: {p.fix}</small>
        </div>
      ))}
    </div>
  );
}
