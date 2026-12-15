/* oxlint-disable import/default -- Vite ?raw imports return source text */
/**
 * Query strings stay out of the Worker's invocation logs and traces
 * (v1.49.0): a signed media address
 * carries its token in `?media=`. `[observability]` is inherited by
 * `[env.dev]` (AGENTS.md -> wrangler.toml Environment Inheritance), so the
 * one top-level setting covers both environments, as long as no
 * `[env.dev.observability]` table replaces it. Wrangler's own reading of both
 * environments was checked by hand when this was added (`unstable_readConfig`
 * gives `redact_query_string: true` for production and `--env dev`).
 */
import { describe, expect, it } from 'vitest';
import wranglerToml from '../wrangler.toml?raw';

/** Where the `[env.dev]` table starts (a line of its own, not a comment mention). */
const devStart = wranglerToml.search(/^\[env\.dev\]$/m);

/** The `key = value` pairs of the table `name` in `toml`, comments stripped. */
function table(toml: string, name: string): Record<string, string> | undefined {
  let current: Record<string, string> | undefined;
  let found: Record<string, string> | undefined;
  for (const raw of toml.split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const header = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (header) {
      current = header[1] === name ? (found = {}) : undefined;
      continue;
    }
    const pair = /^([A-Za-z_]+)\s*=\s*(.+)$/.exec(line);
    if (current && pair) current[pair[1] ?? ''] = pair[2] ?? '';
  }
  return found;
}

describe('observability: no query string in invocation logs or traces (v1.49.0)', () => {
  it('redacts query strings at the top level, with logs and traces on', () => {
    expect(devStart).toBeGreaterThan(0);
    const production = wranglerToml.slice(0, devStart);
    expect(table(production, 'observability')).toEqual({
      enabled: 'true',
      redact_query_string: 'true',
    });
    expect(table(production, 'observability.logs')?.['enabled']).toBe('true');
    expect(table(production, 'observability.traces')?.['enabled']).toBe('true');
  });

  it('leaves development to inherit it: no environment table or inline key replaces it', () => {
    const development = wranglerToml.slice(devStart);
    expect(development).not.toMatch(/^\[+env\.dev\.observability/m);
    expect(development).not.toMatch(/^observability\s*=/m);
  });
});
