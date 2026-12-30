import { type EntityId, ref, scriptRef } from '@flagstone-engine/schema';
import { defineComponent, defineEvent, defineIntent, defineModule, type Rng } from '@flagstone-engine/sim';
import { z } from 'zod';

const fn = <T extends (...args: never[]) => unknown>(what: string) =>
  z.custom<T>((v) => typeof v === 'function', { message: `Expected a function (${what}).` });

/** `{ "sprite": "game:icons", "animation": "fire" }`: a picture for hotbars and status icons. */
const IconSchema = z
  .strictObject({ sprite: ref('sprites'), animation: z.string().default('idle') })
  .describe('A picture: sprite content ID and its animation.');

/** How much: a base amount plus `scale` times the caster's stat (`config.powerStat` unless `stat`). */
const amount = {
  scale: z.number().default(0).describe("Times the caster's stat, added to the base."),
  stat: z.string().optional().describe('Which stat `scale` multiplies (default: the config powerStat).'),
};

/** What a skill does to each entity it affects, or once where it lands. */
export const EffectSchema = z.union([
  z.strictObject({ damage: z.number().min(0).describe('Damage (through the damage hook).'), ...amount }),
  z.strictObject({ heal: z.number().min(0).describe('Health restored.'), ...amount }),
  z.strictObject({
    status: ref('statuses', 'A status effect to apply.'),
    chance: z.number().min(0).max(1).default(1).describe('Chance to apply (world.rng).'),
  }),
  z.strictObject({ removeStatus: ref('statuses', 'A status effect to take away.') }),
  z.strictObject({ teleport: z.literal(true).describe('Moves the caster to the target tile (tile targeting).') }),
  z.strictObject({
    summon: ref('npcs', 'NPCs to spawn at the target tile (npc module).'),
    count: z.number().int().min(1).max(20).default(1),
  }),
  z.strictObject({
    script: scriptRef('Runs once per use with `{ caster, skill, x, y, floor, targets }`.'),
  }),
]);
export type Effect = z.output<typeof EffectSchema>;

/** The area a skill hits. Sizes are in tiles. */
export const ShapeSchema = z.union([
  z.strictObject({ type: z.literal('single') }),
  z.strictObject({ type: z.literal('circle'), radius: z.number().int().min(1).max(10) }),
  z.strictObject({ type: z.literal('line'), length: z.number().int().min(1).max(20) }),
  z.strictObject({ type: z.literal('cone'), length: z.number().int().min(1).max(10) }),
]);

