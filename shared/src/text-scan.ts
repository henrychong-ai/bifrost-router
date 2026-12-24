/**
 * Linear scans for unpaired UTF-16 surrogates (v1.42.1), shared by the QR
 * payload write rule (`qr.ts`) and the dashboard's QR edit form. Neither uses
 * `String.prototype.isWellFormed` or `toWellFormed`: the dashboard's build
 * target lacks them.
 */

/**
 * Whether `value` holds an unpaired surrogate: a high surrogate not followed
 * by a low one, or a low surrogate not preceded by a high one. Such a string
 * is not well-formed UTF-16 and has no UTF-8 form; `TextEncoder` writes
 * U+FFFD for each one. The negation of `String.prototype.isWellFormed`.
 */
export function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xdc00 && unit <= 0xdfff) return true;
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    }
  }
  return false;
}

/**
 * `value` with each unpaired surrogate replaced by U+FFFD, exactly what
 * `TextEncoder` encodes for it: the dashboard opens a stored QR payload this
 * way, so the form shows what the code encodes and an edit passes the write
 * rule. Linear.
 */
export function replaceLoneSurrogates(value: string): string {
  if (!hasLoneSurrogate(value)) return value;
  let out = '';
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += value.slice(index, index + 2);
        index += 1;
        continue;
      }
      out += '�';
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      out += '�';
    } else {
      out += value.charAt(index);
    }
  }
  return out;
}

/**
 * Whether `value` holds a hidden text-direction (bidi) control: every character
 * of Unicode's `Bidi_Control` property (U+061C, U+200E, U+200F, U+202A to
 * U+202E, U+2066 to U+2069). They show as nothing and can show the text around
 * them in another order.
 */
export const hasBidiControl = (value: string): boolean => /\p{Bidi_Control}/u.test(value);

/**
 * Characters that show as nothing or as blank space, besides the
 * joiners: C1 controls, soft hyphen, combining grapheme joiner, Hangul and
 * Braille fillers, Mongolian vowel separator, zero-width space, word joiner,
 * the invisible operators, the deprecated format characters and the byte-order
 * mark. Alternatives, not one class: some of them are combining characters.
 */
const HIDDEN =
  /[\u0080-\u009f\u00ad\u115f\u1160\u180e\u200b\u2060-\u2064\u206a-\u206f\u2800\u3164\ufeff\uffa0]|\u034f|\p{Bidi_Control}/gu;

/** A flag of a region (black flag, three to six tags, end tag), or a tag character outside one. */
const TAGS =
  /(\u{1f3f4}[\u{e0030}-\u{e0039}\u{e0061}-\u{e007a}]{3,6}\u{e007f})|[\u{e0000}-\u{e007f}]/gu;

/**
 * `value` without the characters that hide or reorder text: those
 * above, every bidi control, and tag characters outside a flag. The two
 * joiners (U+200C, U+200D) stay between two visible characters, where emoji
 * and scripts such as Persian and Hindi need them, and go anywhere else.
 */
export function stripHiddenCharacters(value: string): string {
  return value
    .replace(HIDDEN, '')
    .replace(TAGS, '$1')
    .replace(/(?<![^\s\u200c\u200d])[\u200c\u200d]+|[\u200c\u200d]+(?![^\s\u200c\u200d])/gu, '');
}
