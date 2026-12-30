/**
 * Scenario test harness: boots a server in-process and drives bots with
 * simulated time.
 */

export { asciiMap } from './ascii.ts';
export {
  type AsciiGameOptions,
  type AsciiMapSpec,
  asciiGame,
  type GameFolderSpec,
  projectOf,
  specSource,
} from './ascii-game.ts';
export { area, demoGameSpec, fakePng, patternPng, rows, writeGameFolder } from './game-folder.ts';
export { pipe } from './pipe.ts';
export { type ScenarioContext, scenario } from './scenario.ts';
export { type Duration, type StartGameOptions, startGame, TestWorld, type WorldBotOptions } from './world.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/testkit';
