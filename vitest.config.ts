import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'modules/*/test/**/*.test.ts',
      'tools/*/test/**/*.test.ts',
      'examples/*/tests/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**', '**/fixtures/**'],
    environment: 'node',
    // Many tests copy folders or start processes. On CI a stalled disk has made ones that take half a
    // second need nine, so the limit is for tests that hang, not for slow ones (default: 5 s).
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
