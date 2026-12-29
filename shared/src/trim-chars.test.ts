import { describe, expect, it } from 'vitest';
import { allStrings, growth, LINEAR_LIMIT } from './linear.test-support.js';
import { trimEndChars, trimStartChars } from './trim-chars.js';

// v1.39.0: linear replacements for the trailing-run regexes code scanning
// flags as polynomial
describe('trimEndChars and trimStartChars', () => {
  it('equal the regexes they replace on every short string', () => {
    for (const value of allStrings(['-', '.', 'a', '/', '\n'], 6)) {
      expect(trimEndChars(value, '-.')).toBe(value.replace(/[-.]+$/, ''));
      expect(trimEndChars(value, '-')).toBe(value.replace(/-+$/, ''));
      expect(trimEndChars(value, '/')).toBe(value.replace(/\/+$/, ''));
      expect(trimStartChars(value, '-.')).toBe(value.replace(/^[-.]+/, ''));
    }
  });

  it('are linear on a long run that does not end (or start) the string', async () => {
    for (const [fn, input] of [
      [(value: string) => trimEndChars(value, '-.'), (n: number) => `${'-.'.repeat(n / 2)}a`],
      [(value: string) => trimEndChars(value, '-'), (n: number) => `a${'-'.repeat(n)}`],
      [(value: string) => trimStartChars(value, '-.'), (n: number) => `a${'.-'.repeat(n / 2)}`],
    ] as const) {
      expect(await growth(200_000, input, fn)).toBeLessThan(LINEAR_LIMIT);
    }
  });
});
