/**
 * The title an automatic link-preview card reads from a link's address: in
 * words, common short forms as they are written, a language and a date set
 * apart. Where the address says nothing sure the title is neutral: "Document"
 * is better on a card than a wrong guess.
 *
 * OPERATOR CONFIGURATION: {@link KNOWN_WORDS} (add how your own names are
 * written), {@link LANGUAGES} and {@link LANGUAGE_SUFFIXES}.
 */

import {
  PREVIEW_SITE_NAMES,
  PREVIEW_TITLE_MAX_LENGTH,
  sanitizePreviewTitle,
} from './link-preview.js';
import { replaceLoneSurrogates } from './text-scan.js';
import { ownEntry } from './types.js';

/**
 * Words whose right form an address cannot carry, by their form there in lower
 * case. Two words are written with a space.
 */
export const KNOWN_WORDS: Readonly<Record<string, string>> = {
  ai: 'AI',
  api: 'API',
  ceo: 'CEO',
  cfo: 'CFO',
  eu: 'EU',
  faq: 'FAQ',
  faqs: 'FAQs',
  hr: 'HR',
  nda: 'NDA',
  'new york': 'New York',
  'new zealand': 'New Zealand',
  pdf: 'PDF',
  pr: 'PR',
  uk: 'UK',
  usa: 'USA',
  vat: 'VAT',
};

/**
 * The languages a title can name, by their code. A code counts where it is the
 * whole last part of an address (`/brochure/de`).
 */
export const LANGUAGES: Readonly<Record<string, string>> = {
  de: 'Deutsch',
  en: 'English',
  es: 'Español',
  fr: 'Français',
  it: 'Italiano',
  nl: 'Nederlands',
  pt: 'Português',
};

/**
 * The codes that count at the end of other words too (`/brochure-en`). Add only
 * one that ends no name in your addresses: `/make-it` is not Italian, and
 * `/salon-de` is not German.
 */
export const LANGUAGE_SUFFIXES: readonly string[] = ['en'];

/** Words that say nothing about a file without the folder they are in. */
const NEEDS_ITS_FOLDER = new Set(['guidance', 'intro', 'introduction', 'overview', 'summary']);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** `jan` as "Jan", or null for no month. */
const monthName = (word: string): string | null =>
  MONTHS.includes(word) ? word.charAt(0).toUpperCase() + word.slice(1) : null;

/** An ending found in an address: what the title says, and how many words it took. */
interface Ending {
  text: string;
  length: number;
}

/**
 * A date at the end of `words`: `20260727`, `jul2026`, `jul 2026`. In `apr 16`
 * the number may be a day or a year, so it is kept as it stands, and `mar10`
 * may be a name: joined, only a year of four digits makes a date.
 */
function dateEnding(words: readonly string[]): Ending | null {
  const last = (words.at(-1) ?? '').toLowerCase();
  const [, year = '', month = '', day = ''] = /^(20\d\d)(\d\d)(\d\d)$/.exec(last) ?? [];
  if (year) {
    const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
    // 20260231 is no day: the date would come back as another one
    const real = date.toISOString().startsWith(`${year}-${month}-${day}`);
    const name = monthName(MONTHS[Number(month) - 1] ?? '');
    return real && name ? { text: `${Number(day)} ${name} ${year}`, length: 1 } : null;
  }
  const [, joined = '', joinedYear = ''] = /^([a-z]{3})(20\d\d)$/.exec(last) ?? [];
  const joinedName = monthName(joined);
  if (joinedName) return { text: `${joinedName} ${joinedYear}`, length: 1 };
  const before = monthName((words.at(-2) ?? '').toLowerCase());
  return before && /^(?:20)?\d\d$/.test(last) ? { text: `${before} ${last}`, length: 2 } : null;
}

/** A language at the end of `words`; `whole`: they are all there is in the part. */
function languageEnding(words: readonly string[], whole: boolean): Ending | null {
  const code = (words.at(-1) ?? '').toLowerCase();
  if (!(whole && words.length === 1) && !LANGUAGE_SUFFIXES.includes(code)) return null;
  const text = ownEntry(LANGUAGES, code);
  return text ? { text, length: 1 } : null;
}

/**
 * `text` without the characters that show nothing and mean nothing: controls,
 * those that turn the direction of text, and fillers that count as letters
 * (`\u3164`) and would give an empty-looking title. The two joiners stay between
 * letters or emoji, where they decide how those are drawn, and so does a
 * variation selector after a character it can change.
 */
