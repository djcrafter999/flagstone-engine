import type { FlagsApi } from '@flagstone-engine/flags/shared';
import type { InventoryApi } from '@flagstone-engine/inventory/shared';
import { type NpcApi, NpcSpawned } from '@flagstone-engine/npc/shared';
import type { QuestsApi } from '@flagstone-engine/quests/shared';
import type { EntityId } from '@flagstone-engine/schema';
import { defineServer } from '@flagstone-engine/server';
import type { ShopsApi } from '@flagstone-engine/shops/shared';
import { defineSystem, type MapInstance, Name, OK, Position, reject } from '@flagstone-engine/sim';
import type { StatsApi } from '@flagstone-engine/stats/shared';
import {
  type Action,
  ChooseIntent,
  CloseIntent,
  type Condition,
  type Dialogue,
  type DialogueApi,
  DialogueChose,
  DialogueEnded,
  type DialogueScope,
  DialogueStarted,
  dialogueModule,
  type Goto,
  OpenDialogue,
  type OpenDialogueValue,
  Talkable,
  TalkIntent,
} from './shared.ts';

type Result = { ok: true } | { ok: false; code: string };
/** What each shown answer does: a choice of the node, or the implicit continue / end. */
type Shown = { kind: 'choice'; index: number } | { kind: 'continue' } | { kind: 'end' };
interface Session {
  readonly dialogue: string;
  readonly speaker: EntityId | null;
  node: string;
  shown: Shown[];
  /** Which showing this is (see `OpenDialogue`). */
  turn: number;
}

const fail = (code: string): Result => ({ ok: false, code });
/** What a dialogue script gets: `{ player, speaker, dialogue, args }`. */
const scriptArgs = (scope: DialogueScope, args: Readonly<Record<string, unknown>>) => ({
  player: scope.player,
  speaker: scope.speaker,
  dialogue: scope.dialogue,
  args,
});

