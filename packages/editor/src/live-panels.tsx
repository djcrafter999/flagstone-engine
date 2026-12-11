import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type { AdminQuery } from './api.ts';
import type { Json } from './json-schema.ts';
import { refIds } from './map-view.ts';
import type { EditorMap } from './model.ts';
import { SchemaForm } from './schema-form.tsx';
import type { EditorStore } from './store.ts';

// ---------------------------------------------------------------- Map settings

/** The parts of map.json a running world cannot change without a restart. */
const SHAPE = ['width', 'height', 'floors', 'layers', 'tilesets'];

/**
 * Settings of the open map (`map.json`: persistence, instance policy,
 * properties, size, floors, layers, tilesets) through `setMapProps`, and
 * "New map" through `putContent maps`.
 */
export function MapPanel({ store }: { store: EditorStore }): JSX.Element | null {
  const game = store.game.value;
  const map = store.template.value;
  const schema = store.schemas.value?.core['maps'];
  if (game === null || map === null || schema === undefined) return null;
  return (
    <div class="tw-ed-panel" data-map-panel={map.id}>
      <MapSettings key={`${map.id}:${store.snapshot.value?.version ?? 0}`} store={store} map={map} />
      <NewMap store={store} />
    </div>
  );
}

function MapSettings({ store, map }: { store: EditorStore; map: EditorMap }): JSX.Element | null {
  const game = store.game.value;
  const schema = store.schemas.value?.core['maps'];
  const [draft, setDraft] = useState<Record<string, unknown>>(
    () => structuredClone(map.meta) as unknown as Record<string, unknown>,
  );
  if (game === null || schema === undefined) return null;
  const changed = JSON.stringify(draft) !== JSON.stringify(map.meta);
  const shape = SHAPE.some(
    (k) => JSON.stringify(draft[k]) !== JSON.stringify((map.meta as unknown as Record<string, unknown>)[k]),
  );
  const save = (): void => {
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(draft))
      if (JSON.stringify(v) !== JSON.stringify((map.meta as unknown as Record<string, unknown>)[k])) patch[k] = v;
    void store.edit([{ op: 'setMapProps', mapId: map.id, patch }], `Settings of ${map.id}`);
  };
  return (
    <div class="tw-ed-fields">
      <h3>Settings of {map.id}</h3>
      <SchemaForm
        schema={schema}
        root={schema}
        value={draft}
        refs={(t) => refIds(game, t)}
        path=""
        onChange={(v) => setDraft((v ?? {}) as Record<string, unknown>)}
      />
      {shape && (
        <div class="tw-ed-help">
          Size, floors, layers and tilesets apply after the world restarts (`flagstone dev` rebuilds it).
        </div>
      )}
      <div class="tw-ed-row">
        <button type="button" data-action="save-map" disabled={!changed} onClick={save}>
          Save
        </button>
        <button
          type="button"
          disabled={!changed}
          onClick={() => setDraft(structuredClone(map.meta) as unknown as Record<string, unknown>)}
        >
          Revert
        </button>
      </div>
    </div>
  );
}

function NewMap({ store }: { store: EditorStore }): JSX.Element | null {
  const game = store.game.value;
  const map = store.template.value;
  const [name, setName] = useState('');
  const [size, setSize] = useState('32x32');
  if (game === null || map === null) return null;
  const create = (): void => {
    const m = /^(\d+)x(\d+)$/.exec(size);
    if (m === null || !/^[a-z0-9_-]+$/.test(name)) {
      store.status.value = 'Name: lowercase letters, digits, _ or -; size: WIDTHxHEIGHT.';
      return;
    }
    const id = `${game.id}:${name}`;
    const value = {
      map: {
        width: Number(m[1]),
        height: Number(m[2]),
        floors: [0],
        tilesets: [...map.meta.tilesets],
        layers: [...map.meta.layers],
      },
    };
    void store.edit([{ op: 'putContent', type: 'maps', id, value }], `New map ${name}`).then((ok) => {
      if (ok) {
        setName('');
        store.status.value = `Made ${id}; it opens in the running world after the rebuild.`;
      }
    });
  };
  return (
    <div class="tw-ed-fields">
      <h3>New map</h3>
      <div class="tw-ed-row">
        <input
          data-field="new-map-name"
          placeholder="name"
          value={name}
          onInput={(e) => setName(e.currentTarget.value)}
        />
        <input
          data-field="new-map-size"
          style={{ width: '70px' }}
          value={size}
          onInput={(e) => setSize(e.currentTarget.value)}
        />
        <button type="button" data-action="new-map" onClick={create}>
          Create
        </button>
      </div>
      <div class="tw-ed-help">Uses the open map's tilesets and layers.</div>
    </div>
  );
}

// ---------------------------------------------------------------- Admin panel

interface PlayerRow {
  readonly name: string;
  readonly account: string;
  readonly role: string;
  readonly online: boolean;
  readonly mapId: string;
  readonly instance: string;
  readonly x: number | null;
  readonly y: number | null;
  readonly floor: number | null;
  readonly idleSeconds: number;
}

const VIEWS: readonly { what: AdminQuery; label: string }[] = [
  { what: 'players', label: 'Players' },
  { what: 'instances', label: 'Instances' },
  { what: 'audit', label: 'Audit log' },
  { what: 'edits', label: 'Edits' },
  { what: 'stats', label: 'Stats' },
];

const time = (ms: number): string => new Date(ms).toLocaleString();

/**
 * The web admin panel (06-editor.md, D20): online players with kick, mute,
 * ban and "go to", instances, the audit and edit logs, server stats.
 * Actions run the server's admin commands as this account.
 */
