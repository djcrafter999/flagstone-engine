import type { Project } from '@flagstone-engine/schema';
import { test } from 'vitest';
import type { GameFolderSpec } from './ascii-game.ts';
import { type StartGameOptions, startGame, type TestWorld } from './world.ts';

/** What a scenario body receives. */
export interface ScenarioContext {
  /** Boots a game; it is closed when the scenario ends. */
  startGame(source: string | GameFolderSpec | Project, options?: StartGameOptions): Promise<TestWorld>;
}

/**
 * A Vitest test for a gameplay scenario. On failure the error carries the
 * world's tick, an ASCII map and every bot's last messages.
 */
export function scenario(name: string, body: (t: ScenarioContext) => Promise<void>, timeoutMs = 30_000): void {
  test(
    name,
    async () => {
      const worlds: TestWorld[] = [];
      const context: ScenarioContext = {
        async startGame(source, options) {
          const world = await startGame(source, options);
          worlds.push(world);
          return world;
        },
      };
      try {
        await body(context);
      } catch (error) {
        if (error instanceof Error && worlds.length > 0) {
          error.message += `\n\n${worlds.map((w) => w.describe()).join('\n\n')}`;
        }
        throw error;
      } finally {
        for (const w of worlds) w.close();
      }
    },
    timeoutMs,
  );
}
