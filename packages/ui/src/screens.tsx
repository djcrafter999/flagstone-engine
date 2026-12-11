import type { CharacterSummary } from '@flagstone-engine/protocol';
import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';

export interface LoginScreenProps {
  readonly title: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  submit(mode: 'login' | 'register', username: string, password: string): void;
}

/** Log in or create an account. */
export function LoginScreen(props: LoginScreenProps): JSX.Element {
  const username = useSignal('');
  const password = useSignal('');
  const mode = useSignal<'login' | 'register'>('login');
  const onSubmit = (event: Event): void => {
    event.preventDefault();
    props.submit(mode.value, username.value.trim(), password.value);
  };
  return (
    <form class="tw-ui-panel tw-ui-login" onSubmit={onSubmit} aria-label="Log in">
      <h1>{props.title}</h1>
      {props.notice !== null && <p class="tw-ui-notice">{props.notice}</p>}
      <label>
        Username
        <input
          name="username"
          autocomplete="username"
          required
          minLength={3}
          maxLength={20}
          pattern="[A-Za-z0-9_]{3,20}"
          value={username.value}
          onInput={(e) => {
            username.value = e.currentTarget.value;
          }}
        />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          autocomplete={mode.value === 'login' ? 'current-password' : 'new-password'}
          required
          minLength={8}
          maxLength={128}
          value={password.value}
          onInput={(e) => {
            password.value = e.currentTarget.value;
          }}
        />
      </label>
      {props.error !== null && (
        <p class="tw-ui-error" role="alert">
          {props.error}
        </p>
      )}
      <div class="tw-ui-row">
        <button type="submit" disabled={props.busy}>
          {mode.value === 'login' ? 'Log in' : 'Create account'}
        </button>
        <button
          type="button"
          class="tw-ui-link"
          onClick={() => {
            mode.value = mode.value === 'login' ? 'register' : 'login';
          }}
        >
          {mode.value === 'login' ? 'New here? Create an account' : 'Have an account? Log in'}
        </button>
      </div>
    </form>
  );
}

export interface CharacterScreenProps {
  readonly account: string;
  readonly characters: readonly CharacterSummary[];
  readonly error: string | null;
  readonly busy: boolean;
  play(id: number): void;
  create(name: string): void;
  remove(id: number): void;
  logout(): void;
}

/** Pick, create or delete a character. Deleting asks once more. */
export function CharacterScreen(props: CharacterScreenProps): JSX.Element {
  const name = useSignal('');
  const confirming = useSignal<number | null>(null);
  const onCreate = (event: Event): void => {
    event.preventDefault();
    if (name.value.trim() === '') return;
    props.create(name.value.trim());
    name.value = '';
  };
  return (
    <div class="tw-ui-panel tw-ui-characters" role="dialog" aria-label="Characters">
      <h1>Characters</h1>
      <p class="tw-ui-account">
        Logged in as <strong>{props.account}</strong>{' '}
        <button type="button" class="tw-ui-link" onClick={props.logout}>
          Log out
        </button>
      </p>
      {props.characters.length === 0 ? (
        <p>No characters yet. Create one below.</p>
      ) : (
        <ul>
          {props.characters.map((c) => (
            <li key={c.id}>
              <span class="tw-ui-name">{c.name}</span>
              <button type="button" disabled={props.busy} onClick={() => props.play(c.id)}>
                Play
              </button>
              <button
                type="button"
                class="tw-ui-danger"
                disabled={props.busy}
                onClick={() => {
                  if (confirming.value === c.id) {
                    confirming.value = null;
                    props.remove(c.id);
                  } else confirming.value = c.id;
                }}
              >
                {confirming.value === c.id ? `Really delete ${c.name}?` : 'Delete'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form class="tw-ui-row" onSubmit={onCreate} aria-label="New character">
        <input
          name="character"
          placeholder="New character name"
          required
          maxLength={16}
          pattern="[A-Za-z0-9_]{1,16}"
          value={name.value}
          onInput={(e) => {
            name.value = e.currentTarget.value;
          }}
        />
        <button type="submit" disabled={props.busy}>
          Create
        </button>
      </form>
      {props.error !== null && (
        <p class="tw-ui-error" role="alert">
          {props.error}
        </p>
      )}
    </div>
  );
}

/** A message with one action (connection lost for good, kicked). */
export function MessageScreen(props: { text: string; action: string; onAction(): void }): JSX.Element {
  return (
    <div class="tw-ui-panel" role="dialog" aria-label="Message">
      <p>{props.text}</p>
      <button type="button" onClick={props.onAction}>
        {props.action}
      </button>
    </div>
  );
}
