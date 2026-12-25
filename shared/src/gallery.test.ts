import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clearGalleryFields,
  deriveGalleryKind,
  GALLERY_ERRORS,
  GALLERY_FIELDS,
  type GalleryRuleInput,
  galleryEntry,
  galleryRuleError,
  sanitizeGalleryDescription,
  sanitizeGalleryTitle,
} from './gallery.js';
import {
  EXAMPLE_GALLERY_SITE,
  GALLERY_SITES,
  type GallerySite,
  isGalleryDomain,
} from './gallery-config.js';
import {
  CreateRouteInputSchema,
  CreateRouteToolInputSchema,
  UpdateRouteInputSchema,
} from './schemas.js';

const DOMAIN = 'links.example.com';
const sites = GALLERY_SITES as Record<string, GallerySite>;
const shipped = { ...sites };
beforeAll(() => {
  sites[DOMAIN] = EXAMPLE_GALLERY_SITE;
});
afterAll(() => {
  Reflect.deleteProperty(sites, DOMAIN);
  Object.assign(sites, shipped);
});
const marked = (overrides: GalleryRuleInput = {}): GalleryRuleInput => ({
  type: 'redirect',
  target: 'https://example.com/form',
  showInGallery: true,
  galleryTitle: 'Account form',
  ...overrides,
});

/** `text` as invisible tag characters. */
const tags = (text: string) =>
  [...text].map(char => String.fromCodePoint(0xe0000 + char.codePointAt(0)!)).join('');
const ENGLAND = `\u{1f3f4}${tags('gbeng')}\u{e007f}`;

describe('hidden characters and dot segments', () => {
  it.each([
    ['/a/../b'],
    ['/./b'],
    ['/a/..'],
    ['/a/%2e%2E/b'],
    ['/a/.%2e'],
    ['/a\u202eb'],
    ['/a\u200bb'],
    ['/a\u0085b'],
    ['/a\u3164b'],
    ['/می\u200cخواهم'],
    ['/👩\u200d💻'],
  ])('never lists the address %j, and refuses the mark', path => {
    expect(galleryEntry(DOMAIN, path, marked())).toBeNull();
    expect(galleryRuleError(DOMAIN, path, marked())).toBe(GALLERY_ERRORS.path);
  });
  it.each([['/a.b'], ['/...'], ['/v1.2/file'], ['/資料']])('lists the address %j', path =>
    expect(galleryEntry(DOMAIN, path, marked())?.path).toBe(path),
  );

  it.each([
    ['Pay\u202emoc.exe', 'Paymoc.exe'],
    ['A\u200bB\u2060C\ufeff D\u00ad\u180e', 'ABC D'],
    ['x\u0085y\u009f', 'xy'],
    ['\u200fשלום\u200e', 'שלום'],
    // Joiners stay where emoji and scripts need them, and nowhere else
    ['👩\u200d💻 می\u200cخواهم', '👩\u200d💻 می\u200cخواهم'],
    ['\u200da \u200c b\u200d', 'a  b'],
    ['a\u200d\u200db', 'ab'],
    ['A\u034fB\u115f\u1160\u3164\uffa0\u2800C\u206a\u206f', 'ABC'],
    // A region's flag keeps its tags; tags anywhere else hide text
    [`${ENGLAND} form`, `${ENGLAND} form`],
    [`Form${tags('ignore this')}`, 'Form'],
    [`\u{1f3f4}${tags('hidden words')}`, '\u{1f3f4}'],
    [`\u{1f3f4}${tags('gbeng')} form`, '\u{1f3f4} form'],
    ['half \ud83d', 'half \ufffd'],
  ])('keeps %j as %j', (raw, kept) => {
    expect(sanitizeGalleryTitle(raw)).toBe(kept);
    expect(sanitizeGalleryDescription(raw)).toBe(kept);
  });
  it.each([['\u200b'], ['\u202e \u2069'], ['\u200d\u200c'], ['\ufeff\u0085']])(
    'a title of nothing visible, %j, is no title',
    galleryTitle => {
      expect(sanitizeGalleryTitle(galleryTitle)).toBeNull();
      expect(galleryRuleError(DOMAIN, '/form', marked({ galleryTitle }))).toBe(
        GALLERY_ERRORS.title,
      );
      expect(galleryEntry(DOMAIN, '/form', marked({ galleryTitle }))).toBeNull();
    },
  );
});

