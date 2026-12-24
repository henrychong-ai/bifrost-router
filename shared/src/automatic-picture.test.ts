/** The picture of a file on its link's card, and its name. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTOMATIC_CARD_DOMAINS } from './automatic-card.js';
import {
  AUTOMATIC_PICTURE_DOMAINS,
  automaticPictureKey,
  automaticPicturePrefix,
  hasCardForPicture,
  isPictureNamed,
  linkCardPreview,
  storedAutomaticPicture,
} from './automatic-picture.js';
import {
  isAutomaticPictureKey,
  PREVIEW_DEFAULT_IMAGES,
  PREVIEW_NONE_ERROR,
  PREVIEW_TITLE_REQUIRED_ERROR,
  PREVIEW_WILDCARD_ERROR,
  previewRuleError,
} from './link-preview.js';
import { normalizeR2Key } from './r2-key.js';
import { R2_BUCKET_CUSTOM_DOMAINS, SUPPORTED_DOMAINS } from './types.js';

const HOST = 'links.example.com';
const KEY = 'previews/auto/v2-0123456789abcdef-ffffff-fedcba9876543210.jpg';
const PICTURE = { bucket: 'files', key: KEY, width: 1200, height: 630 };
const LINK = {
  type: 'r2',
  path: '/annual-report',
  previewImageBucket: 'files',
  previewImageKey: KEY,
  previewImageWidth: 1200,
  previewImageHeight: 630,
};
const DEFAULTS = {
  [HOST]: { bucket: 'files', key: 'previews/default.jpg', width: 1200, height: 630 },
};
const pictures = AUTOMATIC_PICTURE_DOMAINS as string[];
const cards = AUTOMATIC_CARD_DOMAINS as string[];
const images = PREVIEW_DEFAULT_IMAGES as Record<string, unknown>;
/** The configuration as shipped, or as an operator changed it. */
const configured = { pictures: [...pictures], cards: [...cards], image: images[HOST] };
const buckets = { ...R2_BUCKET_CUSTOM_DOMAINS };

beforeEach(() => {
  pictures.splice(0, pictures.length, HOST);
  cards.splice(0, cards.length, HOST);
  images[HOST] = DEFAULTS[HOST];
  R2_BUCKET_CUSTOM_DOMAINS['files'] = ['files.example.com'];
});
afterEach(() => {
  pictures.splice(0, pictures.length, ...configured.pictures);
  cards.splice(0, cards.length, ...configured.cards);
  images[HOST] = configured.image;
  delete R2_BUCKET_CUSTOM_DOMAINS['files'];
  Object.assign(R2_BUCKET_CUSTOM_DOMAINS, buckets);
});

const bytes = (text: string) => new TextEncoder().encode(text).buffer;

describe('its name', () => {
  const etag = '5d41402abc4b2a76';

  it('says which file and which image it is, always the same, and is stored as it is', async () => {
    const key = await automaticPictureKey(etag, '#FAFAFA', bytes('image'));
    expect(key).toMatch(/^previews\/auto\/v2-[0-9a-f]{16}-fafafa-[0-9a-f]{16}\.jpg$/);
    expect(isAutomaticPictureKey(key)).toBe(true);
    expect(normalizeR2Key(key)).toBe(key);
    expect(await automaticPictureKey(etag, '#FAFAFA', bytes('image'))).toBe(key);
    expect(key.startsWith(await automaticPicturePrefix(etag))).toBe(true);
    expect(key.startsWith(await automaticPicturePrefix(`${etag}0`))).toBe(false);
  });

  it('is of that very image: any other gets another name', async () => {
    const key = await automaticPictureKey(etag, '#FAFAFA', bytes('image'));
    expect(await isPictureNamed(key, bytes('image'))).toBe(true);
    expect(await isPictureNamed(key, bytes('image.'))).toBe(false);
    expect(await automaticPictureKey(etag, '#FAFAFA', bytes('image.'))).not.toBe(key);
  });

  it.each([
    'previews/report-0123456789abcdef.jpg',
    // Without the image: the name an earlier form would have had
    'previews/auto/v1-0123456789abcdef-ffffff.jpg',
    'previews/auto/v2-0123456789abcdef-ffffff.jpg',
    KEY.replace('.jpg', '.png'),
    `x/${KEY}`,
    `${KEY}\n`,
    '',
    undefined,
    7,
  ])('%s is none', key => {
    expect(isAutomaticPictureKey(key)).toBe(false);
  });
});

