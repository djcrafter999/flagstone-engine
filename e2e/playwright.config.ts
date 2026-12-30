import { defineConfig, devices } from '@playwright/test';

const port = 5199;
/** The editor tests' dev server (e2e/scripts/editor-game.ts). */
export const EDITOR_PORT = 5198;
// Set PLAYWRIGHT_CHANNEL=chrome to use an installed Chrome instead of Playwright's own Chromium,
// or PLAYWRIGHT_EXECUTABLE_PATH to point at a specific Chromium binary.
const channel = process.env.PLAYWRIGHT_CHANNEL;
const executablePath = process.env.PLAYWRIGHT_EXECUTABLE_PATH;

export default defineConfig({
  testDir: './tests',
  forbidOnly: process.env.CI !== undefined,
  // One retry on CI: a test that passes only on its retry is reported as flaky in the
  // list output ("1 flaky") and in the HTML report, and gets a flaky-test issue. Never more than one.
  retries: process.env.CI !== undefined ? 1 : 0,
  // Several tests drive a page for 20-30 s on a busy 2-core CI runner (about 3x slower than a
  // workstation); 30 s left no room, on main as well.
  timeout: process.env.CI !== undefined ? 60_000 : 30_000,
  // The waits inside a test get the same slack: at 5 s, a wait that takes screenshots of a page
  // gets only a few tries on such a runner.
  expect: { timeout: process.env.CI !== undefined ? 15_000 : 5_000 },
  reporter: process.env.CI !== undefined ? [['list'], ['html', { open: 'never' }]] : 'list',
  // A failed test's report carries a screenshot of the page (the HTML report is a CI artifact).
  use: { baseURL: `http://127.0.0.1:${port}`, screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(channel === undefined ? {} : { channel }),
        ...(executablePath === undefined ? {} : { launchOptions: { executablePath } }),
      },
    },
  ],
  // Serves examples/starter with the built client. Run `pnpm build` first.
  webServer: [
    {
      command: `node packages/cli/dist/bin.js dev examples/starter --port ${port} --db :memory: --linger-ms 5000`,
      cwd: '..',
      url: `http://127.0.0.1:${port}/health`,
      reuseExistingServer: process.env.CI === undefined,
      timeout: 60_000,
    },
    // The editor writes files, so its tests run on a copy of the starter (e2e/.tmp/editor-game).
    {
      command: `node e2e/scripts/editor-game.ts ${EDITOR_PORT}`,
      cwd: '..',
      url: `http://127.0.0.1:${EDITOR_PORT}/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