/** `content/skills/<name>.json`. */
export const SkillSchema = z
  .strictObject({
    name: z.string().min(1).describe('Shown name.'),
    description: z.string().default('').describe('Shown in the hotbar tooltip.'),
    icon: IconSchema.optional(),
    /** Resources spent per use, e.g. `{ "mana": 10 }`. */
    cost: z
      .record(z.string(), z.number().int().min(0))
      .default({})
      .describe('Resources spent per use, e.g. `{ "mana": 10 }`.'),
    cooldownMs: z.number().int().min(0).default(0).describe('Time before it can be used again.'),
    /** Casting time; moving or being stunned interrupts it (0: instant). */
    castMs: z.number().int().min(0).default(0).describe('Casting time; moving interrupts it (0: instant).'),
    /** Tiles from the caster to the target (any direction). */
    range: z.number().int().min(0).max(30).default(1).describe('Tiles from the caster to the target (any direction).'),
    /** `self`, `entity` (needs a target), `tile` or `direction` (aimed at a tile). */
    targeting: z
      .enum(['self', 'entity', 'tile', 'direction'])
      .default('entity')
      .describe('`self`, `entity` (needs a target), `tile` or `direction` (aimed at a tile).'),
    /** Whether the target must be in sight. */
    needsSight: z.boolean().default(true).describe('Whether the target must be in sight.'),
    /** Which tiles it reaches: single, circle (around the target), line or cone (from the caster). */
    shape: ShapeSchema.default({ type: 'single' }).describe(
      'Which tiles it reaches: single, circle (around the target), line or cone (from the caster).',
    ),
    /** Who its per-entity effects reach: `enemies` (attackable), `allies` (the rest, caster included) or `all`. */
    affects: z
      .enum(['enemies', 'allies', 'all'])
      .default('enemies')
      .describe(
        'Who its per-entity effects reach: `enemies` (attackable), `allies` (the rest, caster included) or `all`.',
      ),
    /** Fly a projectile tile by tile; it stops at walls and at the first entity it may affect, and its shape lands there. */
    projectile: z
      .strictObject({
        sprite: ref('sprites'),
        animation: z.string().default('idle'),
        /** Time per tile. */
        speedMs: z.number().int().min(20).default(80).describe('Time per tile.'),
      })
      .optional()
      .describe(
        'Fly a projectile tile by tile; it stops at walls and at the first entity it may affect, and its shape lands there.',
      ),
    effects: z.array(EffectSchema).min(1).describe('What it does.'),
    /**
     * Script asked last, just before the cost, and again when a cast ends. It gets
     * `{ caster, skill, x, y, floor, target }` and returns nothing, or a refusal code: nothing is paid then.
     */
    requires: scriptRef(
      'Asked last, just before the cost, and again when a cast ends, with `{ caster, skill, x, y, floor, target }`. Returns nothing to allow it, or a refusal code: nothing is paid then.',
    ).optional(),
    /** The line a player sees for a refusal code, e.g. `{ "no_water": "You need to stand near water." }`. */
    refusals: z
      .record(z.string().min(1), z.string().min(1))
      .optional()
      .describe(
        'The line a player sees for a refusal code (of `requires`, or a built-in one), e.g. `{ "no_water": "You need to stand near water." }`.',
      ),
    /** Characters learn it on reaching this level (with stats); absent: only `learn` and `startingSkills`. */
    learnAtLevel: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe('Characters learn it on reaching this level (with stats); absent: only `learn` and `startingSkills`.'),
  })
  .superRefine((s, ctx) => {
    if (s.projectile !== undefined && (s.shape.type === 'line' || s.shape.type === 'cone'))
      ctx.addIssue({
        code: 'custom',
        path: ['projectile'],
        message: 'A projectile lands with a single or circle shape; lines and cones start at the caster.',
      });
    if (s.targeting === 'self' && s.projectile !== undefined)
      ctx.addIssue({ code: 'custom', path: ['projectile'], message: 'A self skill cannot fly a projectile.' });
  });
export type Skill = z.output<typeof SkillSchema>;

/** `content/statuses/<name>.json`: buffs, debuffs, damage over time, stuns. */
export const StatusSchema = z.strictObject({
  name: z.string().min(1).describe('Shown name.'),
  icon: IconSchema.optional(),
  durationMs: z.number().int().min(100).describe('How long it lasts.'),
  /** On a second application: `refresh` the time, `stack` (and refresh) up to maxStacks, `ignore` it. */
  stacking: z
    .enum(['refresh', 'stack', 'ignore'])
    .default('refresh')
    .describe('On a second application: `refresh` the time, `stack` (and refresh) up to maxStacks, `ignore` it.'),
  maxStacks: z.number().int().min(1).default(1).describe('Most stacks (with `stacking: stack`).'),
  /** Stat modifiers per stack, as equipment has (stats module). */
  modifiers: z
    .array(z.strictObject({ target: z.string(), add: z.number().default(0), mul: z.number().default(0) }))
    .default([])
    .describe('Stat modifiers per stack, as equipment has (stats module).'),
  /** Every `everyMs`, damage and/or heal per stack. */
  periodic: z
    .strictObject({
      everyMs: z.number().int().min(100).default(1000),
      damage: z.number().min(0).default(0),
      heal: z.number().min(0).default(0),
    })
    .optional()
    .describe('Every `everyMs`, damage and/or heal per stack.'),
  /** What it stops: `move` (walking), `cast` (skills). */
  prevents: z
    .array(z.enum(['move', 'cast']))
    .default([])
    .describe('What it stops: `move` (walking), `cast` (skills).'),
  /** Kept over a server restart with its time left (players). */
  persist: z.boolean().default(true).describe('Kept over a server restart with its time left (players).'),
  /** Whether its icon shows the seconds left; false for one that lasts until something takes it away. */
  showTime: z
    .boolean()
    .default(true)
    .describe('Whether its icon shows the seconds left; false for one that lasts until something takes it away.'),
});
export type Status = z.output<typeof StatusSchema>;

