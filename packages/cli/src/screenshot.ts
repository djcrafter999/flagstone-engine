import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse, str, UsageError } from './args.ts';
import { dev } from './dev.ts';
import { type Io, reportFailure, reportOk } from './output.ts';
import { runAdminLine, runningServerUrl } from './server-tools.ts';

export const SCREENSHOT_USAGE = `Usage: flagstone screenshot [dir] [options]

Opens the game's browser client in headless Chromium, logs in as a test
user (the dev server's ?name= login) and saves a PNG of the page.

  --as <name>        Account and character to play as (default "screenshot")
  --out <file>       PNG path (default <dir>/data/screenshots/<name>.png)
  --url <url>        Server to open. Default: the running \`flagstone dev\` of
                     the game, or else one started just for the shot (with
                     --db :memory:, so nothing is saved)
  --at <x,y[,floor[,map]]>  Move the character to this tile first (an admin
                     teleport; needs the dev server, not --url)
  --press <keys>     Press keys once playing, comma-separated, in order
                     (Playwright names: KeyI, Enter, ArrowLeft, i, ...)
  --say <text>       Say a chat line (Enter, the text, Enter; needs the chat module)
  --time <HH:MM>     Set the time of day first (the lighting module)
  --weather <id>     Set the weather first: a weather ID or clear (the weather
                     module; on the --at map, else the start map); the wait
                     defaults to 4000 ms so it has faded in
  --command <line>   Run an admin command first (repeatable, in order), e.g.
                     --command "inventory:give screenshot starter:potion 3"
                     (these three need the dev server, not --url)
  --clip <what>      Shoot only part of the page: canvas (the game view) or
                     panel:<id> (a module panel, e.g. panel:inventory; open it
                     with --press)
  --wait-ms <n>      Wait this long once playing, before the shot (default 1500)
  --size <WxH>       Viewport in CSS pixels (default 1280x720)
  --scale <n>        Device scale factor (default 1)
  --browser <path>   Chromium executable (default: Playwright's own, or the
                     PLAYWRIGHT_EXECUTABLE_PATH environment variable)
  --json
`;

function positiveInt(value: string | undefined, fallback: number, what: string): number {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) <= 0)
    throw new UsageError(`${what} must be a positive whole number.`, SCREENSHOT_USAGE);
  return Number(value);
}