describe('where there is one', () => {
  it('names only supported domains', () => {
    for (const domain of configured.pictures) expect(SUPPORTED_DOMAINS).toContain(domain);
  });

  it('nowhere until the operator names the domain', () => {
    expect(storedAutomaticPicture(LINK, HOST)).toEqual(PICTURE);
    expect(hasCardForPicture(LINK, HOST)).toBe(true);
    pictures.length = 0;
    expect(storedAutomaticPicture(LINK, HOST)).toBeNull();
    expect(hasCardForPicture(LINK, HOST)).toBe(false);
  });

  it.each([
    ['no card was chosen', { previewMode: 'none' }],
    ['the image is one somebody chose', { previewImageKey: 'previews/a.jpg' }],
    ['it was never measured', { previewImageWidth: undefined }],
    ['its bucket has no public address', { previewImageBucket: 'files-user1' }],
  ])('none is shown where %s', (_label, change) => {
    expect(storedAutomaticPicture({ ...LINK, ...change }, HOST)).toBeNull();
  });

  it.each<[string, object, boolean]>([
    ['the automatic card', {}, true],
    ['a written one', { previewTitle: 'T' }, true],
    ['no card', { previewMode: 'none' }, false],
    ['a wildcard', { path: '/reports/*', previewTitle: 'T' }, false],
    ['a file without a public address', { bucket: 'files-user1' }, false],
    ['a redirect', { type: 'redirect' }, false],
  ])('a link has a place for it on %s', (_label, change, expected) => {
    expect(hasCardForPicture({ ...LINK, ...change }, HOST)).toBe(expected);
  });

  it('without automatic cards only a written one has a place for it', () => {
    cards.length = 0;
    expect(hasCardForPicture(LINK, HOST)).toBe(false);
    expect(hasCardForPicture({ ...LINK, previewTitle: 'T' }, HOST)).toBe(true);
  });
});

describe('the preview with it', () => {
  const pdf = 'application/pdf';
  const written = { title: 'Mine', description: 'Text' };

  it('an automatic card shows it, or without it the default', () => {
    expect(linkCardPreview(LINK, null, HOST, pdf, PICTURE, DEFAULTS)).toEqual({
      preview: { title: 'Annual report', image: PICTURE },
      automatic: 'document',
    });
    expect(linkCardPreview(LINK, null, HOST, pdf, null, DEFAULTS)?.preview).toEqual({
      title: 'Annual report',
    });
    expect(linkCardPreview(LINK, null, HOST, 'text/html', PICTURE, DEFAULTS)).toBeNull();
  });

  it('a written card keeps its words, and an image somebody chose', () => {
    const named = { ...written, image: PICTURE };
    expect(linkCardPreview(LINK, named, HOST, pdf, PICTURE)?.preview).toEqual(named);
    expect(linkCardPreview(LINK, named, HOST, pdf, null)?.preview).toEqual(written);
    const chosen = { ...written, image: { ...PICTURE, key: 'previews/a.jpg' } };
    expect(linkCardPreview(LINK, chosen, HOST, pdf, null)).toEqual({
      preview: chosen,
      automatic: null,
    });
  });
});

it.each<[object, string | null]>([
  [{}, null],
  [{ previewTitle: 'T', previewDescription: 'D' }, null],
  [{ previewDescription: 'D' }, PREVIEW_TITLE_REQUIRED_ERROR],
  [{ previewVideoWidth: 1, previewVideoHeight: 1 }, PREVIEW_TITLE_REQUIRED_ERROR],
  [{ previewImageKey: 'previews/a.jpg' }, PREVIEW_TITLE_REQUIRED_ERROR],
  [{ previewMode: 'none' }, PREVIEW_NONE_ERROR],
  [{ path: '/reports/*' }, PREVIEW_WILDCARD_ERROR],
])('needs no title beside it, but whatever somebody wrote does: %j', (change, error) => {
  expect(previewRuleError({ ...LINK, ...change })).toBe(error);
});
