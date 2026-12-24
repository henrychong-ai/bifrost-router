import { resolve } from 'node:path';
import { defineConfig, type ViteUserConfig } from 'vitest/config';

// A suite's own Vitest settings, but for the one fixture it runs: so what
// scripts/network-guards.test.mjs sees is what a test of that suite would meet. The
// fixtures' names keep them out of every suite.
const { NETWORK_GUARD_SUITE: suite = '', NETWORK_GUARD_FIXTURE: fixture = '' } = process.env;
const root = resolve(import.meta.dirname, '../../..', suite);
const { default: settings } = (await import(resolve(root, 'vitest.config.ts'))) as {
  default: ViteUserConfig;
};

export default defineConfig({
  ...settings,
  root,
  test: {
    ...settings.test,
    include: [resolve(import.meta.dirname, fixture)],
    // It may run beside the suite itself, whose files these are
    cache: false,
    fsModuleCache: false,
  },
});
