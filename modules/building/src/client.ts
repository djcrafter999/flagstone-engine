import { defineClient, textSize } from '@flagstone-engine/client';
import type {} from '@flagstone-engine/inventory/client';
import {
  AbandonIntent,
  AllowIntent,
  BUILD_REASONS,
  Built,
  buildingModule,
  ClaimIntent,
  PlaceIntent,
  PlotHere,
  RemoveIntent,
} from './shared.ts';

/** The building module's browser API. */
export interface BuildingClientApi {
  /** The buildable picked in the build window (null: not building). */
  selected(): string | null;
  select(id: string | null): void;
}

declare module '@flagstone-engine/client' {
  interface ClientModuleApis {
    building: BuildingClientApi;
  }
}

/**
 * The build window (key U): pick a buildable, see a ghost on the tile under
 * the mouse (green in range, red too far), click to build, right-click to
 * remove your own. It shows the plot you stand in and lets you claim it and
 * allow friends.
 */
export const building = defineClient(buildingModule, (ctx): BuildingClientApi => {
  const buildables = ctx.content('buildables');
  const inventory = ctx.use('inventory');
  let selected: string | null = null;
  const toast = (text: string, color = '#ff9e9e'): void => {
    const self = ctx.self();
    if (self !== null) ctx.floatText(self, text, color, 1200);
  };
  const said = (r: { ok: boolean; code?: string }): void => {
    if (!r.ok) toast(BUILD_REASONS[r.code ?? ''] ?? r.code ?? 'No');
  };
  let refresh = (): void => {};
  const select = (id: string | null): void => {
    selected = id !== null && buildables.has(id) ? id : null;
    if (selected === null) ctx.markTiles('ghost', []);
    refresh();
  };

  const me = () => {
    const self = ctx.self();
    return self === null ? undefined : ctx.entity(self);
  };
  ctx.onFrame(() => {
    if (selected === null) return;
    const tile = ctx.pointerTile();
    const pos = me()?.position;
    if (tile === null || pos === undefined) {
      ctx.markTiles('ghost', []);
      return;
    }
    const inRange =
      tile.floor === pos.floor && Math.max(Math.abs(tile.x - pos.x), Math.abs(tile.y - pos.y)) <= ctx.config.range;
    ctx.markTiles('ghost', [tile], inRange ? '#7dff9a' : '#ff6b5e');
  });
  ctx.onTileClick((tile, button) => {
    if (selected === null) return false;
    if (button === 'primary') void ctx.send(PlaceIntent, { buildable: selected, ...tile }).then(said);
    else
      void ctx.send(RemoveIntent, tile).then((r) => {
        said(r);
        if (r.ok || r.code !== 'not_empty') return;
        // Show what is in it (also in a chest whose buildable is no container any more).
        const chest = ctx.entities().find((e) => {
          const p = e.position;
          return e.get(Built) !== undefined && p?.x === tile.x && p.y === tile.y && p.floor === tile.floor;
        });
        if (chest !== undefined) inventory.openContainer(chest.id);
      });
    return true;
  });
  ctx.onEntityClick((id) => {
    const built = ctx.entity(id)?.get(Built);
    if (built === undefined || buildables.get(built.buildable)?.container === undefined) return false;
    inventory.openContainer(id);
    return true;
  });

  const panel = ctx.panel({
    id: 'building:build',
    title: 'Build',
    key: 'KeyU',
    position: 'top-right',
    mount(el) {
      el.dataset.panel = 'building';
      el.style.cssText = `display:flex;flex-direction:column;gap:4px;min-width:200px;font-size:${textSize(12)}`;
      const plotLine = document.createElement('div');
      plotLine.dataset.plot = '';
      const plotButtons = document.createElement('div');
      plotButtons.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap';
      const list = document.createElement('div');
      list.style.cssText = 'display:flex;flex-direction:column;gap:2px';
      const hint = document.createElement('div');
      hint.style.cssText = 'opacity:.7';
      el.append(plotLine, plotButtons, list, hint);

      const button = (text: string, onClick: () => void, action: string): HTMLButtonElement => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.dataset.action = action;
        b.addEventListener('click', onClick);
        return b;
      };
      let plotKey = '';
      const showPlot = (): void => {
        const plot = me()?.get(PlotHere) ?? null;
        const key = JSON.stringify(plot);
        if (key === plotKey) return;
        plotKey = key;
        plotButtons.replaceChildren();
        if (plot === null) {
          plotLine.textContent = 'Not on a plot.';
          return;
        }
        plotLine.textContent = `Plot ${plot.name}: ${plot.owner === null ? 'unclaimed' : plot.guild ? `guild ${plot.owner}` : plot.mine ? 'yours' : `owned by ${plot.owner}`}${plot.allowed.length > 0 ? ` (allowed: ${plot.allowed.join(', ')})` : ''}`;
        if (plot.owner === null)
          plotButtons.append(button('Claim', () => void ctx.send(ClaimIntent, {}).then(said), 'claim'));
        if (plot.canClaimForGuild)
          plotButtons.append(
            button('Claim for guild', () => void ctx.send(ClaimIntent, { for: 'guild' }).then(said), 'claim-guild'),
          );
        if (plot.mine) {
          const input = document.createElement('input');
          input.placeholder = 'player name';
          input.dataset.field = 'allow-name';
          input.style.width = '90px';
          const allow = (yes: boolean) => () => {
            if (input.value.trim() === '') return;
            void ctx.send(AllowIntent, { name: input.value.trim(), allow: yes }).then(said);
            input.value = '';
          };
          plotButtons.append(
            input,
            button('Allow', allow(true), 'allow'),
            button('Disallow', allow(false), 'disallow'),
            button('Abandon', () => void ctx.send(AbandonIntent, {}).then(said), 'abandon'),
          );
        }
      };
      ctx.onFrame(showPlot);

      refresh = () => {
        list.replaceChildren(
          ...[...buildables].map(([id, b]) => {
            const row = document.createElement('button');
            row.type = 'button';
            row.dataset.buildable = id;
            row.style.cssText = `display:flex;align-items:center;gap:6px;text-align:left;${id === selected ? 'outline:2px solid #7dff9a' : ''}`;
            const sprite =
              b.icon ??
              (b.object === undefined ? undefined : { sprite: b.object.sprite, animation: b.object.animation });
            if (sprite !== undefined) row.append(ctx.icon(sprite.sprite, sprite.animation, 20));
            const text = document.createElement('span');
            const cost = b.cost.map((c) => `${c.count} ${inventory.item(c.item)?.name ?? c.item}`).join(', ');
            text.textContent = cost === '' ? b.name : `${b.name} (${cost})`;
            row.append(text);
            row.addEventListener('click', () => select(id === selected ? null : id));
            return row;
          }),
        );
        hint.textContent =
          buildables.size === 0
            ? 'Nothing to build in this game.'
            : selected === null
              ? 'Pick something to build.'
              : 'Click a tile to build; right-click to remove yours.';
      };
      refresh();
      return () => select(null);
    },
  });
  // Closing the window ends building.
  ctx.onFrame(() => {
    if (selected !== null && !panel.isOpen) select(null);
  });

  return { selected: () => selected, select };
});