/** Damage of a skill or status after the base and scale are added: replaceable (05-modules rule 4). */
export type SkillDamageFormula = (input: {
  readonly caster: EntityId | null;
  readonly target: EntityId;
  /** Base plus scale x stat. */
  readonly amount: number;
  readonly skill: string | null;
  readonly defense: number;
  readonly rng: Rng;
}) => number;

/** Default: the amount, less a quarter of the target's defense, at least 1. */
export const defaultSkillDamage: SkillDamageFormula = ({ amount, defense }) =>
  Math.max(1, Math.round(amount - defense / 4));

/** The skills module's config: the second element of its `modules` entry. */
export const SkillsConfigSchema = z.strictObject({
  /** Skills every new character knows. */
  startingSkills: z.array(ref('skills')).default([]).describe('Skills every new character knows.'),
  /** Hotbar slots (keys 1-9, then 0). */
  hotbarSize: z.number().int().min(1).max(10).default(9).describe('Hotbar slots (keys 1-9, then 0).'),
  /** Time after any use before another skill can start. */
  globalCooldownMs: z.number().int().min(0).default(500).describe('Time after any use before another skill can start.'),
  /** The stat `scale` multiplies when an effect names none. */
  powerStat: z.string().default('attack').describe('The stat `scale` multiplies when an effect names none.'),
  /** Damage formula ({ caster, target, amount, skill, defense, rng }) => number; default max(1, amount - defense / 4). */
  damage: fn<SkillDamageFormula>('({ caster, target, amount, skill, defense, rng }) => number')
    .default(() => defaultSkillDamage)
    .describe(
      'Damage formula ({ caster, target, amount, skill, defense, rng }) => number; default max(1, amount - defense / 4).',
    ),
});
export type SkillsConfig = z.output<typeof SkillsConfigSchema>;

/** Learned skills and the hotbar. Saved; sent to the owner. */
export const KnownSkills = defineComponent({
  id: 'skills:known',
  schema: z.strictObject({ skills: z.array(z.string()), hotbar: z.array(z.string().nullable()) }),
  version: 1,
  persist: true,
  sync: 'owner',
});

/** A cast in progress (everyone nearby sees the cast bar). */
export const Casting = defineComponent({
  id: 'skills:casting',
  schema: z
    .strictObject({
      skill: z.string(),
      startTick: z.number().int(),
      ticks: z.number().int(),
      /** Cast time, for the bar. */
      ms: z.number().int().describe('Cast time, for the bar.'),
    })
    .nullable(),
  version: 1,
  persist: false,
  sync: 'observers',
});

const ActiveStatus = z.strictObject({
  id: z.string(),
  stacks: z.number().int().min(1),
  /** World tick it ends at. */
  until: z.number().int().describe('World tick it ends at.'),
  /** World tick of the next periodic effect. */
  next: z.number().int().describe('World tick of the next periodic effect.'),
  /** Who applied it (damage over time is theirs). */
  source: z.number().nullable().describe('Who applied it (damage over time is theirs).'),
  /** Milliseconds left, for clients (updated about once a second). */
  leftMs: z.number().int().describe('Milliseconds left, for clients (updated about once a second).'),
});
/** Status effects on an entity (everyone nearby sees them). */
export const Statuses = defineComponent({
  id: 'skills:statuses',
  schema: z.strictObject({ list: z.array(ActiveStatus) }),
  version: 1,
  persist: false,
  sync: 'observers',
});
/** A status effect on an entity: how many stacks, who applied it and when it ends. */
export type ActiveStatusValue = z.output<typeof ActiveStatus>;

/** A character's statuses with their time left, written every second, read when it enters. */
export const SavedStatuses = defineComponent({
  id: 'skills:savedStatuses',
  schema: z.strictObject({
    list: z.array(z.strictObject({ id: z.string(), stacks: z.number().int().min(1), leftMs: z.number().int() })),
  }),
  version: 1,
  persist: true,
  sync: 'none',
});

/** Use a skill: `entity` for entity skills, `x`/`y` for tile and direction skills, nothing for self skills. */
export const UseIntent = defineIntent({
  name: 'skills:use',
  schema: z.strictObject({
    skill: z.string().min(1).max(128),
    entity: z.number().int().optional(),
    x: z.number().int().optional(),
    y: z.number().int().optional(),
  }),
});
/** Put a known skill in a hotbar slot (null empties it). */
export const HotbarIntent = defineIntent({
  name: 'skills:hotbar',
  schema: z.strictObject({ slot: z.number().int().min(0).max(9), skill: z.string().min(1).max(128).nullable() }),
});

