import { describe, expect, it } from 'vitest';
import { automaticTitle, LANGUAGE_SUFFIXES, LANGUAGES } from './automatic-title.js';
import { PREVIEW_SITE_NAMES, PREVIEW_TITLE_MAX_LENGTH, sanitizePreviewTitle } from './index.js';

const HOST = 'links.example.com';
const title = (path: string, kind: 'document' | 'film' = 'document') =>
  automaticTitle(path, HOST, kind);

describe('a title read from an address', () => {
  it.each([
    ['/annual-report', 'Annual report'],
    ['/brochures/garden_furniture', 'Garden furniture'],
    ['/guides/how-to-plant-roses.pdf', 'How to plant roses'],
    ['/faq', 'FAQ'],
    ['/new-york-office-guide', 'New York office guide'],
    ['/our-uk-prices', 'Our UK prices'],
    ['/caf%C3%A9-menu', 'Café menu'],
    ['/%E5%9C%92%E8%8A%B8%E6%89%8B%E5%86%8A', '園芸手冊'],
  ])('%s: %s', (path, expected) => {
    expect(title(path)).toBe(expected);
  });

  it.each([
    ['/price-list-20260727', 'Price list, 27 Jul 2026'],
    ['/price-list-20260231', 'Price list 20260231'],
    ['/price-list-jul2026', 'Price list, Jul 2026'],
    ['/price-list-jul-2026', 'Price list, Jul 2026'],
    // The number may be a day or a year
    ['/price-list-apr-16', 'Price list, Apr 16'],
    ['/price-list-aug-2026-en', 'Price list, Aug 2026 (English)'],
    ['/price-list-en-aug2026', 'Price list, Aug 2026 (English)'],
  ])('sets a date and a language apart: %s', (path, expected) => {
    expect(title(path)).toBe(expected);
  });

  it('joined to a month, only a year of four digits makes a date', () => {
    expect(title('/plan-mar10')).toBe('Plan mar10');
    expect(title('/plan-jul26')).toBe('Plan jul26');
    expect(title('/plan-jul2026')).toBe('Plan, Jul 2026');
    // A code of letters and digits is none
    expect(title('/plan-abc2026')).toBe('Plan abc2026');
  });

  it.each([
    ['/brochure/de', 'Brochure (Deutsch)'],
    ['/brochure/fr', 'Brochure (Français)'],
    ['/brochure/es', 'Brochure (Español)'],
    // Not shipped as a language: no guess
    ['/play/it', 'Document'],
    ['/brochure/EN', 'Brochure (English)'],
    ['/brochure-en', 'Brochure (English)'],
    // At the end of other words only English counts: these are no languages
    ['/salon-de', 'Salon de'],
    ['/make-it', 'Make it'],
    ['/brochure-de', 'Brochure de'],
    ['/brochure-eng', 'Brochure eng'],
    ['/about-us', 'About us'],
  ])('%s: %s', (path, expected) => {
    expect(title(path)).toBe(expected);
  });

  it('every suffix is a language', () => {
    for (const code of LANGUAGE_SUFFIXES) expect(LANGUAGES).toHaveProperty(code);
  });

  it.each([
    ['/garden-tools/overview', 'Garden tools, overview'],
    ['/garden-tools/2026', 'Garden tools, 2026'],
    ['/garden-tools/en', 'Garden tools (English)'],
    ['/garden-tools/faq', 'Garden tools, FAQ'],
    ['/garden-tools/20260727', 'Garden tools, 27 Jul 2026'],
    // The folder is left out where the last part speaks for itself
    ['/garden-tools/spades', 'Spades'],
  ])('takes the folder where the last part says nothing alone: %s', (path, expected) => {
    expect(title(path)).toBe(expected);
  });
});

describe('an address that says nothing sure', () => {
  it.each(['/', '/a7f3k9', '/x', '/ab', '/2026', '/xyz', '/d/8k2m9q', '/overview', '/%E0%A4%A'])(
    '%s has a neutral title',
    path => {
      expect(title(path)).toBe('Document');
      expect(title(path, 'film')).toBe('Film');
    },
  );

  it('names the site when the operator gave it a name', () => {
    const names = PREVIEW_SITE_NAMES as Record<string, string | null>;
    names[HOST] = 'Example Gardens';
    try {
      expect(title('/a7f3k9')).toBe('Document from Example Gardens');
      expect(title('/annual-report')).toBe('Annual report');
    } finally {
      names[HOST] = null;
    }
  });
});

describe('every title', () => {
  it.each([
    ['one that turns the text around', '/annual\u202egpj-report\u200b', 'Annualgpj report'],
    ['the same, encoded', '/annual%E2%80%AEgpj', 'Annualgpj'],
    ['a soft hyphen, a byte-order mark', '/an\u00adnual\ufeff-report', 'Annual report'],
    ['tag characters, which can hide text', '/annual-report\u{e0068}\u{e0069}', 'Annual report'],
    ['a joiner beside a space or an end', '/annual\u200d-\u200creport\u200d', 'Annual report'],
    ['a selector with nothing to change', '/\ufe0fannual-report', 'Annual report'],
  ])('drops what shows and means nothing: %s', (_what, path, expected) => {
    expect(title(path)).toBe(expected);
  });

  it.each(['\u3164', '\u115f', '\u1160', '\uffa0'])(
    'a filler that counts as a letter gives no empty-looking title: %j',
    filler => {
      expect(title(`/${filler.repeat(5)}`)).toBe('Document');
      expect(title(`/annual${filler}-report`)).toBe('Annual report');
    },
  );

  it.each([
    ['Persian, with its non-joiner', '/کتاب-می\u200cخواهم', 'کتاب می\u200cخواهم'],
    ['a family of joined emoji', '/our-day-👨\u200d👩\u200d👧', 'Our day 👨\u200d👩\u200d👧'],
    ['a joined emoji with a skin tone', '/our-day-👩🏽\u200d🌾', 'Our day 👩🏽\u200d🌾'],
    ['an emoji with its selector', '/our-day-❤\ufe0f', 'Our day ❤\ufe0f'],
    ['a heart on fire', '/our-day-❤\ufe0f\u200d🔥', 'Our day ❤\ufe0f\u200d🔥'],
    // Many joiners mean no more than one
    ['a run of them', '/کتاب-می\u200c\u200c\u200cخواهم', 'کتاب می\u200cخواهم'],
  ])('keeps a joiner where it means something: %s', (_what, path, expected) => {
    expect(title(path)).toBe(expected);
  });

  it.each([
    `/${'long-word-'.repeat(40)}aug-2026-en`,
    `/${'x'.repeat(400)}`,
    `/${'😀'.repeat(200)}abc`,
    '/a\ud800bcd-report',
  ])('can be served: one line, within the limit', path => {
    const made = title(path);
    expect(made.length).toBeLessThanOrEqual(PREVIEW_TITLE_MAX_LENGTH);
    expect(sanitizePreviewTitle(made)).toBe(made);
    expect(made.isWellFormed()).toBe(true);
  });

  it('keeps the date and the language of a long one', () => {
    expect(title(`/${'long-word-'.repeat(40)}aug-2026-en`)).toMatch(
      / (?:long|word)…, Aug 2026 \(English\)$/,
    );
  });

  it('a name every object has is a word like any other', () => {
    expect(title('/constructor')).toBe('Constructor');
    expect(title('/toString-valueOf')).toBe('ToString valueOf');
  });
});
