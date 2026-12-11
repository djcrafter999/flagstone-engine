/**
 * Default HTML UI kit (Preact with signals): login, registration and the
 * character screen in front of the game. Chat and the panel frame come with
 * the modules that need them.
 */

export { type GameUiOptions, startGameUi } from './app.tsx';
export { type AuthOutcome, authenticate, localTokenStore, logout, TOKEN_KEY, type TokenStore } from './auth.ts';
export {
  CharacterScreen,
  type CharacterScreenProps,
  LoginScreen,
  type LoginScreenProps,
  MessageScreen,
} from './screens.tsx';
export { UI_STYLE } from './style.ts';

/** The npm name of this package. */
export const packageName = '@flagstone-engine/ui';
