/* oxlint-disable import/default -- Vite ?raw imports return source text */
/**
 * The hour backup health expects, and the environments it expects a backup in,
 * follow wrangler.toml's crons: a cron that `scheduled()` does not know runs
 * nothing and still ends as a success.
 */
import { describe, expect, it } from 'vitest';
import { BACKUP_CRON, isDailyBackupScheduled } from '../../src/backup/constants';
import wranglerToml from '../../wrangler.toml?raw';

const section = (from: RegExp): string => {
  const start = wranglerToml.search(from);
  expect(start).toBeGreaterThan(-1);
  const rest = wranglerToml.slice(start + 1);
  const end = rest.search(/^\[/m);
  return end === -1 ? rest : rest.slice(0, end);
};
const crons = (table: string): string[] => {
  const list = /^crons\s*=\s*\[(.*)\]/m.exec(table)?.[1] ?? '';
  return [...list.matchAll(/"([^"]+)"/g)].map(match => match[1] ?? '');
};
const environment = (table: string) => /^ENVIRONMENT = "(.*)"/m.exec(table)?.[1];

describe('the daily backup cron', () => {
  it.each([
    ['production', /^\[triggers\]/m, /^\[vars\]/m, true],
    ['development', /^\[env\.dev\.triggers\]/m, /^\[env\.dev\.vars\]/m, false],
  ])('%s: health expects a backup only where the cron is set', (name, triggers, vars, due) => {
    expect(environment(section(vars))).toBe(name);
    expect(crons(section(triggers)).includes(BACKUP_CRON)).toBe(due);
    expect(isDailyBackupScheduled(name)).toBe(due);
  });

  it('an unknown environment counts as scheduled', () => {
    expect(isDailyBackupScheduled(undefined)).toBe(true);
  });
});