function withoutHiddenCharacters(text: string): string {
  return text
    .replace(/[\p{Cc}\ufff9-\ufffb]|(?![\u200c\u200d\p{Variation_Selector}])\p{DI}/gu, '')
    .replace(/(?<![\p{L}\p{M}\p{N}\p{P}\p{S}])\p{Variation_Selector}+/gu, '')
    .replace(
      /(?<![\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d]+|[\u200c\u200d]+(?![\u200c\u200d\p{L}\p{M}\p{Extended_Pictographic}])/gu,
      '',
    );
}

/** One part of an address in words, with its language and date set apart. */
interface AddressPart {
  words: string[];
  language?: string;
  date?: string;
}

function readPart(part: string): AddressPart {
  let decoded = part;
  try {
    decoded = decodeURIComponent(part);
  } catch {
    // Not an encoded address: taken as it is
  }
  const text = sanitizePreviewTitle(
    withoutHiddenCharacters(replaceLoneSurrogates(decoded))
      .replace(/\.[a-z][a-z0-9]{1,4}$/i, '')
      .replace(/[-_\s]+/gu, ' ')
      .replace(/[\s.]+$/u, ''),
  );
  const found: AddressPart = { words: text === null ? [] : text.split(' ') };
  const whole = found.words.length === 1;
  // In either order: `aug-2026-en`, `en-aug-2026`
  for (let turn = 0; turn < 2; turn += 1) {
    const language = found.language ? null : languageEnding(found.words, whole);
    if (language) {
      found.language = language.text;
      found.words = found.words.slice(0, -language.length);
    }
    const date = found.date ? null : dateEnding(found.words);
    if (date) {
      found.date = date.text;
      found.words = found.words.slice(0, -date.length);
    }
  }
  return found;
}

const isLetter = (character: string) => /\p{L}/u.test(character);
const isDigit = (character: string) => /\p{N}/u.test(character);

/**
 * Whether a word looks like a code: five characters or more that change between
 * letters and digits at least twice (`a7f3k9`). One change is a name with a
 * number (`fy2027`, `iso27001`).
 */
function looksLikeCode(word: string): boolean {
  const characters = Array.from(word);
  if (characters.length < 5) return false;
  let changes = 0;
  for (let i = 1; i < characters.length; i += 1) {
    const [before = '', here = ''] = [characters[i - 1], characters[i]];
    if ((isLetter(before) && isDigit(here)) || (isDigit(before) && isLetter(here))) changes += 1;
  }
  return changes >= 2;
}

/** The words with the known ones in their right form, and whether that is one known name. */
function rightForm(words: readonly string[]): { text: string; oneName: boolean } {
  const written: string[] = [];
  let unknown = 0;
  for (let i = 0; i < words.length; i += 1) {
    const single = words[i] ?? '';
    const pair = ownEntry(KNOWN_WORDS, `${single} ${words[i + 1] ?? ''}`.toLowerCase());
    const known = ownEntry(KNOWN_WORDS, single.toLowerCase());
    if (pair) i += 1;
    if (!pair && !known) unknown += 1;
    written.push(pair ?? known ?? single);
  }
  return { text: written.join(' '), oneName: written.length === 1 && unknown === 0 };
}

/** Whether words can stand in a title: three letters, no code, no lone short word nobody knows. */
function isSure(words: readonly string[]): boolean {
  const letters = Array.from(words.join('')).filter(isLetter).length;
  if (letters < 3 || words.some(looksLikeCode)) return false;
  return !/^[a-z]{3}$/i.test(words.join(' ')) || rightForm(words).oneName;
}

/** `text` cut at a word to `longest`, with an ellipsis. */
function cutTitle(text: string, longest: number): string {
  if (text.length <= longest) return text;
  const kept = text.slice(0, longest - 1);
  const words = kept.slice(0, Math.max(kept.lastIndexOf(' '), 0));
  // One endless word: cut inside it, never inside a character of two units
  const cut = words || kept.replace(/[\ud800-\udbff]$/, '');
  return `${cut.trimEnd()}…`;
}

/** The words a title starts with, or null: the address says nothing sure. */
function subjectOf(last: AddressPart, folder: AddressPart): string | null {
  const { text, oneName } = rightForm(last.words);
  const onlyNumbers = last.words.every(word => /^\p{N}+$/u.test(word));
  const alone = last.words.length === 1 ? (last.words[0] ?? '').toLowerCase() : '';
  const needsFolder = onlyNumbers || NEEDS_ITS_FOLDER.has(alone);
  if ((needsFolder || oneName) && isSure(folder.words)) {
    const before = rightForm(folder.words).text;
    return text === '' ? before : `${before}, ${text}`;
  }
  return !needsFolder && isSure(last.words) ? text : null;
}

/**
 * The title for a link's stored `path` on `host`: its last part, and the folder
 * before it where that says nothing alone.
 *
 * Give it the path of the LINK, never of the request, which a visitor writes.
 */
export function automaticTitle(path: string, host: string, kind: 'document' | 'film'): string {
  const parts = path.split('/').filter(part => part !== '');
  const last = readPart(parts.at(-1) ?? '');
  const subject = subjectOf(last, readPart(parts.at(-2) ?? ''));
  if (subject === null) {
    const site = ownEntry(PREVIEW_SITE_NAMES, host);
    const what = kind === 'film' ? 'Film' : 'Document';
    return cutTitle(site ? `${what} from ${site}` : what, PREVIEW_TITLE_MAX_LENGTH);
  }
  const [first = '', ...rest] = Array.from(subject);
  const ending = `${last.date ? `, ${last.date}` : ''}${last.language ? ` (${last.language})` : ''}`;
  const start = cutTitle(
    first.toUpperCase() + rest.join(''),
    PREVIEW_TITLE_MAX_LENGTH - ending.length,
  );
  return start + ending;
}
