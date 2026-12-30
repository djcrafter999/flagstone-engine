import type { z } from 'zod';
import { CHUNK_SIZE, CORE_ENTITY_TYPES } from './content.ts';
import { lineOfPointer } from './json-locate.ts';
import { dirOf, joinPath } from './paths.ts';
import type { Problem } from './problems.ts';
import { unknownRefFix } from './problems.ts';
import {
  ASSET_EXTENSIONS,
  cellBlocksMove,
  chunkFilePath,
  gidLimit,
  isBroken,
  knownIds,
  type MapDef,
  type Project,
  parseChunkKey,
} from './project.ts';
import { FILE_REF, findRefs } from './refs.ts';

/** Placed-entity types and their props schemas. The core types, plus those of modules. */
export type EntityTypeRegistry = Readonly<Record<string, z.ZodType>>;

/** What the enabled modules and the game's scripts add, so that references to it can be checked. */
export interface ValidateOptions {
  readonly entityTypes?: EntityTypeRegistry;
  /** Module content types; references to them (`ref('items')`) are checked. */
  readonly contentTypes?: Readonly<Record<string, z.ZodType>>;
  /** Known script IDs. When given, `scriptRef()` fields must name one of them. */
  readonly scripts?: ReadonlySet<string>;
  /** Instance policies maps may name: `shared` and the enabled modules' (default: `shared` alone). */
  readonly instancePolicies?: ReadonlySet<string>;
  /** Schemas for map `properties` keys that enabled modules own. */
  readonly mapProperties?: Readonly<Record<string, z.ZodType>>;
  /** Schemas for tileset tile `properties` keys that enabled modules own. */
  readonly tileProperties?: Readonly<Record<string, z.ZodType>>;
  /** Checks of the enabled modules on their content, beyond its schemas. What they find is a warning (TW1080). */
  readonly contentChecks?: readonly ContentCheck[];
}

/** Something in a content object that its schema accepts but the game does not use. */
export interface ContentFinding {
  /** JSON pointer inside the object: `/bonus/attack`. */
  readonly path: string;
  readonly message: string;
  readonly fix: string;
}

/** A module's check of the content objects of one type. */
export interface ContentCheck {
  /** The content type (`npcs`). */
  readonly type: string;
  /** What is wrong with one object; `value` is parsed by the type's schema. */
  readonly check: (value: unknown, id: string) => readonly ContentFinding[];
}

/**
 * Cross-checks a loaded project: references, image sizes, map bounds,
 * entity props and the start position. Every problem has a code, a file,
 * a path (and a line when known) and a fix.
 */
