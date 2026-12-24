/* oxlint-disable import/default -- Vite ?raw imports return source text */
/**
 * Every suite's time limits are 15 s per test and 30 s per hook.
 *
 * Under Vitest's defaults (5 s per test, 10 s per hook) bulk-KV hooks and
 * Worker cold starts ran close to the limit and timed out now and then when
 * the machine was busy, failing full gates on time rather than on behaviour.
 * Each vitest.config.ts raises both limits for every run, with no retries; this
 * test fails if either limit changes or a `retry` setting is added to one. It reads the file as text, one setting per line: a command-line flag
 * or a per-test option is outside what it sees.
 */
import { describe, expect, it } from 'vitest';
import adminConfig from '../admin/vitest.config.ts?raw';
import mcpConfig from '../mcp/vitest.config.ts?raw';
import sharedConfig from '../shared/vitest.config.ts?raw';
import rootConfig from '../vitest.config.ts?raw';

const TEST_TIMEOUT_MS = 15_000;
const HOOK_TIMEOUT_MS = 30_000;

/** The source text of every `<key>: …` setting in a configuration, up to its comma or line end. */
function settingValues(config: string, key: string): string[] {
  const pattern = new RegExp(`^\\s*['"]?${key}['"]?\\s*:\\s*([^,\\n]*)`, 'gm');
  return [...config.matchAll(pattern)].map(match => (match[1] ?? '').trim());
}

/** A plain integer literal, `_` separators allowed; anything else (an expression, a variable) is `NaN`. */
function integerLiteral(text: string | undefined): number {
  return text !== undefined && /^\d+(?:_\d+)*$/.test(text)
    ? Number(text.replaceAll('_', ''))
    : Number.NaN;
}

describe.each([
  ['root', rootConfig],
  ['shared', sharedConfig],
  ['mcp', mcpConfig],
  ['admin', adminConfig],
])('%s test time limits', (_suite, config) => {
  it('sets one per-test limit of 15 s', () => {
    const values = settingValues(config, 'testTimeout');
    expect(values).toHaveLength(1);
    expect(integerLiteral(values[0])).toBe(TEST_TIMEOUT_MS);
  });

  it('sets one per-hook limit of 30 s', () => {
    const values = settingValues(config, 'hookTimeout');
    expect(values).toHaveLength(1);
    expect(integerLiteral(values[0])).toBe(HOOK_TIMEOUT_MS);
  });

  it('adds no retries', () => {
    // A retry would turn a real failure into a pass; a slow test gets a
    // longer limit of its own instead.
    expect(config).not.toMatch(/\bretry\b['"]?\s*:/);
  });
});

it('gives a test without its own limit the 15 s default', ({ task }) => {
  // The limit Vitest actually applied to this test, read from the running
  // task rather than the config text.
  expect(task.timeout).toBe(TEST_TIMEOUT_MS);
});
