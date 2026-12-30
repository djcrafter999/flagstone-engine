import { defineConfig } from 'vitest/config';

/** `pnpm test:load`: the load scenarios, apart from `pnpm check` because they take minutes. */
export default defineConfig({
  test: {
    include: ['tools/load/scenarios/**/*.load.ts'],
    environment: 'node',
    // One file at a time: they measure tick times, and on a 2-core runner the others raised those of the
    // WebSocket scenario's first minutes.
    fileParallelism: false,
    testTimeout: 15 * 60_000,
    hookTimeout: 5 * 60_000,
  },
});