export function AdminPanel({ store }: { store: EditorStore }): JSX.Element {
  const [what, setWhat] = useState<AdminQuery>('players');
  const [data, setData] = useState<unknown>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    void store.api.query(what).then((d) => live && setData(d));
    return () => {
      live = false;
    };
  }, [what, n]);
  useEffect(() => {
    // Players and stats change by themselves: refresh them now and then.
    if (what !== 'players' && what !== 'stats') return;
    const timer = setInterval(() => setN((x) => x + 1), 3000);
    return () => clearInterval(timer);
  }, [what]);
  const run = async (line: string): Promise<void> => {
    const r = await store.api.command(line);
    store.status.value = `${line}: ${r.output}`;
    setN((x) => x + 1);
  };
  return (
    <div class="tw-ed-panel" data-admin-panel={what}>
      <div class="tw-ed-row">
        {VIEWS.map((v) => (
          <button
            type="button"
            key={v.what}
            data-admin-view={v.what}
            class={what === v.what ? 'tw-ed-on tw-ed-small' : 'tw-ed-small'}
            onClick={() => {
              setData(null);
              setWhat(v.what);
            }}
          >
            {v.label}
          </button>
        ))}
      </div>
      {data === null ? <div>Loading...</div> : <AdminView store={store} what={what} data={data} run={run} />}
    </div>
  );
}

function AdminView(props: {
  store: EditorStore;
  what: AdminQuery;
  data: unknown;
  run: (line: string) => Promise<void>;
}): JSX.Element {
  const { store, what, data, run } = props;
  if (what === 'players') {
    const rows = data as PlayerRow[];
    if (rows.length === 0) return <div class="tw-ed-help">Nobody is playing.</div>;
    return (
      <ul class="tw-ed-list" style={{ maxHeight: 'none' }}>
        {rows.map((p) => (
          <li key={p.name} data-player={p.name} style={{ flexDirection: 'column', cursor: 'default' }}>
            <div class="tw-ed-row">
              <strong>{p.name}</strong>
              <span class="tw-ed-dim">
                {p.account} ({p.role}){p.online ? '' : ', away'}
              </span>
            </div>
            <div class="tw-ed-help">
              {p.instance} ({p.x}, {p.y}) floor {p.floor}, idle {p.idleSeconds} s
            </div>
            <div class="tw-ed-row">
              <button
                type="button"
                class="tw-ed-small"
                onClick={() => {
                  if (p.x === null || p.y === null) return;
                  store.openMap(p.mapId);
                  store.jump(p.x, p.y, p.floor ?? 0);
                }}
              >
                Go to
              </button>
              <button type="button" class="tw-ed-small" data-action="kick" onClick={() => void run(`kick ${p.name}`)}>
                Kick
              </button>
              <button
                type="button"
                class="tw-ed-small"
                data-action="mute"
                onClick={() => void run(`chat:mute ${p.name} 10m`)}
              >
                Mute 10m
              </button>
              <button
                type="button"
                class="tw-ed-small tw-ed-danger"
                data-action="ban"
                onClick={() => void run(`ban ${p.account} 1d`)}
              >
                Ban 1d
              </button>
            </div>
          </li>
        ))}
      </ul>
    );
  }
  if (what === 'instances') {
    const rows = data as {
      key: string;
      policy: string;
      persistence: { entities: boolean; tiles: boolean };
      players: number;
      entities: number;
      tileOverrides: number;
    }[];
    return (
      <ul class="tw-ed-list" style={{ maxHeight: 'none' }}>
        {rows.map((i) => (
          <li key={i.key} data-instance={i.key} style={{ flexDirection: 'column', cursor: 'default' }}>
            <strong>{i.key}</strong>
            <span class="tw-ed-help">
              {i.policy}; saves{' '}
              {[i.persistence.entities ? 'entities' : '', i.persistence.tiles ? 'tiles' : '']
                .filter((x) => x !== '')
                .join(' and ') || 'nothing'}
              ; {i.players} player(s), {i.entities} entities, {i.tileOverrides} tile override(s)
            </span>
          </li>
        ))}
      </ul>
    );
  }
  if (what === 'audit' || what === 'edits') {
    const rows = data as {
      id: number;
      at: number;
      actor: string;
      command?: string;
      args?: string[];
      ok?: boolean;
      result?: string;
      label?: string;
      target?: string | null;
      ops?: number;
    }[];
    if (rows.length === 0) return <div class="tw-ed-help">Nothing yet.</div>;
    return (
      <ul class="tw-ed-list" style={{ maxHeight: 'none' }} data-log={what}>
        {rows.map((r) => (
          <li key={r.id} style={{ flexDirection: 'column', cursor: 'default' }}>
            <div class="tw-ed-row">
              <strong>{r.actor}</strong>
              {what === 'audit' ? (
                <span class={r.ok === true ? '' : 'tw-ed-refused'}>
                  {r.command} {(r.args ?? []).join(' ')}
                </span>
              ) : (
                <span>
                  {r.label} ({r.ops} op(s){r.target == null ? '' : ` on ${r.target}`})
                </span>
              )}
              <span class="tw-ed-dim">{time(r.at)}</span>
            </div>
            {what === 'audit' && <span class="tw-ed-help">{r.result}</span>}
          </li>
        ))}
      </ul>
    );
  }
  const s = data as Record<string, unknown> & { ticks?: Record<string, number> };
  return (
    <table data-stats="">
      <tbody>
        {Object.entries(s).map(([k, v]) => (
          <tr key={k}>
            <td>{k}</td>
            <td>{typeof v === 'object' ? JSON.stringify(v as Json) : String(v)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
