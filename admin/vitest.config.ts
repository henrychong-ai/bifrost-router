import path from 'path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The build defines it from the pdf.js data's hash (vite.config.ts); tests
  // use a fixed stand-in
  define: {
    BIFROST_PDFJS_DATA_PATH: JSON.stringify('/assets/pdfjs-6.5.438-0123456789ab/'),
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  test: {
    // dev-api-proxy.ts is the dev server's (vite.config.ts), outside src so
    // no bundle source holds its X-Admin-Key handling
    include: ['src/**/*.test.{ts,tsx}', 'test/**/*.test.ts', 'dev-api-proxy.test.ts'],
    // No test may reach a non-local host (v1.47.0): test/network-guard.ts
    setupFiles: ['./test/setup.ts'],
    // The root suite's limits (vitest.config.ts): every suite runs beside other work
    testTimeout: 15_000,
    hookTimeout: 30_000,
    // Vitest stubs CSS imports to empty strings by default. Process the
    // index.css file so `?raw` imports in tests resolve to the real source —
    // needed by `src/lib/typography.test.ts` (four-font stack regression suite).
    css: {
      include: [/index\.css/],
    },
    coverage: {
      provider: 'v8',
      // filter-types.ts is included so the value-parity suite is instrumented —
      // without it that file carries no coverage mapping at all, and the
      // changed-line gate can only emit an unactionable "zero executable
      // coverage mapping" failure on it. Scoped to that one module rather than
      // all of src/context: the providers and hooks there are exercised through
      // the pages, not directly, and pulling them in would drop the LOCKED
      // floors below their configured level.
      include: ['src/lib/**/*.ts', 'src/context/filter-types.ts', 'src/pages/dashboard.tsx'],
      exclude: ['src/**/*.test.ts', 'src/**/*.fixture.ts'],
      thresholds: { statements: 43, branches: 49, functions: 31, lines: 44 },
    },
  },
});