export function validateProject(project: Project, options: ValidateOptions = {}): Problem[] {
  const entityTypes: EntityTypeRegistry = options.entityTypes ?? CORE_ENTITY_TYPES;
  const problems: Problem[] = [];
  const add = (
    code: string,
    file: string,
    path: string,
    message: string,
    fix: string,
    severity: Problem['severity'] = 'error',
  ): void => {
    const text = project.sources.get(file);
    const line =
      text === undefined
        ? undefined
        : (lineOfPointer(text, path) ??
          (path === '/' ? undefined : lineOfPointer(text, path.slice(0, path.lastIndexOf('/')) || '/')));
    problems.push({ code, severity, file, path, ...(line === undefined ? {} : { line }), message, fix });
  };
  const { config } = project;
  const ts = config.tileSize;

  for (const t of project.tilesets.values()) {
    const img = project.images.get(t.imagePath);
    if (img === undefined || img === null) {
      add(
        'TW1014',
        t.file,
        '/image',
        `Image '${t.imagePath}' does not exist or is not a readable PNG.`,
        'Put the PNG next to the tileset file, or fix the path.',
      );
    } else {
      const rows = Math.ceil(t.count / t.columns);
      const needW = t.margin * 2 + t.columns * ts + (t.columns - 1) * t.spacing;
      const needH = t.margin * 2 + rows * ts + (rows - 1) * t.spacing;
      if (img.width < needW || img.height < needH) {
        add(
          'TW1015',
          t.file,
          '/columns',
          `Image is ${img.width}x${img.height} px, but ${t.count} tiles in ${t.columns} columns of ${ts} px need at least ${needW}x${needH} px.`,
          `Check columns, count and the game's tileSize (${ts}); \`flagstone art inspect\` helps.`,
        );
      }
    }
    for (const [key, props] of Object.entries(t.tiles)) {
      if (Number(key) >= t.count)
        add(
          'TW1031',
          t.file,
          `/tiles/${key}`,
          `Tile ${key} is outside this tileset (${t.count} tiles).`,
          `Use indices 0 to ${t.count - 1}.`,
        );
      props.animation?.forEach((frame, i) => {
        if (frame.tile >= t.count)
          add(
            'TW1026',
            t.file,
            `/tiles/${key}/animation/${i}/tile`,
            `Animation frame ${frame.tile} is outside this tileset.`,
            `Use indices 0 to ${t.count - 1}.`,
          );
      });
    }
  }

  for (const s of project.sprites.values()) {
    const img = project.images.get(s.imagePath);
    if (img === undefined || img === null) {
      add(
        'TW1014',
        s.file,
        '/image',
        `Image '${s.imagePath}' does not exist or is not a readable PNG.`,
        'Put the PNG next to the sprite file, or fix the path.',
      );
      continue;
    }
    const frames = Math.floor(img.width / s.frameWidth) * Math.floor(img.height / s.frameHeight);
    for (const [name, anim] of Object.entries(s.animations)) {
      anim.frames.forEach((f, i) => {
        if (f >= frames)
          add(
            'TW1026',
            s.file,
            `/animations/${name}/frames/${i}`,
            `Frame ${f} is outside the sheet (${frames} frames of ${s.frameWidth}x${s.frameHeight}).`,
            `Use frames 0 to ${frames - 1}, or fix frameWidth/frameHeight.`,
          );
      });
    }
  }

  const player = project.sprites.get(config.player.sprite);
  if (player === undefined && !isBroken(project, 'sprites', config.player.sprite)) {
    add(
      'TW1007',
      project.configFile,
      '/player/sprite',
      `Unknown sprite '${config.player.sprite}'.`,
      unknownRefFix('sprite', config.player.sprite, knownIds(project, 'sprites')),
    );
  } else if (player !== undefined) {
    const names = Object.keys(player.animations);
    for (const need of ['idle', 'walk']) {
      if (!names.some((n) => n === need || n.startsWith(`${need}_`))) {
        add(
          'TW1023',
          player.file,
          '/animations',
          `A character sprite needs an '${need}' animation (or '${need}_north' etc.).`,
          `Add "${need}" to animations.`,
        );
      }
    }
  }

  const tileProps = options.tileProperties ?? {};
  for (const t of project.tilesets.values())
    for (const [index, tile] of Object.entries(t.tiles))
      for (const [key, value] of Object.entries(tile.properties ?? {}))
        checkOwned(tileProps[key], value, (path, message) =>
          add(
            'TW1077',
            t.file,
            `/tiles/${index}/properties/${key}${path}`,
            `Tile ${index} property '${key}': ${message}`,
            `Give '${key}' the shape its module documents (\`flagstone docs module <id>\`).`,
          ),
        );

  const mapProps = options.mapProperties ?? {};
  const policies = options.instancePolicies ?? new Set(['shared']);
  for (const map of project.maps.values()) {
    checkMap(project, map, entityTypes, add);
    for (const [key, value] of Object.entries(map.meta.properties))
      checkOwned(mapProps[key], value, (path, message) =>
        add(
          'TW1076',
          `${map.dir}/map.json`,
          `/properties/${key}${path}`,
          `Map property '${key}': ${message}`,
          `Give '${key}' the shape its module documents (\`flagstone docs module <id>\`).`,
        ),
      );
    const policy = map.meta.instancePolicy;
    if (!policies.has(policy)) {
      // As with entity types: a near miss is a typo (error); a policy of a
      // module this game does not enable gives a warning, and the map runs shared.
      const fix = unknownRefFix('instance policies', policy, [...policies].sort());
      const typo = fix.startsWith('Did you mean');
      add(
        'TW1075',
        `${map.dir}/map.json`,
        '/instancePolicy',
        typo
          ? `Unknown instance policy '${policy}'.`
          : `No enabled module provides instance policy '${policy}', so map '${map.id}' runs one shared instance.`,
        typo ? fix : 'Enable the module that provides it (instances: perParty, perPlayer), or use `shared`.',
        typo ? 'error' : 'warning',
      );
    }
  }

  for (const { type, check } of options.contentChecks ?? [])
    for (const entry of project.content.get(type)?.values() ?? [])
      for (const { path, message, fix } of check(entry.value, entry.id))
        add('TW1080', entry.file, `${entry.path === '/' ? '' : entry.path}${path}`, message, fix, 'warning');

  // Nothing past viewRadius is sent. The defaults are left alone, also with a small radius.
  const seen = 2 * config.viewRadius + 1;
  for (const [side, tiles] of Object.entries(config.minTiles))
    if (tiles > 12 && tiles > seen)
      add(
        'TW1079',
        project.configFile,
        `/minTiles/${side}`,
        `Screens show at least ${tiles} tiles ${side}, but players see only ${seen} (viewRadius ${config.viewRadius}).`,
        `Set viewRadius to ${Math.ceil((tiles - 1) / 2)} or more, or lower minTiles.${side} to ${seen}.`,
        'warning',
      );

  const start = project.maps.get(config.startMap);
  if (start === undefined && isBroken(project, 'maps', config.startMap)) {
    // Reported where the map file failed to load.
  } else if (start === undefined) {
    add(
      'TW1005',
      project.configFile,
      '/startMap',
      `Unknown start map '${config.startMap}'.`,
      unknownRefFix('map', config.startMap, knownIds(project, 'maps')),
    );
  } else {
    const { x, y, floor } = config.startPosition;
    if (x >= start.meta.width || y >= start.meta.height || !start.meta.floors.includes(floor)) {
      add(
        'TW1006',
        project.configFile,
        '/startPosition',
        `Start (${x}, ${y}) on floor ${floor} is outside map '${start.id}' (${start.meta.width}x${start.meta.height}, floors ${start.meta.floors.join(', ')}).`,
        `Pick x below ${start.meta.width}, y below ${start.meta.height} and a floor the map has.`,
      );
    } else if (cellBlocksMove(project, start, floor, x, y)) {
      add(
        'TW1027',
        project.configFile,
        '/startPosition',
        `The start tile (${x}, ${y}) blocks movement.`,
        'Move the start position onto a walkable tile.',
      );
    }
  }

  // References (`ref()` / `scriptRef()`) in module content and in placed entity props.
  const contentTypes = options.contentTypes ?? {};
  const core = new Set<string>(['tilesets', 'sprites', 'maps', 'prefabs']);
  const checkRefs = (schema: z.ZodType, value: unknown, file: string, base: string, what: string): void => {
    for (const r of findRefs(schema, value, base === '/' ? '' : base)) {
      if (r.type === FILE_REF) {
        const path = joinPath(dirOf(file), r.id);
        if (path === null || !project.assets.has(path)) {
          const near = [...project.assets]
            .filter((a) => dirOf(a) === dirOf(file))
            .map((a) => a.slice(dirOf(a).length + 1));
          add(
            'TW1078',
            file,
            r.path,
            `${what} names file '${r.id}', which is not ${path === null ? 'inside the project' : `in ${dirOf(file)}/`}.`,
            near.length > 0
              ? unknownRefFix('file', r.id, near)
              : `Put the file (${ASSET_EXTENSIONS.join(', ')}) next to the JSON file, or fix the path.`,
          );
        }
        continue;
      }
      if (r.type === 'scripts') {
        if (options.scripts !== undefined && !options.scripts.has(r.id))
          add(
            'TW1213',
            file,
            r.path,
            `${what} names script '${r.id}', which no file in scripts/ defines.`,
            unknownRefFix('script', r.id, [...options.scripts]),
          );
        continue;
      }
      let known: string[];
      if (core.has(r.type)) {
        const kind = r.type as 'tilesets' | 'sprites' | 'maps' | 'prefabs';
        if (project[kind].has(r.id) || isBroken(project, kind, r.id)) continue;
        known = knownIds(project, kind);
      } else if (r.type in contentTypes) {
        if (project.content.get(r.type)?.has(r.id) || project.broken.has(`${r.type}:${r.id}`)) continue;
        known = [...(project.content.get(r.type)?.keys() ?? [])];
      } else continue;
      add('TW1212', file, r.path, `${what} refers to unknown ${r.type} '${r.id}'.`, unknownRefFix(r.type, r.id, known));
    }
  };
  for (const [type, entries] of project.content) {
    const schema = contentTypes[type];
    if (schema === undefined) continue;
    for (const e of entries.values()) checkRefs(schema, e.value, e.file, e.path, `${type} '${e.id}'`);
  }
  // Module-owned map and tile properties may refer to content too (`weather`, `music`).
  for (const map of project.maps.values())
    for (const [key, value] of Object.entries(map.meta.properties)) {
      const schema = mapProps[key];
      const parsed = schema?.safeParse(value);
      if (schema !== undefined && parsed?.success)
        checkRefs(schema, parsed.data, `${map.dir}/map.json`, `/properties/${key}`, `Map property '${key}'`);
    }
  for (const t of project.tilesets.values())
    for (const [index, tile] of Object.entries(t.tiles))
      for (const [key, value] of Object.entries(tile.properties ?? {})) {
        const schema = tileProps[key];
        const parsed = schema?.safeParse(value);
        if (schema !== undefined && parsed?.success)
          checkRefs(
            schema,
            parsed.data,
            t.file,
            `/tiles/${index}/properties/${key}`,
            `Tile ${index} property '${key}'`,
          );
      }
  for (const map of project.maps.values())
    map.entities.forEach((e, i) => {
      const schema = entityTypes[e.type];
      const props = schema?.safeParse(e.props);
      if (schema !== undefined && props?.success)
        checkRefs(schema, props.data, `${map.dir}/entities.json`, `/${i}/props`, `${e.type} '${e.id}'`);
    });
  return problems;
}

