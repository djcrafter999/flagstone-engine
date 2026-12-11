/**
 * Runs client module parts without a page, for `flagstone map render
 * --effects` (decision 0047). Started by `effects-render.ts` as
 * `node --conditions=browser effects-child.js`, so the game's config
 * imports each module's client part; reads one JSON request on stdin and
 * writes the computed effects as JSON on stdout.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stdin, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';
import { type EffectFrame, headlessClient } from '@flagstone-engine/client';
import type { ClientContent, ServerMessage } from '@flagstone-engine/protocol';

export interface EffectsRequest {
  readonly dir: string;
  readonly content: ClientContent;
  /** Module IDs to set up; empty: every enabled module. */
  readonly only: readonly string[];
  readonly messages: readonly ServerMessage[];
  readonly serverMs: number;
  readonly frame: Omit<EffectFrame, 'ambient' | 'serverMs'>;
}

async function main(): Promise<void> {
  const request = JSON.parse(readFileSync(stdin.fd, 'utf8')) as EffectsRequest;
  const mod: unknown = await import(pathToFileURL(join(request.dir, 'flagstone.config.ts')).href);
  const config = typeof mod === 'object' && mod !== null && 'default' in mod ? mod.default : undefined;
  const modules =
    typeof config === 'object' && config !== null && 'modules' in config && Array.isArray(config.modules)
      ? config.modules
      : [];
  const lines: string[] = [];
  const client = headlessClient({
    content: request.content,
    modules,
    ...(request.only.length === 0 ? {} : { only: request.only }),
    log: (line) => lines.push(line),
  });
  for (const m of request.messages) client.receive(m);
  client.setClock(request.serverMs);
  client.frame(request.frame.nowMs);
  // A first frame starts what needs a frame (bursts, fades), the second is drawn.
  client.effects(request.frame);
  const effects = client.effects(request.frame);
  stdout.write(JSON.stringify({ modules: client.modules, effects, log: lines }));
}

await main();
