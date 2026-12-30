import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Bot, connectBot } from '@flagstone-engine/bots';
import type { Locator, Page } from 'playwright';
import { PNG } from 'pngjs';
import { parse, str, UsageError } from './args.ts';
import {
  CaptureCheckError,
  type CaptureContext,
  type CapturePlayer,
  type CaptureScript,
  captureScriptOf,
} from './capture-script.ts';
import { dev } from './dev.ts';
import { encodeGif, type GifFrame } from './gif.ts';
import { type Io, reportFailure, reportOk } from './output.ts';
import { type AdminTarget, newAdminToken, runAdminLine } from './server-tools.ts';

export const CAPTURE_USAGE = `Usage: flagstone capture <script> [dir] [options]

Plays the game from a script while the browser client records it: the
script drives one player in headless Chromium (mouse and keys) and bots
as the other players, and saves PNG stills and animated GIFs. A check in
the script that fails makes the command fail, so a capture is also a test
of real play. The server is a fresh \`flagstone dev\` of the game (seed 1,
an in-memory database), so a script sees the same world each time.

The script is a TypeScript or JavaScript module:

  import { capture } from '@flagstone-engine/cli';
  export const walk = capture(async (c) => {
    await c.admin('lighting:time 10:00');
    const bob = await c.bot('bob');
    c.record();
    await c.player.walkTo(12, 9);
    c.expect(bob.find('capture') !== undefined, 'bob sees the player');
    await c.stop('walk');            // <out>/walk.gif
    await c.shot('square');          // <out>/square.png
  });

  --as <name>        The browser player's account and character (default "capture")
  --out <dir>        Where stills and GIFs go (default <dir>/data/captures)
  --webm <file>      Also save a video of the whole run (WebM)
  --url <url>        Play on this server instead of a fresh one (admin
                     commands then need its admin.json in <dir>/data)
  --size <WxH>       Viewport in CSS pixels (default 960x540)
  --timeout-ms <n>   Give up after this long (default 180000)
  --browser <path>   Chromium executable (default: Playwright's own, or the
                     PLAYWRIGHT_EXECUTABLE_PATH environment variable)
  --json
`;

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Moves the mouse onto a tile of the game view, measuring the view's scale from `data-pointer`. */
async function pointAt(page: Page, cell: { x: number; y: number }): Promise<{ x: number; y: number } | undefined> {
  const canvas = page.locator('#app > canvas').first();
  const box = await canvas.boundingBox();
  if (box === null) return undefined;
  const pointer = async (): Promise<[number, number] | undefined> => {
    const v = await page.locator('#app').getAttribute('data-pointer');
    const m = v === null ? null : /^(-?\d+),(-?\d+)$/.exec(v);
    return m === null ? undefined : [Number(m[1]), Number(m[2])];
  };
  let px = box.x + box.width / 2;
  let py = box.y + box.height / 2;
  await page.mouse.move(px, py);
  const a = await pointer();
  await page.mouse.move(px + 96, py);
  const b = await pointer();
  const size = a !== undefined && b !== undefined && b[0] !== a[0] ? 96 / (b[0] - a[0]) : 32;
  for (let i = 0; i < 8; i++) {
    if (px < box.x || py < box.y || px >= box.x + box.width || py >= box.y + box.height) return undefined;
    await page.mouse.move(px, py);
    const at = await pointer();
    if (at === undefined) return undefined;
    if (at[0] === cell.x && at[1] === cell.y) return { x: px, y: py };
    px += (cell.x - at[0]) * size;
    py += (cell.y - at[1]) * size;
  }
  return undefined;
}

/** The recording of the game view: canvas screenshots at a steady rate. */
class Recorder {
  private frames: { png: Buffer; at: number }[] = [];
  private running = false;
  private loop: Promise<void> = Promise.resolve();
  private intervalMs = 100;
  private readonly canvas: Locator;
  constructor(canvas: Locator) {
    this.canvas = canvas;
  }

  get active(): boolean {
    return this.running;
  }

