import { defineConfig } from 'vitest/config';

const live = process.env.NIH_LIVE === '1';

export default defineConfig({
  test: {
    environment: 'node',
    include: live ? ['tests/live/**/*.test.js'] : ['tests/unit/**/*.test.js', 'tests/protocol/**/*.test.js', 'tests/e2e/**/*.test.js'],
    // Live tests share NIH's 1 request/second budget: run them serially.
    fileParallelism: !live,
    testTimeout: live ? 180_000 : 15_000,
    hookTimeout: live ? 180_000 : 15_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      exclude: ['src/index.js'],
      thresholds: { lines: 85, functions: 85, branches: 75, statements: 85 },
    },
  },
});
