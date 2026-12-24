/**
 * What a NEW R2 object key may not hold, asked by the Worker where a write
 * introduces a key and by the dashboard before it cleans a typed or picked
 * name. Apart from `r2-key.ts`, whose rules every key must pass, stored ones
 * included: those refuse U+0000 to U+001F altogether. An object already under a
 * key with one of the other characters stays readable, replaceable, deletable
 * and renamable; a move to another bucket needs a new name for it.
 */

import { hasBidiControl } from './text-scan.js';

/** The refusal of a new key that {@link hasHiddenKeyCharacter} finds. */
export const HIDDEN_KEY_CHARACTER_MESSAGE =
  'A new R2 key must not contain control or text-direction characters';

/**
 * Whether `key` holds a character that hides or reorders text: a control
 * character (C0, DEL, C1), or a text-direction (bidi) control, which shows as
 * nothing and can show the end of a name somewhere else.
 */
export const hasHiddenKeyCharacter = (key: string): boolean =>
  /\p{Cc}/u.test(key) || hasBidiControl(key);
