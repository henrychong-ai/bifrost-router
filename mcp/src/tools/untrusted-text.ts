/**
 * Stored values printed into a tool's text answer (v1.50.0, `list_audit_logs`).
 *
 * A stored value (a path, an actor's name or login) is untrusted data headed
 * into an AI client's context. A tool that prints one row per line, with `|`
 * between fields, must not let a value end its line, end its field, hide
 * text or reorder what the reader sees, or a stored value could forge a row
 * the client then reads as real.
 *
 * Invariant: a printed field holds no line break, no field separator or
 * character that normalises to one (under NFKC or NFKD), and no control, format or
 * default-ignorable character, and does not start with a combining mark. Nor does it
 * hold a mark of `storedText`, which would tell the client to read another value there.
 *
 * Accepted limits: a glyph that merely resembles a bar or a bracket without
 * normalising to one (box drawing U+2502, the single guillemets U+2039 and
 * U+203A) is printed as it is; so are wide and non-breaking spaces, which
 * hide nothing; and right-to-left letters still reorder the text around them
 * visually, as they do anywhere.
 */

import { MARK_STARTS } from './stored-text.js';

/** What a replaced character is printed as: visible, so tampering shows. */
export const REPLACEMENT_CHARACTER = '�';

/** What ends a value cut at its cap. */
const ELLIPSIS = '…';

/**
 * One character that is never printed, by Unicode property: general
 * category C (`Cc` controls, newlines included; `Cf` format
 * characters such as the bidi overrides and isolates, zero-width characters,
 * the soft hyphen and the tag characters; `Co` private use; `Cn` unassigned;
 * `Cs` lone surrogates, which a `u` expression reads as one code point each),
 * `Zl` and `Zp` (U+2028, U+2029), every Default_Ignorable_Code_Point (the
 * variation selectors, U+034F, the Hangul fillers, the Mongolian free
 * variation selectors, U+17B4 and U+17B5, which are not all in category C),
 * and the field separator `|`; the Braille blank U+2800 is tested beside it
 * ({@link BRAILLE_BLANK}).
 */
const NEVER_PRINTED = /^[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}|]$/u;

/** The Braille blank, tested by code point so no invisible character sits in this file. */
const BRAILLE_BLANK = 0x2800;

/**
 * A combining mark: one that starts a field would attach to
 * the tool's own delimiter before it (a login starting U+0338 after `<`
 * renders as `≮`), so a leading one is printed as U+FFFD.
 */
const COMBINING_MARK = /^\p{M}$/u;

/**
 * Whether `character` (one code point) normalises, under NFKC or NFKD, to text
 * holding any of `targets`. Both forms are checked: a precomposed character
 * such as U+226E (`≮`) stays whole under NFKC but decomposes under NFKD to `<`
 * and a combining mark.
 */
function normalisesToAny(character: string, targets: readonly string[]): boolean {
  // Only a code point above U+007F can normalise to something else
  if ((character.codePointAt(0) ?? 0) <= 0x7f) return false;
  const composed = character.normalize('NFKC');
  const decomposed = character.normalize('NFKD');
  return targets.some(target => composed.includes(target) || decomposed.includes(target));
}

const FIELD_SEPARATORS = ['|'] as const;
const ACTOR_SEPARATORS = ['|', '<', '>'] as const;

/** Whether one character of a field is printed as U+FFFD (a leading combining mark aside). Decided per character; the value itself is never normalised. */
function replaced(character: string, angleBrackets: boolean): boolean {
  if (NEVER_PRINTED.test(character) || character.codePointAt(0) === BRAILLE_BLANK) return true;
  if (angleBrackets && (character === '<' || character === '>')) return true;
  return normalisesToAny(character, angleBrackets ? ACTOR_SEPARATORS : FIELD_SEPARATORS);
}

/**
 * `value` as one field of a printed row: each character {@link replaced}
 * decides (with `angleBrackets`, for the actor's name and login, `<`, `>`
 * and whatever normalises to them too) printed as U+FFFD, then capped at
 * `max` characters (code points, so a surrogate pair is never split), the
 * last one an ellipsis when it was cut. A combining mark that starts the
 * value is replaced too; the same mark after a base character is kept. Each
 * replacement is one code point for one (of a mark of `storedText`, its bracket), and the printed value is otherwise
 * exactly the stored one: it is never normalised, so ordinary compatibility
 * distinctions are kept, though replacement and truncation can make two
 * different stored values print alike. Linear.
 */
export function printableField(
  value: string,
  max: number,
  options: { angleBrackets?: boolean } = {},
): string {
  const angleBrackets = options.angleBrackets === true;
  const characters: string[] = [];
  const unmarked = MARK_STARTS.reduce(
    (text, mark) => text.replaceAll(mark, `${REPLACEMENT_CHARACTER}${mark.slice(1)}`),
    value,
  );
  for (const character of unmarked) {
    const leadingMark = characters.length === 0 && COMBINING_MARK.test(character);
    characters.push(
      leadingMark || replaced(character, angleBrackets) ? REPLACEMENT_CHARACTER : character,
    );
  }
  if (characters.length <= max) return characters.join('');
  return `${characters.slice(0, Math.max(0, max - 1)).join('')}${ELLIPSIS}`;
}