/** The dialogue module's server part (Node): list it in `modules` in flagstone.config.ts. */
export const dialogue = defineServer(dialogueModule, (ctx): DialogueApi => {
  const { config, world } = ctx;
  const content = ctx.content('dialogues');
  const npc: NpcApi | undefined = ctx.has('npc') ? ctx.use('npc') : undefined;
  const flags: FlagsApi | undefined = ctx.has('flags') ? ctx.use('flags') : undefined;
  const quests: QuestsApi | undefined = ctx.has('quests') ? ctx.use('quests') : undefined;
  const inventory: InventoryApi | undefined = ctx.has('inventory') ? ctx.use('inventory') : undefined;
  const stats: StatsApi | undefined = ctx.has('stats') ? ctx.use('stats') : undefined;
  const shops: ShopsApi | undefined = ctx.has('shops') ? ctx.use('shops') : undefined;
  const conditions = new Map<string, (scope: DialogueScope) => boolean>();
  const actions = new Map<string, (scope: DialogueScope) => void>();
  const sessions = new Map<EntityId, Session>();
  /** Counts the nodes shown, to all players together, so no two showings share a number. */
  let turns = 0;
  const warned = new Set<string>();
  const warnOnce = (key: string, line: string): void => {
    if (warned.has(key)) return;
    warned.add(key);
    ctx.log(line);
  };
  const needs = <T>(api: T | undefined, module: string, what: string): T | undefined => {
    if (api === undefined) warnOnce(`needs:${module}`, `${what} needs the ${module} module, which is not enabled.`);
    return api;
  };

  /** The dialogue an NPC content ID speaks (the first that names it). */
  const dialogueOfNpc = (npcId: string): string | undefined => {
    for (const [id, d] of content) if (d.npc === npcId) return id;
    return undefined;
  };
  const playerName = (player: EntityId): string =>
    ctx.players().find((p) => p.entity === player)?.name ??
    world.instanceOf(player)?.entities.get(player, Name)?.name ??
    'stranger';
  const speakerName = (d: Dialogue, instance: MapInstance, speaker: EntityId | null): string => {
    if (d.speaker !== undefined) return d.speaker;
    if (speaker === null) return '';
    return instance.entities.get(speaker, Name)?.name ?? '';
  };

  const test = (c: Condition, scope: DialogueScope): boolean => {
    const { player } = scope;
    let r: boolean;
    if ('flag' in c) {
      const v = needs(flags, 'flags', 'A flag condition')?.get(player, c.flag) ?? 0;
      r = c.is !== undefined ? v === c.is : c.min !== undefined ? v >= c.min : v !== 0;
    } else if ('item' in c)
      r = (needs(inventory, 'inventory', 'An item condition')?.count(player, c.item) ?? 0) >= c.count;
    else if ('currency' in c)
      r = (needs(inventory, 'inventory', 'A currency condition')?.currency(player) ?? 0) >= c.currency;
    else if ('quest' in c) {
      const state = needs(quests, 'quests', 'A quest condition')?.state(player, c.quest) ?? 'none';
      r = typeof c.is === 'string' ? state === c.is : c.is.includes(state);
    } else if ('canStart' in c)
      r = needs(quests, 'quests', 'A canStart condition')?.canStart(player, c.canStart).ok ?? false;
    else if ('level' in c) r = (needs(stats, 'stats', 'A level condition')?.level(player) ?? 1) >= c.level;
    else if ('script' in c) r = ctx.runScript(c.script, scope.instance, scriptArgs(scope, c.args)) === true;
    else {
      const check = conditions.get(c.check);
      if (check === undefined)
        warnOnce(`check:${c.check}`, `Unknown condition '${c.check}' (dialogue.condition registers it).`);
      r = check?.({ ...scope, args: c.args }) ?? false;
    }
    return c.not ? !r : r;
  };
  const all = (list: readonly Condition[], scope: DialogueScope): boolean => list.every((c) => test(c, scope));

  const run = (a: Action, scope: DialogueScope): void => {
    const { player, instance } = scope;
    if ('setFlag' in a) needs(flags, 'flags', 'setFlag')?.set(player, a.setFlag, a.value);
    else if ('addFlag' in a) needs(flags, 'flags', 'addFlag')?.add(player, a.addFlag, a.by);
    else if ('give' in a) {
      const inv = needs(inventory, 'inventory', 'give');
      const left = inv?.give(player, a.give, a.count) ?? 0;
      const pos = instance.entities.get(player, Position);
      if (inv !== undefined && left > 0 && pos !== undefined)
        inv.spawnGround(instance, pos, a.give, left, [playerName(player)]);
    } else if ('take' in a) needs(inventory, 'inventory', 'take')?.take(player, a.take, a.count);
    else if ('currency' in a) needs(inventory, 'inventory', 'currency')?.addCurrency(player, a.currency);
    else if ('xp' in a) needs(stats, 'stats', 'xp')?.addXp(player, a.xp);
    else if ('startQuest' in a) needs(quests, 'quests', 'startQuest')?.start(player, a.startQuest);
    else if ('completeQuest' in a) needs(quests, 'quests', 'completeQuest')?.complete(player, a.completeQuest);
    else if ('openShop' in a) {
      const api = needs(shops, 'shops', 'openShop');
      if (api !== undefined) {
        end(player);
        api.open(player, a.openShop, scope.speaker);
      }
    } else if ('script' in a) ctx.runScript(a.script, instance, scriptArgs(scope, a.args));
    else {
      const fn = actions.get(a.run);
      if (fn === undefined) warnOnce(`run:${a.run}`, `Unknown action '${a.run}' (dialogue.action registers it).`);
      fn?.({ ...scope, args: a.args });
    }
  };

  const scopeOf = (player: EntityId, s: Session): DialogueScope | undefined => {
    const instance = world.instanceOf(player);
    return instance === undefined
      ? undefined
      : { instance, player, speaker: s.speaker, dialogue: s.dialogue, args: {} };
  };
  const resolve = (g: Goto | undefined, scope: DialogueScope): string | undefined => {
    if (g === undefined) return undefined;
    if (typeof g === 'string') return g;
    return g.find((e) => all(e.if, scope))?.to;
  };

  const end = (player: EntityId): void => {
    const s = sessions.get(player);
    if (s === undefined) return;
    sessions.delete(player);
    const instance = world.instanceOf(player);
    if (instance === undefined) return;
    instance.entities.set(player, OpenDialogue, null);
    instance.events.emit(DialogueEnded, { player, dialogue: s.dialogue });
  };

  /** Enters a node: runs its actions, then shows its text and the answers whose conditions hold. */
  const enter = (player: EntityId, s: Session, node: string | undefined, steps = 0): void => {
    const d = content.get(s.dialogue);
    const n = node === undefined ? undefined : d?.nodes[node];
    const scope = scopeOf(player, s);
    if (d === undefined || n === undefined || node === undefined || scope === undefined || steps >= config.maxSteps) {
      end(player);
      return;
    }
    s.node = node;
    for (const a of n.do) run(a, scope);
    if (sessions.get(player) !== s) return; // an action opened another dialogue or ended this one
    const shown: Shown[] = [];
    const texts: string[] = [];
    n.choices.forEach((c, index) => {
      if (!all(c.if, scope)) return;
      shown.push({ kind: 'choice', index });
      texts.push(c.text);
    });
    if (n.choices.length === 0) {
      shown.push(n.next === undefined ? { kind: 'end' } : { kind: 'continue' });
      texts.push(n.next === undefined ? config.endText : config.continueText);
    } else if (shown.length === 0) {
      shown.push({ kind: 'end' });
      texts.push(config.endText);
    }
    s.shown = shown;
    turns += 1;
    s.turn = turns;
    const name = speakerName(d, scope.instance, s.speaker);
    const text = n.text.replaceAll('{player}', playerName(player)).replaceAll('{speaker}', name);
    const view: OpenDialogueValue = {
      dialogue: s.dialogue,
      node,
      speaker: s.speaker,
      name,
      text,
      choices: texts,
      turn: turns,
    };
    scope.instance.entities.set(player, OpenDialogue, view);
  };

  const open = (player: EntityId, id: string, speaker: EntityId | null = null): Result => {
    const d = content.get(id);
    const instance = world.instanceOf(player);
    if (d === undefined) return fail('unknown_dialogue');
    if (instance === undefined) return fail('no_entity');
    end(player);
    const s: Session = { dialogue: id, speaker, node: '', shown: [], turn: 0 };
    sessions.set(player, s);
    const npcId = speaker === null ? undefined : npc?.npcOf(speaker);
    instance.events.emit(DialogueStarted, { player, dialogue: id, speaker, npc: npcId ?? null });
    // Talking counts for quests before the conversation decides what to say.
    if (npcId !== undefined) quests?.progress(player, 'talk', npcId);
    const scope = scopeOf(player, s);
    const first = scope === undefined ? undefined : resolve(d.start, scope);
    enter(player, s, first);
    return OK;
  };

  const near = (instance: MapInstance, a: EntityId, b: EntityId, range: number): boolean => {
    const p = instance.entities.get(a, Position);
    const q = instance.entities.get(b, Position);
    return (
      p !== undefined &&
      q !== undefined &&
      p.floor === q.floor &&
      Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) <= range
    );
  };

  const talk = (player: EntityId, speaker: EntityId): Result => {
    const instance = world.instanceOf(player);
    if (instance === undefined || player === speaker || !instance.entities.exists(speaker)) return fail('no_target');
    const t = instance.entities.get(speaker, Talkable);
    const npcId = t === undefined ? npc?.npcOf(speaker) : undefined;
    const id = t === undefined ? (npcId === undefined ? null : (dialogueOfNpc(npcId) ?? null)) : t.dialogue;
    if (id === null) return fail('nothing_to_say');
    if (!near(instance, player, speaker, config.range)) return fail('too_far');
    return open(player, id, speaker);
  };

  const choose = (player: EntityId, choice: number, turn?: number): Result => {
    const s = sessions.get(player);
    if (s === undefined) return fail('not_talking');
    if (turn !== undefined && turn !== s.turn) return fail('not_shown');
    const shown = s.shown[choice];
    const d = content.get(s.dialogue);
    const n = d?.nodes[s.node];
    const scope = scopeOf(player, s);
    if (shown === undefined || n === undefined || scope === undefined) return fail('no_such_choice');
    if (shown.kind === 'end') {
      end(player);
      return OK;
    }
    if (shown.kind === 'continue') {
      enter(player, s, resolve(n.next, scope));
      return OK;
    }
    const c = n.choices[shown.index];
    if (c === undefined) return fail('no_such_choice');
    if (!all(c.if, scope)) {
      enter(player, s, s.node); // things changed since it was shown: show the node again
      return fail('unavailable');
    }
    scope.instance.events.emit(DialogueChose, { player, dialogue: s.dialogue, node: s.node, choice: c.text });
    for (const a of c.do) run(a, scope);
    if (sessions.get(player) !== s) return OK;
    if (c.to === undefined) end(player);
    else enter(player, s, resolve(c.to, scope));
    return OK;
  };

  const attach = (entity: EntityId, id: string | null): void => {
    const instance = world.instanceOf(entity);
    if (instance === undefined) return;
    if ((instance.entities.get(entity, Talkable)?.dialogue ?? null) !== id)
      instance.entities.set(entity, Talkable, { dialogue: id });
  };

  ctx.intent(TalkIntent, (_instance, entity, { entity: speaker }) => {
    const r = talk(entity, speaker as EntityId);
    return r.ok ? OK : reject(r.code);
  });
  ctx.intent(ChooseIntent, (_instance, entity, { choice, turn }) => {
    const r = choose(entity, choice, turn);
    return r.ok ? OK : reject(r.code);
  });
  ctx.intent(CloseIntent, (_instance, entity) => {
    if (!sessions.has(entity)) return reject('not_talking');
    end(entity);
    return OK;
  });

  if (npc !== undefined) {
    const api = npc;
    ctx.on(NpcSpawned, (_instance, { entity, npc: npcId }) => {
      const id = dialogueOfNpc(npcId);
      if (id !== undefined) attach(entity as EntityId, id);
    });
    // Keeps NPCs' dialogues in step with the content (hot reload, NPCs spawned before this module).
    ctx.system(
      defineSystem({
        id: 'dialogue:npcs',
        every: world.ticksFor(1000),
        run: (instance) => {
          for (const e of api.list(instance)) {
            const npcId = api.npcOf(e);
            const id = npcId === undefined ? undefined : dialogueOfNpc(npcId);
            if (id !== undefined || instance.entities.has(e, Talkable)) attach(e, id ?? null);
          }
        },
      }),
    );
  }

  // Ends conversations whose speaker left or is too far away.
  ctx.system(
    defineSystem({
      id: 'dialogue:range',
      every: world.ticksFor(250),
      run: (instance) => {
        for (const [player, s] of sessions) {
          if (s.speaker === null || !instance.entities.exists(player)) continue;
          if (!instance.entities.exists(s.speaker) || !near(instance, player, s.speaker, config.range + 1)) end(player);
        }
      },
    }),
  );
  ctx.onPlayerLeave((_instance, entity) => {
    end(entity);
  });

  return {
    config,
    dialogue: (id) => content.get(id),
    open,
    talk,
    choose,
    close: end,
    current: (player) =>
      sessions.has(player) ? (world.instanceOf(player)?.entities.get(player, OpenDialogue) ?? undefined) : undefined,
    attach,
    condition: (name, check) => {
      if (conditions.has(name)) throw new Error(`dialogue: condition '${name}' is registered twice.`);
      conditions.set(name, check);
    },
    action: (name, fn) => {
      if (actions.has(name)) throw new Error(`dialogue: action '${name}' is registered twice.`);
      actions.set(name, fn);
    },
  };
});
