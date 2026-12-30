import { headlessClient } from '@flagstone-engine/client';
import { clientContent } from '@flagstone-engine/server';
import { asciiGame, startGame } from '@flagstone-engine/testkit';
import { describe, expect, it } from 'vitest';
import { chat as chatClient } from '../src/client.ts';
import { chat } from '../src/server.ts';
import { speechMs, wrapSpeech } from '../src/speech.ts';

async function client(config: Record<string, unknown>) {
  const world = await startGame(asciiGame(['####', '#..#', '####'], { config: { modules: [[chat, config]] } }));
  const made = headlessClient({
    content: clientContent(world.server.project, 0, world.server.modules.contentTypes),
    modules: [[chatClient, config]],
  });
  world.close();
  return { sent: made.sent, api: made.use('chat') };
}

describe('chat client', () => {
  it('frees the slash words of channels that are off', async () => {
    const on = await client({});
    on.api.channel({ channel: 'game:group', label: 'Group', slash: 'g' });
    on.api.submit('/g hello');
    expect(on.sent.at(-1)).toMatchObject({ kind: 'intent', data: { channel: 'global', text: 'hello' } });

    const off = await client({ global: false, whisper: false });
    off.api.submit('/g hello');
    expect(off.sent.at(-1)).toMatchObject({ kind: 'command', name: '/g hello' });
    off.api.submit('/w ada hello');
    expect(off.sent.at(-1)).toMatchObject({ kind: 'command', name: '/w ada hello' });
    off.api.channel({ channel: 'game:group', label: 'Group', slash: 'g' });
    off.api.submit('/g hello');
    expect(off.sent.at(-1)).toMatchObject({ kind: 'intent', data: { channel: 'game:group', text: 'hello' } });
  });

  it('shows all of a long line over the speaker, and says when it does not', () => {
    expect(wrapSpeech('hello')).toBe('hello');
    expect(wrapSpeech("I'm not scared. I'm not. Hold my hand anyway.")).toBe(
      "I'm not scared. I'm not. Hold my hand\nanyway.",
    );
    expect(
      wrapSpeech('x'.repeat(90))
        .split('\n')
        .map((l) => l.length),
    ).toEqual([40, 40, 10]);
    const long = wrapSpeech('word '.repeat(100)).split('\n');
    expect(long).toHaveLength(6);
    expect(long.every((l) => l.length <= 40)).toBe(true);
    expect(long.at(-1)).toMatch(/\.\.\.$/);
    expect(speechMs('hello')).toBe(2500);
    expect(speechMs('x'.repeat(100))).toBeGreaterThan(speechMs('x'.repeat(50)));
  });
});
