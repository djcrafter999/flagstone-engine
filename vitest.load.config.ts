import { defineConfig } from 'vitest/config';

/** `pnpm test:load`: the load scenarios, apart from `pnpm check` because they take minutes (M4 choice C). */
export default defineConfig({
  test: {
    include: ['tools/load/scenarios/**/*.load.ts'],
    environment: 'node',
    testTimeout: 15 * 60_000,
    hookTimeout: 5 * 60_000,
  },
});