type Add = (
  code: string,
  file: string,
  path: string,
  message: string,
  fix: string,
  severity?: Problem['severity'],
) => void;

function checkMap(project: Project, map: MapDef, entityTypes: EntityTypeRegistry, add: Add): void {
  const mapFile = `${map.dir}/map.json`;
  const { meta } = map;
  meta.tilesets.forEach((id, i) => {
    if (!project.tilesets.has(id) && !isBroken(project, 'tilesets', id))
      add(
        'TW1003',
        mapFile,
        `/tilesets/${i}`,
        `Unknown tileset '${id}'.`,
        unknownRefFix('tileset', id, knownIds(project, 'tilesets')),
      );
  });
  // With a missing tileset the ID ranges are unknown, so tile IDs are not checked.
  const tilesetsOk = meta.tilesets.every((id) => project.tilesets.has(id));
  const limit = tilesetsOk ? gidLimit(project, meta.tilesets) : Number.POSITIVE_INFINITY;
  const layers = new Set(meta.layers.map((l) => l.id));
  const cw = Math.ceil(meta.width / CHUNK_SIZE);
  const ch = Math.ceil(meta.height / CHUNK_SIZE);

  for (const [key, data] of map.chunks) {
    const { floor, cx, cy } = parseChunkKey(key);
    const file = chunkFilePath(map, floor, cx, cy);
    if (!meta.floors.includes(floor)) {
      add(
        'TW1016',
        file,
        '/',
        `Floor ${floor} is not one of this map's floors (${meta.floors.join(', ')}).`,
        'Add the floor to map.json, or remove the chunk folder.',
      );
      continue;
    }
    if (cx >= cw || cy >= ch) {
      add(
        'TW1016',
        file,
        '/',
        `Chunk (${cx}, ${cy}) is outside the ${meta.width}x${meta.height} map (chunks 0-${cw - 1} by 0-${ch - 1}).`,
        'Remove the file, or make the map larger.',
      );
      continue;
    }
    for (const [layer, cells] of data) {
      if (!layers.has(layer)) {
        add(
          'TW1025',
          file,
          `/layers/${layer}`,
          `Layer '${layer}' is not declared in map.json.`,
          unknownRefFix('layer', layer, layers),
        );
        continue;
      }
      let reported = 0;
      cells.forEach((gid, i) => {
        const row = Math.floor(i / CHUNK_SIZE);
        const col = i % CHUNK_SIZE;
        const x = cx * CHUNK_SIZE + col;
        const y = cy * CHUNK_SIZE + row;
        if (reported >= 3) return;
        if (gid >= limit) {
          reported++;
          add(
            'TW1004',
            file,
            `/layers/${layer}/${row}/${col}`,
            `Tile ID ${gid} at (${x}, ${y}) is beyond the map's tilesets (IDs 1-${limit - 1}; 0 is empty).`,
            'Use a tile ID from the listed tilesets, or add the tileset to map.json.',
          );
        } else if (gid !== 0 && (x >= meta.width || y >= meta.height)) {
          reported++;
          add(
            'TW1016',
            file,
            `/layers/${layer}/${row}/${col}`,
            `Tile at (${x}, ${y}) is outside the ${meta.width}x${meta.height} map.`,
            'Set cells outside the map to 0.',
          );
        }
      });
    }
  }

  const entitiesFile = `${map.dir}/entities.json`;
  const seen = new Set<string>();
  map.entities.forEach((e, i) => {
    const at = `/${i}`;
    if (seen.has(e.id))
      add(
        'TW1022',
        entitiesFile,
        `${at}/id`,
        `Entity ID '${e.id}' is used twice on this map.`,
        'Give each placed entity its own ID.',
      );
    seen.add(e.id);
    const schema = entityTypes[e.type];
    if (schema === undefined) {
      // A near miss is a typo (error); anything else may belong to a module
      // this game does not enable, so it is ignored with a warning.
      const fix = unknownRefFix('entity type', e.type, Object.keys(entityTypes));
      const typo = fix.startsWith('Did you mean');
      add(
        'TW1017',
        entitiesFile,
        `${at}/type`,
        typo
          ? `Unknown entity type '${e.type}'.`
          : `No enabled module has an entity type '${e.type}', so this entity is ignored.`,
        typo
          ? fix
          : `Enable the module that defines '${e.type}' in flagstone.config.ts, or ${fix.charAt(0).toLowerCase()}${fix.slice(1)}`,
        typo ? 'error' : 'warning',
      );
      return;
    }
    const props = schema.safeParse(e.props);
    if (!props.success) {
      for (const issue of props.error.issues) {
        add(
          'TW1018',
          entitiesFile,
          `${at}/props/${issue.path.map(String).join('/')}`.replace(/\/$/, ''),
          `${e.type} '${e.id}': ${issue.message}`,
          `See the ${e.type} props in docs/03-content-and-maps.md.`,
        );
      }
      return;
    }
    if (e.x >= meta.width || e.y >= meta.height || !meta.floors.includes(e.floor)) {
      add(
        'TW1019',
        entitiesFile,
        at,
        `${e.type} '${e.id}' at (${e.x}, ${e.y}) floor ${e.floor} is outside the map.`,
        `Use x below ${meta.width}, y below ${meta.height}, floors ${meta.floors.join(', ')}.`,
      );
    }
    const data: unknown = props.data;
    if (e.type === 'portal' && typeof data === 'object' && data !== null && 'to' in data) {
      const to = data.to as { map: string; x: number; y: number; floor: number };
      const target = project.maps.get(to.map);
      if (target === undefined && isBroken(project, 'maps', to.map)) {
        // Reported where the map file failed to load.
      } else if (target === undefined) {
        add(
          'TW1020',
          entitiesFile,
          `${at}/props/to/map`,
          `Portal '${e.id}' leads to unknown map '${to.map}'.`,
          unknownRefFix('map', to.map, knownIds(project, 'maps')),
        );
      } else if (to.x >= target.meta.width || to.y >= target.meta.height || !target.meta.floors.includes(to.floor)) {
        add(
          'TW1020',
          entitiesFile,
          `${at}/props/to`,
          `Portal '${e.id}' leads outside map '${to.map}'.`,
          `Pick a tile inside ${target.meta.width}x${target.meta.height}, floors ${target.meta.floors.join(', ')}.`,
        );
      } else if (cellBlocksMove(project, target, to.floor, to.x, to.y)) {
        add(
          'TW1020',
          entitiesFile,
          `${at}/props/to`,
          `Portal '${e.id}' leads onto a blocked tile (${to.x}, ${to.y}).`,
          'Point the portal at a walkable tile.',
        );
      }
    }
    if (e.type === 'stairs' && typeof data === 'object' && data !== null && 'to' in data) {
      const to = data.to as { floor: number; x?: number; y?: number };
      if (!meta.floors.includes(to.floor) || to.floor === e.floor) {
        add(
          'TW1021',
          entitiesFile,
          `${at}/props/to/floor`,
          `Stairs '${e.id}' lead to floor ${to.floor}, which ${to.floor === e.floor ? 'is the floor they are on' : 'this map does not have'}.`,
          `Use another of this map's floors: ${meta.floors.join(', ')}.`,
        );
      }
    }
  });
}

/** Checks a property value against the schema of the module that owns its key (free keys pass). */
function checkOwned(
  schema: z.ZodType | undefined,
  value: unknown,
  report: (path: string, message: string) => void,
): void {
  if (schema === undefined) return;
  const parsed = schema.safeParse(value);
  if (parsed.success) return;
  for (const issue of parsed.error.issues) report(issue.path.map((p) => `/${String(p)}`).join(''), issue.message);
}
