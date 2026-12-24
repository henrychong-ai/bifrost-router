import { describe, expect, it } from 'vitest';
import { hasHiddenKeyCharacter } from './new-r2-key.js';

describe('a new R2 key', () => {
  it.each(['café.pdf', 'docs/年報 2026.pdf', '👩\u200d💻.png', 'שלום مرحبا.txt'])(
    'takes accents, emoji, spaces and right-to-left text: %s',
    key => {
      expect(hasHiddenKeyCharacter(key)).toBe(false);
    },
  );

  it.each([
    0x09, 0x0a, 0x7f, 0x80, 0x9f, 0x61c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
    0x2066, 0x2067, 0x2068, 0x2069,
  ])('takes no U+%s', code => {
    expect(hasHiddenKeyCharacter(`a${String.fromCodePoint(code)}b`)).toBe(true);
  });
});
