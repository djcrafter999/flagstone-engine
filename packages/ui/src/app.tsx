import { type GameClient, type Renderer, startClient } from '@flagstone-engine/client';
import type { CharacterSummary } from '@flagstone-engine/protocol';
import { signal } from '@preact/signals';
import { render } from 'preact';
import { authenticate, localTokenStore, logout, type TokenStore } from './auth.ts';
import { CharacterScreen, LoginScreen, MessageScreen } from './screens.tsx';
import { UI_STYLE } from './style.ts';

export interface GameUiOptions {
  /** The element the game draws into; the UI overlays it. */
  readonly container: HTMLElement;
  /** A fresh renderer for every connection (a stopped client destroys its renderer). */
  readonly renderer: () => Renderer;
  /** Server origin; defaults to the page's. */
  readonly serverUrl?: string;
  /** Shown above the login form. */
  readonly title?: string;
  /** Where the session token is kept; default `localStorage`. */
  readonly tokens?: TokenStore;
  /** The game config's `modules` list (the per-game bundle passes it). */
  readonly modules?: readonly unknown[];
}

type Screen =
  | { readonly name: 'login'; readonly notice: string | null }
  | { readonly name: 'connecting' }
  | { readonly name: 'characters'; readonly account: string; readonly characters: readonly CharacterSummary[] }
  | { readonly name: 'playing' }
  | { readonly name: 'message'; readonly text: string; readonly action: string };

const AUTH_MESSAGES: Readonly<Record<string, string>> = {
  bad_token: 'Your login has expired. Please log in again.',
  banned: 'This account is banned.',
};

/**
 * The default front door of a game: login and registration, then the
 * character screen, then the game. Remembers the token, so a reload goes
 * straight to the characters. Themed with `--tw-ui-*` CSS variables.
 */
export function startGameUi(options: GameUiOptions): { stop(): void } {
  const serverUrl = options.serverUrl ?? window.location.href;
  const tokens = options.tokens ?? localTokenStore();
  const screen = signal<Screen>({ name: 'login', notice: null });
  const error = signal<string | null>(null);
  const busy = signal(false);
  let client: GameClient | null = null;

  const style = document.createElement('style');
  style.textContent = UI_STYLE;
  document.head.append(style);
  const overlay = document.createElement('div');
  overlay.className = 'tw-ui';
  options.container.append(overlay);

  const stopClient = (): void => {
    client?.stop();
    client = null;
  };

  const backToLogin = (notice: string | null): void => {
    stopClient();
    tokens.clear();
    busy.value = false;
    error.value = null;
    screen.value = { name: 'login', notice };
  };

  const connect = (token: string): void => {
    stopClient();
    screen.value = { name: 'connecting' };
    void startClient({
      container: options.container,
      renderer: options.renderer(),
      token,
      ...(options.serverUrl === undefined ? {} : { serverUrl: options.serverUrl }),
      ...(options.modules === undefined ? {} : { modules: options.modules }),
      lobby: {
        characters(account, characters) {
          busy.value = false;
          error.value = null;
          screen.value = { name: 'characters', account: account.name, characters };
        },
        error(_code, message) {
          busy.value = false;
          error.value = message;
        },
        playing() {
          busy.value = false;
          screen.value = { name: 'playing' };
        },
        closed(code, message) {
          if (code === 'bad_token' || code === 'banned') backToLogin(AUTH_MESSAGES[code] ?? message);
          else {
            stopClient();
            screen.value = {
              name: 'message',
              text: code === 'kicked' ? `You were disconnected: ${message}.` : message,
              action: 'Back to characters',
            };
          }
        },
      },
    }).then(
      (c) => {
        client = c;
      },
      (reason: unknown) => {
        console.error(reason);
        screen.value = {
          name: 'message',
          text: 'The game could not be loaded. The server may be restarting.',
          action: 'Try again',
        };
      },
    );
  };

  const submit = (mode: 'login' | 'register', username: string, password: string): void => {
    busy.value = true;
    error.value = null;
    void authenticate(serverUrl, mode, username, password).then((outcome) => {
      busy.value = false;
      if (!outcome.ok) {
        error.value = outcome.message;
        return;
      }
      tokens.set(outcome.token);
      connect(outcome.token);
    });
  };

  const App = () => {
    const s = screen.value;
    switch (s.name) {
      case 'login':
        return (
          <LoginScreen
            title={options.title ?? 'Welcome'}
            busy={busy.value}
            error={error.value}
            notice={s.notice}
            submit={submit}
          />
        );
      case 'characters':
        return (
          <CharacterScreen
            account={s.account}
            characters={s.characters}
            error={error.value}
            busy={busy.value}
            play={(id) => {
              busy.value = true;
              client?.selectCharacter(id);
            }}
            create={(name) => {
              error.value = null;
              client?.createCharacter(name);
            }}
            remove={(id) => {
              error.value = null;
              client?.deleteCharacter(id);
            }}
            logout={() => {
              const token = tokens.get();
              if (token !== null) void logout(serverUrl, token);
              backToLogin('You are logged out.');
            }}
          />
        );
      case 'message':
        return (
          <MessageScreen
            text={s.text}
            action={s.action}
            onAction={() => {
              const token = tokens.get();
              if (token === null) backToLogin(null);
              else connect(token);
            }}
          />
        );
      default:
        return null;
    }
  };

  const token = tokens.get();
  if (token !== null) connect(token);
  render(<App />, overlay);

  return {
    stop() {
      stopClient();
      render(null, overlay);
      overlay.remove();
      style.remove();
    },
  };
}
