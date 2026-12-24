import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // No test may reach a non-local host
    setupFiles: ['../test-support/network/node-setup.ts'],
    // test/qr-scan/: decoder tests, left out of the coverage run (scripts/run-qr-scan.mjs)
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // The root suite's limits (vitest.config.ts): every suite runs beside other work
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/*.test-support.ts'],
      thresholds: { statements: 83, branches: 76, functions: 67, lines: 82 },
    },
  },
});
