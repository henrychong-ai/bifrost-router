import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // No test may reach a non-local host
    setupFiles: ['../test-support/network/node-setup.ts'],
    include: ['src/**/*.test.ts'],
    // The root suite's limits (vitest.config.ts): every suite runs beside other work
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts'],
      thresholds: { statements: 68, branches: 57, functions: 85, lines: 68 },
    },
  },
});