/** `flagstone screenshot [dir]`. */
export async function screenshotCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(
    args,
    {
      as: { type: 'string' },
      out: { type: 'string' },
      url: { type: 'string' },
      'wait-ms': { type: 'string' },
      size: { type: 'string' },
      scale: { type: 'string' },
      browser: { type: 'string' },
      at: { type: 'string' },
      press: { type: 'string' },
      say: { type: 'string' },
      clip: { type: 'string' },
      time: { type: 'string' },
      weather: { type: 'string' },
      command: { type: 'string', multiple: true },
    },
    SCREENSHOT_USAGE,
  );
  const json = p.values['json'] === true;
  const dir = p.positionals[0] ?? '.';
  const name = str(p.values['as']) ?? 'screenshot';
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name))
    throw new UsageError('--as takes 3 to 20 letters, digits or _.', SCREENSHOT_USAGE);
  const out = resolve(str(p.values['out']) ?? join(dir, 'data', 'screenshots', `${name}.png`));
  const time = str(p.values['time']);
  if (time !== undefined && !/^\d{1,2}:\d{2}$/.test(time))
    throw new UsageError('--time takes HH:MM, e.g. 22:30.', SCREENSHOT_USAGE);
  const weather = str(p.values['weather']);
  const defaultWait = weather === undefined ? 1500 : 4000;
  const waitMs = str(p.values['wait-ms']) === '0' ? 0 : positiveInt(str(p.values['wait-ms']), defaultWait, '--wait-ms');
  const size = /^(\d+)x(\d+)$/.exec(str(p.values['size']) ?? '1280x720');
  if (size === null) throw new UsageError('--size takes WIDTHxHEIGHT, e.g. 1280x720.', SCREENSHOT_USAGE);
  const scale = Number(str(p.values['scale']) ?? '1');
  if (!(scale > 0 && scale <= 4)) throw new UsageError('--scale takes a number from 0 to 4.', SCREENSHOT_USAGE);
  const executablePath = str(p.values['browser']) ?? process.env['PLAYWRIGHT_EXECUTABLE_PATH'];
  const atText = str(p.values['at']);
  const at = atText === undefined ? undefined : /^(\d+),(\d+)(?:,(-?\d+))?(?:,([a-z0-9_:-]+))?$/.exec(atText);
  if (at === null) throw new UsageError('--at takes x,y or x,y,floor or x,y,floor,map, e.g. 12,9.', SCREENSHOT_USAGE);
  const keys = (str(p.values['press']) ?? '').split(',').filter((k) => k !== '');
  const say = str(p.values['say']);
  const clip = str(p.values['clip']);
  if (clip !== undefined && clip !== 'canvas' && !/^panel:[a-z0-9_:-]+$/.test(clip))
    throw new UsageError('--clip takes canvas or panel:<id>.', SCREENSHOT_USAGE);

  // Which server: --url, the game's running dev server, or one of our own.
  let url = str(p.values['url']) ?? (await runningServerUrl(dir));
  let close: (() => Promise<void>) | undefined;
  if (url === undefined) {
    const log: string[] = [];
    const started = await dev(
      { dir, port: 0, host: '127.0.0.1', seed: 1, json: false, db: ':memory:' },
      { out: (t) => log.push(t), err: (t) => log.push(t) },
    );
    if (typeof started === 'number')
      return reportFailure(io, json, {
        code: 'TWC020',
        message: `Could not start the game for the screenshot:\n${log.join('').trim()}`,
        fix: 'Fix what the message says, or start `flagstone dev` yourself and run this again.',
      });
    url = started.url;
    close = () => started.close();
  }

  let playwright: typeof import('playwright');
  try {
    playwright = await import('playwright');
  } catch {
    await close?.();
    return reportFailure(io, json, {
      code: 'TWC021',
      message: 'Playwright is not installed.',
      fix: 'Run `pnpm install` in the Flagstone repository.',
    });
  }
  let browser: Awaited<ReturnType<typeof playwright.chromium.launch>>;
  try {
    browser = await playwright.chromium.launch(executablePath === undefined ? {} : { executablePath });
  } catch (error) {
    await close?.();
    return reportFailure(io, json, {
      code: 'TWC022',
      message: `Chromium did not start: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`,
      fix: 'Pass --browser <path to a Chromium or Chrome executable>, or install the browser once in the engine checkout: `pnpm --filter @flagstone-engine/e2e install-browsers`.',
    });
  }
  try {
    const page = await browser.newPage({
      viewport: { width: Number(size[1]), height: Number(size[2]) },
      deviceScaleFactor: scale,
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const target = new URL(`/?name=${encodeURIComponent(name)}`, url).href;
    await page.goto(target);
    try {
      await page.waitForSelector('#app[data-state="playing"]', { timeout: 30_000 });
    } catch {
      const status =
        (await page
          .locator('.tw-status')
          .textContent()
          .catch(() => null)) ?? '';
      return reportFailure(io, json, {
        code: 'TWC023',
        message: `The client at ${target} did not reach the game within 30 s.${status === '' ? '' : ` It says: ${status}`}`,
        fix: 'Open the URL in a browser to see why; the dev login needs `flagstone dev` (not a production server).',
      });
    }
    const app = page.locator('#app');
    if (at !== undefined) {
      const [, x, y, floor, map] = at;
      const line = ['teleport', name, x, y, floor ?? '0', ...(map === undefined ? [] : [map])].join(' ');
      const reply = await runAdminLine(dir, line);
      if (!reply.ok)
        return reportFailure(io, json, {
          code: 'TWC024',
          message: `Could not move ${name} to ${atText ?? ''}: ${reply.output}`,
          fix: "Use a walkable tile (`flagstone map ascii <map>`) of a map that lets the character in (its `instancePolicy`), and the game's dev server rather than --url.",
        });
      await app
        .and(page.locator(`[data-self="${x},${y}"]`))
        .waitFor({ timeout: 10_000 })
        .catch(() => undefined);
    }
    const lines = [
      ...(time === undefined ? [] : [`lighting:time ${time}`]),
      ...(weather === undefined ? [] : [`weather:set ${weather}${at?.[4] === undefined ? '' : ` ${at[4]}`}`]),
      ...(p.lists['command'] ?? []),
    ];
    for (const line of lines) {
      const reply = await runAdminLine(dir, line);
      if (!reply.ok)
        return reportFailure(io, json, {
          code: 'TWC024',
          message: `Admin command '${line}' failed: ${reply.output}`,
          fix:
            line.startsWith('lighting:') || line.startsWith('weather:')
              ? 'Enable that module in flagstone.config.ts, check the ID (`flagstone content list`), and use the dev server rather than --url.'
              : 'Check the command with `flagstone admin help`, and use the dev server rather than --url.',
        });
    }
    for (const key of keys) await page.keyboard.press(key);
    if (say !== undefined) {
      const modules = ((await app.getAttribute('data-modules')) ?? '').split(',');
      if (!modules.includes('chat'))
        return reportFailure(io, json, {
          code: 'TWC024',
          message: '--say needs the chat module, which this game does not enable.',
          fix: 'Enable chat in flagstone.config.ts, or leave out --say.',
        });
      await page.keyboard.press('Enter');
      await page.keyboard.type(say);
      await page.keyboard.press('Enter');
    }
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    mkdirSync(dirname(out), { recursive: true });
    if (clip === undefined) await page.screenshot({ path: out });
    else {
      const target =
        clip === 'canvas' ? page.locator('#app > canvas').first() : page.locator(`[data-panel="${clip.slice(6)}"]`);
      if ((await target.count()) === 0 || !(await target.isVisible()))
        return reportFailure(io, json, {
          code: 'TWC025',
          message: `Nothing to clip: ${clip === 'canvas' ? 'the game canvas is missing' : `panel '${clip.slice(6)}' is not open`}.`,
          fix:
            clip === 'canvas'
              ? 'Check the page with a full screenshot.'
              : 'Open the panel with --press (its key), or check its ID with a full screenshot.',
        });
      await target.screenshot({ path: out });
    }
    const info = {
      file: out,
      url: target,
      self: (await app.getAttribute('data-self')) ?? null,
      floor: Number((await app.getAttribute('data-floor')) ?? 0),
      names: ((await app.getAttribute('data-names')) ?? '').split(',').filter((n) => n !== ''),
      pageErrors: errors,
    };
    return reportOk(
      io,
      json,
      info,
      `Saved ${out} (as ${name} at ${info.self ?? '?'}, floor ${info.floor}).${errors.length > 0 ? `\nPage errors:\n${errors.join('\n')}` : ''}`,
    );
  } finally {
    await browser.close();
    await close?.();
  }
}