/** An entity started a cast that takes `ms`. Skills without a cast time don't emit it. */
export const CastStarted = defineEvent({
  name: 'skills:castStarted',
  schema: z.strictObject({ caster: z.number(), skill: z.string(), ms: z.number() }),
  broadcast: true,
});
/** A cast ended without its effect. `reason` is a code, such as `moved`, `dead`, `prevented` or `cost`. */
export const CastInterrupted = defineEvent({
  name: 'skills:castInterrupted',
  schema: z.strictObject({ caster: z.number(), skill: z.string(), reason: z.string() }),
  broadcast: true,
});
/** A skill went off (after its cast time). `cooldownMs` lets clients show the cooldown. */
export const SkillUsed = defineEvent({
  name: 'skills:used',
  schema: z.strictObject({
    caster: z.number(),
    skill: z.string(),
    x: z.number(),
    y: z.number(),
    floor: z.number(),
    cooldownMs: z.number(),
    globalMs: z.number(),
  }),
  broadcast: true,
});
/** The skill's shape landed: these tiles, these entities affected. */
export const SkillLanded = defineEvent({
  name: 'skills:landed',
  schema: z.strictObject({
    caster: z.number(),
    skill: z.string(),
    floor: z.number(),
    tiles: z.array(z.strictObject({ x: z.number(), y: z.number() })),
    targets: z.array(z.number()),
  }),
  broadcast: true,
});
/** A status was put on an entity or renewed; `stacks` is how many it has now. */
export const StatusApplied = defineEvent({
  name: 'skills:statusApplied',
  schema: z.strictObject({ entity: z.number(), status: z.string(), stacks: z.number(), source: z.number().nullable() }),
  broadcast: true,
});
/** A status ran out or was removed. */
export const StatusEnded = defineEvent({
  name: 'skills:statusEnded',
  schema: z.strictObject({ entity: z.number(), status: z.string() }),
  broadcast: true,
});
/** An entity learned a skill. */
export const SkillLearned = defineEvent({
  name: 'skills:learned',
  schema: z.strictObject({ entity: z.number(), skill: z.string() }),
  broadcast: true,
});

/** The skills module's definition, shared by its server and browser parts. */
export const skillsModule = defineModule({
  id: 'skills',
  version: '0.1.0',
  dependsOn: ['stats', 'combat'],
  optionalDependsOn: ['npc'],
  configSchema: SkillsConfigSchema,
  components: { KnownSkills, Casting, Statuses, SavedStatuses },
  contentTypes: { skills: SkillSchema, statuses: StatusSchema },
  intents: { UseIntent, HotbarIntent },
  events: { CastStarted, CastInterrupted, SkillUsed, SkillLanded, StatusApplied, StatusEnded, SkillLearned },
});

/** Where a skill is aimed. */
export type SkillTarget = { readonly entity: EntityId } | { readonly x: number; readonly y: number } | null;

/**
 * A refusal: `unknown_skill`, `not_known`, `cooldown`, `casting`, `cost`,
 * `no_target`, `bad_target`, `out_of_range`, `no_sight`, `prevented`, `dead`,
 * whatever the skill's `requires` script returned, or `requires_failed` when
 * that script threw or returned something that is not a code.
 */
export type SkillResult = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** The skills module's public server API: `ctx.use('skills')`. */
export interface SkillsApi {
  readonly config: SkillsConfig;
  skill(id: string): Skill | undefined;
  /** Teaches a skill (puts it in the first empty hotbar slot); false if unknown or known. */
  learn(entity: EntityId, skill: string): boolean;
  forget(entity: EntityId, skill: string): void;
  knows(entity: EntityId, skill: string): boolean;
  known(entity: EntityId): readonly string[];
  /**
   * Uses a skill as `caster` (players through the intent; NPCs and scripts
   * here). `learned: false` skips the known-skill check (NPC abilities).
   */
  use(caster: EntityId, skill: string, target: SkillTarget, options?: { learned?: boolean }): SkillResult;
  /** Milliseconds until the caster may use this skill again (0: ready). */
  cooldown(caster: EntityId, skill: string): number;
  /** Applies a status effect; returns its stacks after (0 if ignored or unknown). */
  applyStatus(entity: EntityId, status: string, source?: EntityId | null): number;
  removeStatus(entity: EntityId, status: string): void;
  /** Active statuses with stacks and milliseconds left. */
  statuses(entity: EntityId): readonly { readonly id: string; readonly stacks: number; readonly leftMs: number }[];
  /** Whether a status on the entity prevents `move` or `cast`. */
  prevented(entity: EntityId, what: 'move' | 'cast'): boolean;
}

