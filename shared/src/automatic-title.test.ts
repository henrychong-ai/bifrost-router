import { describe, expect, it } from 'vitest';
import { automaticTitle, LANGUAGE_ENDINGS } from './automatic-title.js';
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
    ['/price-list-jul26', 'Price list, Jul 2026'],
    ['/price-list-jul2026', 'Price list, Jul 2026'],
    ['/price-list-jul-2026', 'Price list, Jul 2026'],
    // The number may be a day or a year
    ['/price-list-apr-16', 'Price list, Apr 16'],
    ['/price-list-aug-2026-en', 'Price list, Aug 2026 (English)'],
    ['/price-list-fr-aug26', 'Price list, Aug 2026 (Français)'],
  ])('sets a date and a language apart: %s', (path, expected) => {
    expect(title(path)).toBe(expected);
  });

  it('takes no common word for a language', () => {
    expect(title('/make-it')).toBe('Make it');
    expect(title('/about-us')).toBe('About us');
    for (const code of ['in', 'is', 'it', 'no', 'or', 'so', 'us']) {
      expect(LANGUAGE_ENDINGS).not.toHaveProperty(code);
    }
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
  it('drops characters nobody sees, those that turn text around included', () => {
    expect(title('/annual\u202egpj-report\u200b')).toBe('Annualgpj report');
    expect(title('/annual%E2%80%AEgpj')).toBe('Annualgpj');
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
