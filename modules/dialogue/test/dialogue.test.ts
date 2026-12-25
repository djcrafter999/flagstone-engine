import { combat } from '@flagstone-engine/combat';
import { flags } from '@flagstone-engine/flags';
import { inventory } from '@flagstone-engine/inventory';
import { npc } from '@flagstone-engine/npc';
import { quests } from '@flagstone-engine/quests';
import type { EntityId } from '@flagstone-engine/schema';
import { defineScript } from '@flagstone-engine/sim';
import { stats } from '@flagstone-engine/stats';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { dialogue } from '../src/server.ts';
import { OpenDialogue, Talkable } from '../src/shared.ts';

// Player starts at (1,1); the elder stands at (3,1); a rat at (10,4).
const ROOM = [
  '##############',
  '#............#',
  '#............#',
  '#............#',
  '#............#',
  '##############',
];

const ELDER = {
  npc: 'test:elder',
  start: [
    { if: [{ quest: 'test:rats', is: 'ready' }], to: 'thanks' },
    { if: [{ quest: 'test:rats', is: 'active' }], to: 'waiting' },
    { if: [{ quest: 'test:rats', is: 'done' }], to: 'friend' },
    { to: 'hello' },
  ],
  nodes: {
    hello: {
      text: 'Hello, {player}. I am {speaker}.',
      choices: [
        { text: 'Any work?', if: [{ canStart: 'test:rats' }], do: [{ startQuest: 'test:rats' }], to: 'task' },
        { text: 'Secret', if: [{ flag: 'secret' }], to: 'secret' },
        { text: 'Bye' },
      ],
    },
    task: { text: 'Bring me two rat tails.', next: 'task2' },
    task2: { text: 'Off you go.' },
    waiting: { text: 'Still waiting for those tails.' },
    thanks: {
      text: 'You have them!',
      choices: [{ text: 'Here.', do: [{ completeQuest: 'test:rats' }, { setFlag: 'secret' }], to: 'friend' }],
    },
    friend: { text: 'Good to see you, friend.' },
    secret: { text: 'Shh.' },
  },
};

const files = (extra: Record<string, unknown> = {}) => ({
  'content/sprites/rat.sprite.json': {
    image: 'hero.png',
    frameWidth: 16,
    frameHeight: 16,
    animations: { idle: { frames: [0], ms: 100 } },
  },
  'content/npcs/rat.json': { name: 'Rat', sprite: 'test:rat' },
  'content/npcs/elder.json': { name: 'Elder', sprite: 'test:rat', attackable: false, faction: 'town' },
  'content/items/tail.json': { name: 'Rat tail', stackable: true },
  'content/maps/map/entities.json': [
    { id: 'elder', type: 'npc_spawner', x: 3, y: 1, props: { npc: 'test:elder' } },
    { id: 'rat', type: 'npc_spawner', x: 10, y: 4, props: { npc: 'test:rat' } },
  ],
  'content/quests/rats.json': {
    name: 'Rats',
    stages: [{ objectives: [{ talk: 'test:elder' }, { collect: 'test:tail', count: 2 }] }],
    rewards: { currency: 5 },
  },
  'content/dialogues/elder.json': ELDER,
  ...extra,
});

const ALL = [
  [stats, {}],
  [flags, {}],
  [inventory, {}],
  [combat, {}],
  [npc, { factions: { monsters: { hostileTo: [] }, town: {} } }],
  [quests, {}],
  [dialogue, {}],
];

const asked: unknown[] = [];
const isTall = defineScript<{ player: number; args: { min: number } }>(
  'test:is_tall',
  (_ctx, { args }) => args.min < 2,
);
const wave = defineScript<{ player: number; speaker: number | null; dialogue: string }>('test:wave', (_ctx, a) => {
  asked.push(a);
});

async function game(modules: unknown[] = ALL, f: Record<string, unknown> = files()) {
  const world = await startGame(asciiGame(ROOM, { config: { modules, server: { lingerMs: 0 } }, files: f }), {
    scripts: [isTall, wave],
  });
  const instance = world.instance();
  if (instance === undefined) throw new Error('no instance');
  return { world, instance, api: world.server.modules.use('dialogue') };
}

