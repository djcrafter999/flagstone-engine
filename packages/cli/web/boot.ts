// The browser app of `flagstone dev`: wires the client to the Pixi renderer
// and the UI kit. Lives in the cli package because it is the one package
// allowed to depend on all of them. `main.ts` boots it with no
// modules; a game with modules gets its own bundle whose entry passes the
// config's module list.
import { startClient } from '@flagstone-engine/client';
import { PixiRenderer } from '@flagstone-engine/renderer-pixi';
import { startGameUi } from '@flagstone-engine/ui';

/** Starts the page: the login and character screens, or `?name=` straight into the game. */
export function boot(modules: readonly unknown[]): void {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (app === null) throw new Error('Missing #app element.');
  const container: HTMLDivElement = app;

  // `?name=alice`: log in as `alice` with a fixed development password,
  // registering the account the first time, and play the character `alice`.
  async function token(name: string): Promise<string> {
    const body = JSON.stringify({ username: name, password: `${name}-dev-password` });
    const post = (path: string) =>
      fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    let response = await post('/auth/register');
    // Taken: log in. Too many registrations from this address: the account may exist, so try to log in, and
    // report the register error if that fails too.
    if (response.status === 409) response = await post('/auth/login');
    else if (response.status === 429) {
      const login = await post('/auth/login');
      if (login.ok) response = login;
    }
    const result: unknown = await response.json();
    if (typeof result === 'object' && result !== null && 'token' in result && typeof result.token === 'string')
      return result.token;
    throw new Error(`Login failed: ${JSON.stringify(result)}`);
  }

  function join(name: string): void {
    void token(name).then(
      (t) => startClient({ container, renderer: new PixiRenderer(), token: t, character: name, modules }),
      (e: unknown) => {
        container.textContent = e instanceof Error ? e.message : String(e);
      },
    );
  }

  // Hot reload (`flagstone dev`): the server says when content changed. A
  // server without the endpoint answers 404 and the browser stops asking.
  if (typeof EventSource !== 'undefined')
    new EventSource('/dev/events').addEventListener('reload', () => window.location.reload());

  const fromUrl = new URLSearchParams(window.location.search).get('name');
  const loginScreens = (): void => {
    // The server puts the game's name in the title.
    startGameUi({ container, renderer: () => new PixiRenderer(), title: document.title, modules });
  };
  if (fromUrl !== null && fromUrl !== '') {
    // Development shortcut (and the browser tests): skip the login screens.
    // Only `flagstone dev` allows it; a production server shows the login screens.
    void fetch('/health')
      .then((r) => r.json() as Promise<unknown>)
      .then(
        (health) => {
          const dev = typeof health === 'object' && health !== null && 'mode' in health && health.mode === 'dev';
          if (dev) join(fromUrl);
          else loginScreens();
        },
        () => loginScreens(),
      );
  } else loginScreens();
}