describe('which links a gallery lists', () => {
  it('lists a marked, enabled link with its public text only', () => {
    expect(galleryEntry(DOMAIN, '/form', marked({ galleryGroup: 'forms' }))).toEqual({
      path: '/form',
      title: 'Account form',
      description: null,
      group: 'forms',
      kind: 'page',
      featured: false,
    });
  });

  it.each([
    ['not marked', '/a', { showInGallery: undefined }],
    ['marked with a value that is not true', '/a', { showInGallery: 'true' }],
    ['disabled', '/a', { enabled: false }],
    ['without a title', '/a', { galleryTitle: undefined }],
    ['with a blank title', '/a', { galleryTitle: '  \n ' }],
    ['with a title over the cap', '/a', { galleryTitle: 'x'.repeat(81) }],
  ])('leaves out a link %s', (_name, path, overrides) => {
    expect(galleryEntry(DOMAIN, path, marked(overrides))).toBeNull();
  });

  const blocked: [string, string, GalleryRuleInput, string][] = [
    ['the link at /', '/', {}, GALLERY_ERRORS.root],
    ['a wildcard link', '/docs/*', {}, GALLERY_ERRORS.wildcard],
    ...['dash.your-tailnet.ts.net', 'nas.home', 'files.internal.corp'].map(
      (host): [string, string, GalleryRuleInput, string] => [
        `a redirect to ${host}`,
        '/a',
        { target: `https://${host.toUpperCase()}./x` },
        GALLERY_ERRORS.privateTarget,
      ],
    ),
    [
      'a target with a password',
      '/a',
      { target: 'https://u:p@example.com/' },
      GALLERY_ERRORS.credential,
    ],
    ['a single-label host', '/a', { target: 'http://printer/' }, GALLERY_ERRORS.privateTarget],
    ['a target that is no address', '/a', { target: 'form.pdf' }, GALLERY_ERRORS.target],
    [
      'a web address not written in full',
      '/a',
      { target: 'https:example.com' },
      GALLERY_ERRORS.target,
    ],
    ['a web address with one slash', '/a', { target: 'https:/example.com' }, GALLERY_ERRORS.target],
    ['a script target', '/a', { target: 'javascript:alert(1)' }, GALLERY_ERRORS.target],
  ];
  it.each(blocked)('never lists %s, and refuses the mark', (_name, path, overrides, message) => {
    const route = marked(overrides);
    expect(galleryEntry(DOMAIN, path, route)).toBeNull();
    expect(galleryRuleError(DOMAIN, path, route)).toBe(message);
  });

  it('never lists what opens the Admin API, whose host the Worker names', () => {
    const route = marked({ type: 'proxy', target: 'https://ADMIN.example./routes' });
    expect(galleryEntry(DOMAIN, '/a', route)).not.toBeNull();
    expect(galleryEntry(DOMAIN, '/a', route, ['admin.example'])).toBeNull();
    expect(galleryRuleError(DOMAIN, '/a', route, ['admin.example'])).toBe(
      GALLERY_ERRORS.privateTarget,
    );
  });

  it('lists nothing on a domain without a gallery', () => {
    for (const domain of ['example.com', 'bifrost.example.com', 'user1.example.com', 'toString']) {
      expect(isGalleryDomain(domain)).toBe(false);
      expect(galleryEntry(domain, '/a', marked())).toBeNull();
      expect(galleryRuleError(domain, '/a', marked())).toBe(GALLERY_ERRORS.domain);
    }
  });

  it('asks nothing of a link that is not marked, and a title of one that is', () => {
    expect(galleryRuleError(DOMAIN, '/*', marked({ showInGallery: false }))).toBeNull();
    expect(galleryRuleError(DOMAIN, '/a', marked({ galleryTitle: undefined }))).toBe(
      GALLERY_ERRORS.title,
    );
    // A disabled link may be marked: it is listed once it is enabled
    expect(galleryRuleError(DOMAIN, '/a', marked({ enabled: false }))).toBeNull();
  });
});

describe('gallery text and kinds', () => {
  it('shows an unknown stored group or kind as its fallback', () => {
    expect(
      galleryEntry(DOMAIN, '/a', marked({ galleryGroup: 'constructor', galleryKind: 'exe' })),
    ).toMatchObject({ group: 'other', kind: 'page' });
  });

  it.each([
    ['r2', 'x/a.PDF', 'pdf'],
    ['r2', 'x/a.mp4', 'video'],
    ['r2', 'x/a.html', 'page'],
    ['r2', 'x/a.docx', 'document'],
    ['r2', 'x/no-extension', 'page'],
    ['redirect', 'https://example.com/a.pdf', 'page'],
  ])('reads the kind of a %s to %s as %s', (type, target, kind) => {
    expect(deriveGalleryKind({ type, target })).toBe(kind);
  });

  it('clears every gallery field and nothing else', () => {
    const record = { ...marked({ galleryFeatured: true }), path: '/a' };
    clearGalleryFields(record);
    expect(
      Object.keys(record).filter(key => (GALLERY_FIELDS as readonly string[]).includes(key)),
    ).toEqual([]);
    expect(record).toMatchObject({ path: '/a', target: 'https://example.com/form' });
  });
});

describe('gallery fields in the route schemas', () => {
  const base = { path: '/a', type: 'redirect', target: 'https://example.com/' };
  it('caps the texts and takes only known groups and kinds', () => {
    for (const bad of [
      { galleryTitle: 'x'.repeat(81) },
      { galleryDescription: 'x'.repeat(161) },
      { galleryGroup: 'misc' },
      { galleryKind: 'exe' },
      { showInGallery: 'yes' },
    ]) {
      expect(CreateRouteInputSchema.safeParse({ ...base, ...bad }).success).toBe(false);
      expect(UpdateRouteInputSchema.safeParse(bad).success).toBe(false);
    }
  });
  it('adds no default: a route that does not mention the gallery stores nothing about it', () => {
    expect(
      Object.keys(CreateRouteInputSchema.parse(base)).filter(key => /gallery/i.test(key)),
    ).toEqual([]);
    expect(UpdateRouteInputSchema.parse({})).toEqual({});
  });
  it('reads the switches of an MCP call as text too, never "false" as true', () => {
    const parsed = CreateRouteToolInputSchema.parse({
      ...base,
      domain: DOMAIN,
      showInGallery: 'false',
      galleryFeatured: 'true',
    });
    expect(parsed).toMatchObject({ showInGallery: false, galleryFeatured: true });
  });
});