describe('dialogue module', () => {
  it('gives a quest by talking, follows its state, and turns it in', async () => {
    const { world, instance, api } = await game();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const n = world.server.modules.use('npc');
    const q = world.server.modules.use('quests');
    const elder = n.list(instance).find((e) => n.npcOf(e) === 'test:elder') as EntityId;
    const rat = n.list(instance).find((e) => n.npcOf(e) === 'test:rat') as EntityId;
    // NPCs spawned before the module started get their dialogue within a second.
    await world.advance({ seconds: 1 });
    expect(instance.entities.get(elder, Talkable)).toEqual({ dialogue: 'test:elder' });
    expect(await bot.intent('dialogue:talk', { entity: rat })).toEqual({ ok: false, code: 'nothing_to_say' });
    expect(await bot.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: false, code: 'not_talking' });

    expect(await bot.intent('dialogue:talk', { entity: elder })).toEqual({ ok: true });
    await world.advance({ ticks: 1 });
    expect(bot.self().get(OpenDialogue)).toMatchObject({
      name: 'Elder',
      text: 'Hello, ada. I am Elder.',
      choices: ['Any work?', 'Bye'],
    });
    expect(await bot.intent('dialogue:choose', { choice: 5 })).toEqual({ ok: false, code: 'no_such_choice' });
    expect(await bot.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true });
    expect(q.state(me, 'test:rats')).toBe('active');
    expect(api.current(me)).toMatchObject({ node: 'task', choices: ['Continue'] });
    await bot.intent('dialogue:choose', { choice: 0 });
    expect(api.current(me)).toMatchObject({ node: 'task2', choices: ['Goodbye'] });
    await bot.intent('dialogue:choose', { choice: 0 });
    expect(api.current(me)).toBeUndefined();
    await world.advance({ ticks: 1 });
    expect(bot.self().get(OpenDialogue)).toBeNull();

    // The quest's talk objective needs a talk after it started.
    expect(q.objectives(me, 'test:rats')[0]).toMatchObject({ done: false });
    await bot.intent('dialogue:talk', { entity: elder });
    expect(q.objectives(me, 'test:rats')[0]).toMatchObject({ done: true });
    expect(api.current(me)?.text).toBe('Still waiting for those tails.');
    world.server.modules.use('inventory').give(me, 'test:tail', 2);
    await bot.intent('dialogue:talk', { entity: elder });
    expect(api.current(me)).toMatchObject({ node: 'thanks', choices: ['Here.'] });
    await bot.intent('dialogue:choose', { choice: 0 });
    expect(q.state(me, 'test:rats')).toBe('done');
    expect(world.server.modules.use('inventory').currency(me)).toBe(5);
    expect(api.current(me)?.node).toBe('friend');
    await bot.intent('dialogue:close', {});
    await bot.intent('dialogue:talk', { entity: elder });
    expect(api.current(me)?.node).toBe('friend');
    world.close();
  });

  it('shows choices by flags, scripts and registered checks; runs actions; ends out of range', async () => {
    const f = files({
      'content/dialogues/sign.json': {
        speaker: 'Sign',
        start: 'a',
        nodes: {
          a: {
            text: 'A sign.',
            do: [{ addFlag: 'read', by: 2 }, { script: 'test:wave' }],
            choices: [
              { text: 'Tall', if: [{ script: 'test:is_tall', args: { min: 1 } }] },
              { text: 'Short', if: [{ script: 'test:is_tall', args: { min: 5 } }] },
              { text: 'Read twice', if: [{ flag: 'read', min: 2 }], do: [{ run: 'test:poke' }], to: 'a' },
              { text: 'Never', if: [{ flag: 'read', is: 2, not: true }] },
              { text: 'Lucky', if: [{ check: 'test:lucky' }] },
            ],
          },
        },
      },
    });
    const { world, instance, api } = await game(ALL, f);
    const pokes: unknown[] = [];
    api.condition('test:lucky', () => true);
    api.action('test:poke', (s) => pokes.push(s.dialogue));
    expect(() => api.condition('test:lucky', () => false)).toThrow();
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    asked.length = 0;
    expect(api.open(me, 'test:sign')).toEqual({ ok: true });
    expect(api.current(me)).toMatchObject({ name: 'Sign', choices: ['Tall', 'Read twice', 'Lucky'] });
    expect(asked).toEqual([{ player: me, speaker: null, dialogue: 'test:sign', args: {} }]);
    expect(api.choose(me, 1)).toEqual({ ok: true });
    expect(pokes).toEqual(['test:sign']);
    expect(world.server.modules.use('flags').get(me, 'read')).toBe(4);
    expect(api.current(me)?.choices).toEqual(['Tall', 'Read twice', 'Never', 'Lucky']);
    expect(api.open(me, 'test:nope')).toEqual({ ok: false, code: 'unknown_dialogue' });

    // Talking to the elder, then walking away, ends the conversation.
    const n = world.server.modules.use('npc');
    const elder = n.list(instance).find((e) => n.npcOf(e) === 'test:elder') as EntityId;
    await bot.moveTo(8, 4);
    expect(await bot.intent('dialogue:talk', { entity: elder })).toEqual({ ok: false, code: 'too_far' });
    await bot.moveTo(2, 2);
    expect(await bot.intent('dialogue:talk', { entity: elder })).toEqual({ ok: true });
    await bot.moveTo(8, 4);
    await world.advance({ ms: 500 });
    expect(api.current(me)).toBeUndefined();
    world.close();
  });

  it('works alone: scripts open dialogues, missing modules make conditions false', async () => {
    const f = {
      'content/dialogues/hint.json': {
        start: [{ if: [{ flag: 'x' }], to: 'b' }, { to: 'a' }],
        nodes: {
          a: { text: 'Hint', do: [{ setFlag: 'x' }], choices: [{ text: 'Needs item', if: [{ item: 'test:tail' }] }] },
          b: { text: 'B' },
        },
      },
    };
    const { world, api } = await game([[dialogue, {}]], f);
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    expect(api.open(me, 'test:hint')).toEqual({ ok: true });
    expect(api.current(me)).toMatchObject({ node: 'a', name: '', choices: ['Goodbye'] });
    expect(await bot.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true });
    expect(api.current(me)).toBeUndefined();
    world.close();
  });

  it('reports broken node links when the game is checked', async () => {
    const bad = { start: 'nowhere', nodes: { a: { text: 'A', choices: [{ text: 'x', to: 'b' }] } } };
    await expect(game(ALL, files({ 'content/dialogues/bad.json': bad }))).rejects.toThrow(/No node 'nowhere'/);
  });

  it('refuses an answer to a node that is no longer shown (#219)', async () => {
    const quiz = {
      start: 'intro',
      nodes: {
        intro: { text: 'Ready?', next: 'one' },
        one: {
          text: 'One?',
          choices: [
            { text: 'A', to: 'two' },
            { text: 'Again', to: 'one' },
          ],
        },
        two: { text: 'Two?', choices: [{ text: 'B', do: [{ setFlag: 'answered_two' }] }] },
      },
    };
    const { world, api } = await game(ALL, files({ 'content/dialogues/quiz.json': quiz }));
    const bot = await world.bot('ada');
    const me = bot.self().id as EntityId;
    const shown = async (): Promise<number> => {
      await world.advance({ ticks: 1 });
      return bot.self().get(OpenDialogue)?.turn ?? -1;
    };
    const stale = { ok: false, code: 'not_shown' };

    // Two clicks on Continue: the second doesn't answer the question after it.
    api.open(me, 'test:quiz');
    const intro = await shown();
    const twice = [
      { choice: 0, turn: intro },
      { choice: 0, turn: intro },
    ].map((d) => bot.intent('dialogue:choose', d));
    expect(await Promise.all(twice)).toEqual([{ ok: true }, stale]);
    expect(api.current(me)?.node).toBe('one');

    // A node that leads back to itself is a new question each time.
    const one = await shown();
    expect(await bot.intent('dialogue:choose', { choice: 1, turn: one })).toEqual({ ok: true });
    expect(await bot.intent('dialogue:choose', { choice: 0, turn: one })).toEqual(stale);
    expect(api.current(me)?.node).toBe('one');

    // Opened again meanwhile: an answer to the old conversation doesn't count.
    const old = await shown();
    api.open(me, 'test:quiz');
    expect(await bot.intent('dialogue:choose', { choice: 0, turn: old })).toEqual(stale);

    // Without a turn (panels and bots that leave it out) the answer goes to whatever is shown.
    expect(await bot.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true });
    expect(await bot.intent('dialogue:choose', { choice: 0 })).toEqual({ ok: true });
    expect(api.current(me)?.node).toBe('two');
    expect(world.server.modules.use('flags').get(me, 'answered_two')).toBe(0);
  });
});
