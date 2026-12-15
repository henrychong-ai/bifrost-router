import { describe, expect, it } from 'vitest';
import { printableField, REPLACEMENT_CHARACTER } from './untrusted-text.js';

/** One code point (or a lone surrogate unit) by number, so no invisible character sits in this file. */
const cp = (code: number): string => String.fromCodePoint(code);
const R = REPLACEMENT_CHARACTER;

/**
 * printableField (v1.50.0; by Unicode category): a
 * stored value as one field of a printed row. A printed field holds no line
 * break, no field separator and no invisible or reordering character.
 */
describe('printableField', () => {
  it('leaves ordinary text as it is', () => {
    expect(printableField('/promo-2026 Ada Example ada@example.com', 100)).toBe(
      '/promo-2026 Ada Example ada@example.com',
    );
    expect(printableField('', 10)).toBe('');
  });

  it.each([
    ['NUL (Cc)', 0x0000],
    ['tab (Cc)', 0x0009],
    ['LF (Cc)', 0x000a],
    ['CR (Cc)', 0x000d],
    ['unit separator (Cc)', 0x001f],
    ['DEL (Cc)', 0x007f],
    ['first C1 (Cc)', 0x0080],
    ['NEL (Cc)', 0x0085],
    ['last C1 (Cc)', 0x009f],
    ['line separator (Zl)', 0x2028],
    ['paragraph separator (Zp)', 0x2029],
    ['field separator', 0x007c],
    ['bidi override U+202E (Cf)', 0x202e],
    ['bidi embedding U+202A (Cf)', 0x202a],
    ['bidi isolate U+2066 (Cf)', 0x2066],
    ['zero-width space U+200B (Cf)', 0x200b],
    ['zero-width joiner U+200D (Cf)', 0x200d],
    ['byte-order mark U+FEFF (Cf)', 0xfeff],
    ['soft hyphen U+00AD (Cf)', 0x00ad],
    ['tag character U+E0041 (Cf)', 0xe0041],
    ['private-use U+E000 (Co)', 0xe000],
    ['unassigned U+0378 (Cn)', 0x0378],
    ['lone high surrogate (Cs)', 0xd800],
    ['lone low surrogate (Cs)', 0xdc00],
    // Default-ignorable code points outside category C, and the Braille blank
    ['variation selector U+FE00', 0xfe00],
    ['variation selector U+FE0F', 0xfe0f],
    ['variation selector U+E0100', 0xe0100],
    ['variation selector U+E01EF', 0xe01ef],
    ['combining grapheme joiner U+034F', 0x034f],
    ['Hangul choseong filler U+115F', 0x115f],
    ['Hangul jungseong filler U+1160', 0x1160],
    ['Hangul filler U+3164', 0x3164],
    ['halfwidth Hangul filler U+FFA0', 0xffa0],
    ['Mongolian free variation selector U+180B', 0x180b],
    ['Mongolian free variation selector U+180C', 0x180c],
    ['Mongolian free variation selector U+180D', 0x180d],
    ['Khmer inherent vowel U+17B4', 0x17b4],
    ['Khmer inherent vowel U+17B5', 0x17b5],
    ['Braille blank U+2800', 0x2800],
    ['fullwidth vertical line U+FF5C (NFKC |)', 0xff5c],
  ])('replaces a %s', (_label, code) => {
    expect(printableField(`a${cp(code)}b`, 10)).toBe(`a${R}b`);
  });

  it('keeps visible text: spaces, punctuation, accents, CJK, an emoji pair and angle brackets', () => {
    const visible = ` ~${cp(0x00a0)}${cp(0x2027)}é中😀<>`;
    expect(printableField(visible, 20)).toBe(visible);
  });

  it('a field holds no line break, no separator and no invisible or reordering character', () => {
    const hostile = `a\r\n|${cp(0x202e)}${cp(0x2066)}${cp(0x200b)}${cp(0xe0041)}${cp(0xd800)}${cp(0x2028)}b`;
    const printed = printableField(hostile, 100);
    expect(printed).toBe(`a${R.repeat(9)}b`);
    expect(/[\p{C}\p{Zl}\p{Zp}|]/u.test(printed)).toBe(false);
  });

  it('replaces < and > only when asked (the actor name and login)', () => {
    expect(printableField('Eve <x@example.com>', 20)).toBe('Eve <x@example.com>');
    expect(printableField('Eve <x@example.com>', 20, { angleBrackets: true })).toBe(
      `Eve ${R}x@example.com${R}`,
    );
  });

  it('a fullwidth bar in a path normalises to the separator, so it is replaced', () => {
    expect(printableField(`/a${cp(0xff5c)}b`, 20)).toBe(`/a${R}b`);
  });

  it.each([
    ['fullwidth less-than U+FF1C', 0xff1c],
    ['fullwidth greater-than U+FF1E', 0xff1e],
    ['small less-than U+FE64', 0xfe64],
    ['small greater-than U+FE65', 0xfe65],
    // Precomposed: whole under NFKC, `<` or `>` plus U+0338 under NFKD
    ['not-less-than U+226E (NFKD < and U+0338)', 0x226e],
    ['not-greater-than U+226F (NFKD > and U+0338)', 0x226f],
  ])(
    'in the actor, a %s (NFKC or NFKD < or >) is replaced; elsewhere it is printed',
    (_label, code) => {
      const name = `Ada ${cp(code)}x${cp(code)}`;
      expect(printableField(name, 20, { angleBrackets: true })).toBe(`Ada ${R}x${R}`);
      expect(printableField(name, 20)).toBe(name);
    },
  );

  it('never normalises the printed value: compatibility forms that are not separators stay as stored', () => {
    // U+FB01 (fi ligature) and fullwidth A normalise to plain text under NFKC
    const login = `${cp(0xfb01)}${cp(0xff21)}dmin`;
    expect(printableField(login, 20, { angleBrackets: true })).toBe(login);
  });

  it('a value made only of Hangul fillers prints as U+FFFD, not as a blank', () => {
    expect(printableField(cp(0x3164).repeat(3), 20)).toBe(R.repeat(3));
  });

  it('accepted limits: look-alike bars and brackets that do not normalise to one, and wide spaces, are printed', () => {
    const lookAlikes = `${cp(0x2502)}${cp(0x2039)}${cp(0x203a)}${cp(0x3000)}${cp(0x00a0)}`;
    expect(printableField(lookAlikes, 20, { angleBrackets: true })).toBe(lookAlikes);
  });

  /**
   * The invariant, swept: for a spread of code points across every
   * plane, no printed field holds a character of the replaced classes, a `|`,
   * or (with angleBrackets) a `<` or `>`, nor one whose NFKC or NFKD form
   * holds one of them (U+226E and U+226F are among the samples).
   */
  it('sweep: no output holds a character of the replaced classes, in any plane', () => {
    const replacedClass = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800|]/u;
    const offending = (character: string, actor: boolean) => {
      if (character === REPLACEMENT_CHARACTER) return false;
      if (replacedClass.test(character)) return true;
      // Under either compatibility form, composed or decomposed
      return [character.normalize('NFKC'), character.normalize('NFKD')].some(
        form => form.includes('|') || (actor && (form.includes('<') || form.includes('>'))),
      );
    };
    const samples: string[] = [];
    for (let code = 0; code <= 0x10ffff; code += code < 0x3000 ? 1 : code < 0x30000 ? 7 : 4099) {
      samples.push(cp(code));
    }
    for (const code of [0xe0001, 0xe007f, 0xe01ef, 0xf0000, 0x10fffd, 0x10ffff, 0xfff9, 0xfffb]) {
      samples.push(cp(code));
    }
    let checked = 0;
    for (let start = 0; start < samples.length; start += 64) {
      const value = samples.slice(start, start + 64).join('');
      for (const actor of [false, true]) {
        for (const character of printableField(value, 1_000, { angleBrackets: actor })) {
          expect({
            code: character.codePointAt(0),
            actor,
            offending: offending(character, actor),
          }).toEqual({
            code: character.codePointAt(0),
            actor,
            offending: false,
          });
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(20_000);
  });

  // A leading combining mark would attach to the tool's own delimiter
  it.each([
    ['U+0338 (combining long solidus overlay)', 0x0338],
    ['U+0301 (combining acute accent)', 0x0301],
  ])('replaces a leading %s in a login, a name and a path', (_label, code) => {
    const mark = cp(code);
    expect(printableField(`${mark}eve@example.com`, 40, { angleBrackets: true })).toBe(
      `${R}eve@example.com`,
    );
    expect(printableField(`${mark}Eve`, 40, { angleBrackets: true })).toBe(`${R}Eve`);
    expect(printableField(`${mark}/promo`, 40)).toBe(`${R}/promo`);
  });

  it.each([
    ['U+0338', 0x0338],
    ['U+0301', 0x0301],
  ])('keeps %s after a base letter', (_label, code) => {
    const mark = cp(code);
    expect(printableField(`e${mark}ve@example.com`, 40, { angleBrackets: true })).toBe(
      `e${mark}ve@example.com`,
    );
    expect(printableField(`/caf${'e'}${mark}`, 40)).toBe(`/cafe${mark}`);
  });

  it('caps at max characters, the last an ellipsis, and leaves a value at the cap whole', () => {
    expect(printableField('abcdef', 6)).toBe('abcdef');
    expect(printableField('abcdefg', 6)).toBe('abcde…');
    expect(printableField('abc', 1)).toBe('…');
  });

  it('counts and cuts by code point, never splitting a surrogate pair', () => {
    expect(printableField('😀😀😀', 3)).toBe('😀😀😀');
    expect(printableField('😀😀😀😀', 3)).toBe('😀😀…');
  });

  it('caps after replacing, so a replaced value is never longer than the cap', () => {
    expect(printableField('\n'.repeat(10), 4)).toBe(`${R.repeat(3)}…`);
  });
});
