import { afterEach, describe, expect, it } from 'vitest';
import {
  AUTOMATIC_CARD_DOMAINS,
  appShowsFile,
  automaticCardKind,
  automaticPreview,
  mayHaveAutomaticCard,
} from './automatic-card.js';
import {
  isServableImageRef,
  PREVIEW_DEFAULT_IMAGES,
  type PreviewDefaultImages,
} from './link-preview.js';
import { R2_BUCKET_CUSTOM_DOMAINS, SUPPORTED_DOMAINS } from './types.js';

const HOST = 'links.example.com';
const domains = AUTOMATIC_CARD_DOMAINS as string[];
const DEFAULTS: PreviewDefaultImages = {
  [HOST]: { bucket: 'assets', key: 'previews/default.jpg', width: 1200, height: 630 },
};
const link = { type: 'r2', path: '/annual-report' };
const PDF = 'application/pdf';

/** The configuration as shipped, or as an operator changed it. */
const configured = [...AUTOMATIC_CARD_DOMAINS];

describe('the setting', () => {
  it('names supported domains that have a default image a card can show', () => {
    for (const domain of configured) {
      expect(SUPPORTED_DOMAINS).toContain(domain);
      const image = PREVIEW_DEFAULT_IMAGES[domain];
      expect(image && isServableImageRef(image)).toBe(true);
    }
  });
});

const on = () => {
  domains.splice(0, domains.length, HOST);
  R2_BUCKET_CUSTOM_DOMAINS['assets'] = ['assets.example.com'];
};

describe('the automatic card', () => {
  afterEach(() => {
    domains.splice(0, domains.length, ...configured);
    delete R2_BUCKET_CUSTOM_DOMAINS['assets'];
  });

  it('is off until the operator names the domain', () => {
    on();
    domains.length = 0;
    expect(automaticPreview(link, HOST, PDF, DEFAULTS)).toBeNull();
    on();
    expect(automaticPreview(link, HOST, PDF, DEFAULTS)).toEqual({
      kind: 'document',
      title: 'Annual report',
    });
    expect(
      automaticPreview(link, 'example.com', PDF, { 'example.com': DEFAULTS[HOST] }),
    ).toBeNull();
  });

  it.each([
    ['somebody wrote a title', { previewTitle: 'Mine' }],
    ['no card was chosen', { previewMode: 'none' }],
    ['the mode is one of another version', { previewMode: 'picture' }],
    ['a wildcard link', { path: '/reports/*' }],
    ['a redirect', { type: 'redirect' }],
  ])('has none: %s', (_why, change) => {
    on();
    expect(mayHaveAutomaticCard({ ...link, ...change }, HOST, DEFAULTS)).toBe(false);
    expect(automaticPreview({ ...link, ...change }, HOST, PDF, DEFAULTS)).toBeNull();
  });

  it('has none without a default image a card could show', () => {
    on();
    expect(automaticPreview(link, HOST, PDF, {})).toBeNull();
    expect(automaticPreview(link, HOST, PDF, { [HOST]: null })).toBeNull();
    // A bucket without a custom domain has no public address
    delete R2_BUCKET_CUSTOM_DOMAINS['assets'];
    expect(automaticPreview(link, HOST, PDF, DEFAULTS)).toBeNull();
  });

  it.each([
    [PDF, 'document'],
    ['Application/PDF; charset=binary', 'document'],
    ['video/mp4', 'film'],
    ['video/quicktime', 'film'],
    ['image/png', null],
    ['text/html', null],
    ['application/zip', null],
    ['application/octet-stream', null],
    ['', null],
  ])('%s: %s', (contentType, kind) => {
    on();
    expect(automaticCardKind(contentType)).toBe(kind);
    expect(automaticPreview(link, HOST, contentType, DEFAULTS)?.kind ?? null).toBe(kind);
  });
});

describe('an app that shows the file itself keeps it', () => {
  it.each([
    ['whatsapp', false, false, false],
    ['slack', false, true, true],
    ['discord', false, true, true],
    ['telegram', true, true, true],
    ['iframely', true, true, true],
    // Plays a film by the ending of its address only
    ['imessage', false, false, true],
    ['constructor', false, false, false],
  ])('%s: document %s, film %s, film by its ending %s', (app, document, film, byEnding) => {
    expect(appShowsFile(app, 'document', '/a')).toBe(document);
    expect(appShowsFile(app, 'film', '/a')).toBe(film);
    expect(appShowsFile(app, 'film', '/a.mp4')).toBe(byEnding);
  });
});
