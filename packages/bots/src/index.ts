/**
 * Headless client that speaks the real protocol. Runs against a live server
 * in real time, or in simulated time through `@flagstone-engine/testkit`.
 */

export { Bot, type BotOptions, type BotResult, BotTimeoutError, type EntityView } from './bot.ts';
export { AuthError, authenticate, type ConnectBotOptions, connectBot } from './connect.ts';
export { type EditorAnswer, EditorBot, type EditorBotOptions, type EditorPresence } from './editor-bot.ts';
export { type BotClock, type BotTransport, delayTransport, realtimeClock, webSocketTransport } from './transport.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/bots';