  start(fps: number): void {
    this.frames = [];
    this.intervalMs = 1000 / fps;
    this.running = true;
    this.loop = (async () => {
      while (this.running) {
        const at = performance.now();
        const png = await this.canvas.screenshot({ type: 'png' }).catch(() => undefined);
        if (png !== undefined) this.frames.push({ png, at });
        await sleep(Math.max(0, this.intervalMs - (performance.now() - at)));
      }
    })();
  }

  async stop(): Promise<GifFrame[]> {
    this.running = false;
    await this.loop;
    const decoded = this.frames.map((f) => ({ image: PNG.sync.read(f.png), at: f.at }));
    const width = Math.min(...decoded.map((d) => d.image.width));
    const height = Math.min(...decoded.map((d) => d.image.height));
    return decoded.map((d, i) => {
      const { image } = d;
      let rgba = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.length);
      if (image.width !== width || image.height !== height) {
        const cropped = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++)
          cropped.set(rgba.subarray(y * image.width * 4, (y * image.width + width) * 4), y * width * 4);
        rgba = cropped;
      }
      const next = decoded[i + 1];
      return { width, height, rgba, delayMs: next === undefined ? this.intervalMs : next.at - d.at };
    });
  }
}

/** `flagstone capture <script> [dir]`. */
export async function captureCommand(args: readonly string[], io: Io): Promise<number> {
  const p = parse(
    args,
    {
      as: { type: 'string' },
      out: { type: 'string' },
      webm: { type: 'string' },
      url: { type: 'string' },
      size: { type: 'string' },
      'timeout-ms': { type: 'string' },
      browser: { type: 'string' },
    },
    CAPTURE_USAGE,
  );
  const json = p.values['json'] === true;
  const scriptPath = p.positionals[0];
  if (scriptPath === undefined) throw new UsageError('Name the capture script.', CAPTURE_USAGE);
  const dir = p.positionals[1] ?? '.';
  const name = str(p.values['as']) ?? 'capture';
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name))
    throw new UsageError('--as takes 3 to 20 letters, digits or _.', CAPTURE_USAGE);
  const outDir = resolve(str(p.values['out']) ?? join(dir, 'data', 'captures'));
  const webm = str(p.values['webm']);
  const size = /^(\d+)x(\d+)$/.exec(str(p.values['size']) ?? '960x540');
  if (size === null) throw new UsageError('--size takes WIDTHxHEIGHT, e.g. 960x540.', CAPTURE_USAGE);
  const timeoutText = str(p.values['timeout-ms']) ?? '180000';
  if (!/^\d+$/.test(timeoutText) || Number(timeoutText) <= 0)
    throw new UsageError('--timeout-ms must be a positive whole number.', CAPTURE_USAGE);
  const timeoutMs = Number(timeoutText);
  const executablePath = str(p.values['browser']) ?? process.env['PLAYWRIGHT_EXECUTABLE_PATH'];

  // The script first: a broken one fails before anything starts.
  let script: CaptureScript;
  try {
    const loaded: Record<string, unknown> = await import(pathToFileURL(resolve(scriptPath)).href);
    const found = captureScriptOf(loaded);
    if (typeof found === 'string') throw new Error(found);
    script = found;
  } catch (error) {
    return reportFailure(io, json, {
      code: 'TWC043',
      message: `Could not load the capture script ${scriptPath}: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`,
      fix: "Check the path, and export the script as `export const walk = capture(async (c) => { ... })`, with `capture` from '@flagstone-engine/cli'.",
    });
  }

  // The server: a fresh dev server of the game (no admin.json, so a running one is left alone), or --url.
  let url = str(p.values['url']);
  let admin: AdminTarget = dir;
  let close: (() => Promise<void>) | undefined;
  if (url === undefined) {
    const log: string[] = [];
    const token = newAdminToken();
    const started = await dev(
      {
        dir,
        port: 0,
        host: '127.0.0.1',
        seed: 1,
        json: false,
        db: ':memory:',
        watch: false,
        adminToken: token,
        adminFile: false,
      },
      { out: (t) => log.push(t), err: (t) => log.push(t) },
    );
    if (typeof started === 'number')
      return reportFailure(io, json, {
        code: 'TWC020',
        message: `Could not start the game for the capture:\n${log.join('').trim()}`,
        fix: 'Fix what the message says (`flagstone validate` checks the game).',
      });
    url = started.url;
    admin = { url: started.url, token };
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

  const viewport = { width: Number(size[1]), height: Number(size[2]) };
  const videoDir = webm === undefined ? undefined : mkdtempSync(join(tmpdir(), 'flagstone-capture-'));
  const bots: Bot[] = [];
  const files: string[] = [];
  const errors: string[] = [];
  try {
    const context = await browser.newContext({
      viewport,
      ...(videoDir === undefined ? {} : { recordVideo: { dir: videoDir, size: viewport } }),
    });
    let page: Page;
    try {
      page = await context.newPage();
    } catch (error) {
      return reportFailure(io, json, {
        code: 'TWC045',
        message: `The browser page did not open${videoDir === undefined ? '' : ' with video recording'}: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`,
        fix: "Video (--webm) needs Playwright's ffmpeg: run `npx playwright install ffmpeg` in the engine checkout, or leave out --webm.",
      });
    }
    page.on('pageerror', (e) => errors.push(e.message));
    const target = new URL(`/?name=${encodeURIComponent(name)}`, url).href;
    await page.goto(target);
    try {
      await page.waitForSelector('#app[data-state="playing"]', { timeout: 30_000 });
    } catch {
      return reportFailure(io, json, {
        code: 'TWC023',
        message: `The client at ${target} did not reach the game within 30 s.`,
        fix: 'Open the URL in a browser to see why; the dev login needs `flagstone dev` (not a production server).',
      });
    }
    const app = page.locator('#app');
    const canvas = page.locator('#app > canvas').first();
    const recorder = new Recorder(canvas);
    const serverUrl = url;
    mkdirSync(outDir, { recursive: true });
    const fileFor = (base: string, ext: string): string => {
      if (!NAME.test(base)) throw new CaptureCheckError(`'${base}' is not a file name: use letters, digits, _ and -.`);
      return join(outDir, `${base}.${ext}`);
    };
    const waitFor: CaptureContext['waitFor'] = async (check, options = {}) => {
      const until = Date.now() + (options.timeoutMs ?? 15_000);
      while (!(await check())) {
        if (Date.now() > until)
          throw new CaptureCheckError(options.message ?? 'A waitFor condition did not hold in time.');
        await sleep(50);
      }
    };
    const player: CapturePlayer = {
      name,
      at: async () => {
        const [x = 0, y = 0] = ((await app.getAttribute('data-self')) ?? '0,0').split(',').map(Number);
        return { x, y };
      },
      walkTo: async (x, y, options = {}) => {
        const at = await pointAt(page, { x, y });
        if (at === undefined)
          throw new CaptureCheckError(`Tile ${x},${y} is not in view, so the player cannot click it.`);
        await page.mouse.click(at.x, at.y);
        await waitFor(async () => (await app.getAttribute('data-self')) === `${x},${y}`, {
          timeoutMs: options.timeoutMs ?? 15_000,
          message: `${name} did not reach ${x},${y}.`,
        });
      },
      click: async (x, y, options = {}) => {
        const at = await pointAt(page, { x, y });
        if (at === undefined)
          throw new CaptureCheckError(`Tile ${x},${y} is not in view, so the player cannot click it.`);
        await page.mouse.click(at.x, at.y, { button: options.button ?? 'left' });
      },
      press: (key) => page.keyboard.press(key),
      hold: async (key, ms) => {
        await page.keyboard.down(key);
        await sleep(ms);
        await page.keyboard.up(key);
      },
      say: async (text) => {
        await page.keyboard.press('Enter');
        await page.keyboard.type(text);
        await page.keyboard.press('Enter');
      },
      attribute: (attr) => app.getAttribute(`data-${attr}`),
      panel: async (id) => {
        const el = page.locator(`[data-panel="${id}"]`);
        return (await el.count()) > 0 && (await el.isVisible()) ? await el.innerText() : null;
      },
      button: async (id, text, options = {}) => {
        // Hidden buttons do not count: getByRole leaves them out.
        const all = page.locator(`[data-panel="${id}"]`).getByRole('button');
        const wanted = all.filter({ hasText: new RegExp(text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')) }).first();
        try {
          await wanted.click({ timeout: options.timeoutMs ?? 5_000 });
        } catch {
          const open = await page.locator(`[data-panel="${id}"]`).isVisible();
          const labels = [...new Set((await all.allInnerTexts()).map((t) => `'${t.trim()}'`))];
          const why = !open
            ? 'the panel is not open'
            : (await wanted.count()) > 0
              ? 'the button could not be clicked: it is disabled or something covers it'
              : labels.length === 0
                ? 'the panel has no buttons'
                : `its buttons are ${labels.join(', ')}`;
          throw new CaptureCheckError(`No click on a button '${text}' in panel '${id}': ${why}.`);
        }
      },
    };
    const c: CaptureContext = {
      player,
      url: serverUrl,
      bot: async (botName) => {
        const bot = await connectBot(serverUrl, { name: botName });
        bots.push(bot);
        return bot;
      },
      admin: async (line) => {
        const reply = await runAdminLine(admin, line);
        if (!reply.ok) throw new CaptureCheckError(`Admin command '${line}' failed: ${reply.output}`);
        return reply.output;
      },
      wait: sleep,
      waitFor,
      shot: async (base, options = {}) => {
        const file = fileFor(base, 'png');
        if (options.clip === 'page') await page.screenshot({ path: file });
        else await canvas.screenshot({ path: file });
        files.push(file);
        return file;
      },
      record: (options = {}) => {
        const fps = options.fps ?? 10;
        if (!(fps > 0 && fps <= 25)) throw new CaptureCheckError('record() takes fps from 1 to 25.');
        recorder.start(fps);
      },
      stop: async (base) => {
        const file = fileFor(base, 'gif');
        if (!recorder.active) throw new CaptureCheckError('stop() without record().');
        const frames = await recorder.stop();
        if (frames.length === 0) throw new CaptureCheckError('The recording has no frames.');
        writeFileSync(file, encodeGif(frames));
        files.push(file);
        return file;
      },
      expect: (ok, message) => {
        if (!ok) throw new CaptureCheckError(message);
      },
    };

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        script(c),
        new Promise<never>((_, fail) => {
          timer = setTimeout(
            () => fail(new CaptureCheckError(`The script did not finish within ${timeoutMs} ms.`)),
            timeoutMs,
          );
        }),
      ]);
    } catch (error) {
      if (recorder.active) await recorder.stop();
      const check = error instanceof CaptureCheckError;
      return reportFailure(io, json, {
        code: 'TWC044',
        message: `The capture script ${check ? 'failed a check' : 'threw'}: ${error instanceof Error ? error.message : String(error)}`,
        fix: check
          ? 'The game did not do what the script expects: watch it with --webm, or take a c.shot() just before the check.'
          : 'Fix the script at the place in the message.',
      });
    } finally {
      clearTimeout(timer);
    }
    if (recorder.active) await recorder.stop();
    await context.close();
    if (webm !== undefined) {
      await page.video()?.saveAs(resolve(webm));
      files.push(resolve(webm));
    }
    return reportOk(
      io,
      json,
      { files, url: target, pageErrors: errors },
      `Captured ${files.length} file${files.length === 1 ? '' : 's'}:\n${files.map((f) => `  ${f}`).join('\n')}${errors.length > 0 ? `\nPage errors:\n${errors.join('\n')}` : ''}`,
    );
  } finally {
    for (const bot of bots) bot.close();
    await browser.close();
    await close?.();
    if (videoDir !== undefined) rmSync(videoDir, { recursive: true, force: true });
  }
}