declare module '@flagstone-engine/sim' {
  interface ModuleApis {
    skills: SkillsApi;
  }
}

// --- shapes ----------------------------------------------------------------

/**
 * Area shapes on the grid, pure (shared by the server and the client's aim
 * preview). Every function returns tiles in a fixed order (row by row) and
 * never the origin of a line or cone.
 */

export interface Tile {
  readonly x: number;
  readonly y: number;
}

/** One of the eight grid directions as a unit offset. */
export interface Dir {
  readonly dx: -1 | 0 | 1;
  readonly dy: -1 | 0 | 1;
}

/** A skill's area as plain data, for `shapeTiles`. */
export type ShapeSpec =
  | { readonly type: 'single' }
  | { readonly type: 'circle'; readonly radius: number }
  | { readonly type: 'line'; readonly length: number }
  | { readonly type: 'cone'; readonly length: number };

const sign = (n: number): -1 | 0 | 1 => (n > 0 ? 1 : n < 0 ? -1 : 0);

/**
 * The grid direction closest to the way from `from` to `to`: straight when
 * one axis is more than twice the other, else diagonal. Integer maths only.
 * The same tile gives south.
 */
export function directionTo(from: Tile, to: Tile): Dir {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === 0) return { dx: 0, dy: 1 };
  if (Math.abs(dx) > 2 * Math.abs(dy)) return { dx: sign(dx), dy: 0 };
  if (Math.abs(dy) > 2 * Math.abs(dx)) return { dx: 0, dy: sign(dy) };
  return { dx: sign(dx), dy: sign(dy) };
}

/** Tiles within `radius` of the centre: dx² + dy² <= radius² + radius (radius 1 is the 3x3 square). */
export function circleTiles(center: Tile, radius: number): Tile[] {
  const out: Tile[] = [];
  const limit = radius * radius + radius;
  for (let dy = -radius; dy <= radius; dy++)
    for (let dx = -radius; dx <= radius; dx++)
      if (dx * dx + dy * dy <= limit) out.push({ x: center.x + dx, y: center.y + dy });
  return out;
}

/** `length` tiles from the origin (not included) along a direction. */
export function lineTiles(origin: Tile, dir: Dir, length: number): Tile[] {
  const out: Tile[] = [];
  for (let i = 1; i <= length; i++) out.push({ x: origin.x + dir.dx * i, y: origin.y + dir.dy * i });
  return out;
}

/**
 * A quarter turn wide, `length` deep, opening from the origin (not
 * included): straight cones take the tiles with |side| <= depth; diagonal
 * cones the quadrant between the two straight neighbours.
 */
export function coneTiles(origin: Tile, dir: Dir, length: number): Tile[] {
  const out: Tile[] = [];
  for (let dy = -length; dy <= length; dy++)
    for (let dx = -length; dx <= length; dx++) {
      if (dx === 0 && dy === 0) continue;
      let inside: boolean;
      if (dir.dx === 0) inside = dy * dir.dy > 0 && Math.abs(dx) <= dy * dir.dy;
      else if (dir.dy === 0) inside = dx * dir.dx > 0 && Math.abs(dy) <= dx * dir.dx;
      else inside = dx * dir.dx >= 0 && dy * dir.dy >= 0;
      if (inside) out.push({ x: origin.x + dx, y: origin.y + dy });
    }
  return out;
}

/**
 * The tiles a shape covers: `single` and `circle` around `center`; `line`
 * and `cone` from `origin` towards `center`.
 */
export function shapeTiles(shape: ShapeSpec, origin: Tile, center: Tile): Tile[] {
  switch (shape.type) {
    case 'single':
      return [{ x: center.x, y: center.y }];
    case 'circle':
      return circleTiles(center, shape.radius);
    case 'line':
      return lineTiles(origin, directionTo(origin, center), shape.length);
    case 'cone':
      return coneTiles(origin, directionTo(origin, center), shape.length);
  }
}
