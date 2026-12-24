import { afterEach, describe, expect, it } from 'vitest';
import {
  EXAMPLE_GALLERY_SITE,
  GALLERY_SITES,
  type GallerySite,
  galleryDomains,
  gallerySite,
  gallerySiteProblem,
  isGalleryDomain,
} from './gallery-config.js';
import { SUPPORTED_DOMAINS } from './types.js';

const DOMAIN = 'links.example.com';
const sites = GALLERY_SITES as Record<string, GallerySite>;
/** The configuration as shipped, or as an operator changed it. */
const configured = { ...sites };
const site = (change: Partial<GallerySite> = {}): GallerySite => ({
  ...EXAMPLE_GALLERY_SITE,
  ...change,
});

afterEach(() => {
  for (const domain of Object.keys(sites)) Reflect.deleteProperty(sites, domain);
  Object.assign(sites, configured);
});

describe('the configuration', () => {
  it('has no entry with a problem', () => {
    for (const [domain, entry] of Object.entries(configured)) {
      expect({ domain, problem: gallerySiteProblem(domain, entry) }).toEqual({
        domain,
        problem: null,
      });
    }
  });

  it('names a domain, and so makes its gallery possible, only by an entry', () => {
    for (const domain of Object.keys(sites)) Reflect.deleteProperty(sites, domain);
    expect(galleryDomains()).toEqual([]);
    expect(isGalleryDomain(DOMAIN)).toBe(false);
    sites[DOMAIN] = site();
    expect(galleryDomains()).toEqual([DOMAIN]);
    expect(gallerySite(DOMAIN)?.name).toBe('Example');
  });

  it('the example takes nothing from another host', () => {
    const { picture, font, footer } = EXAMPLE_GALLERY_SITE;
    expect([picture, font.file, footer]).toEqual([null, null, []]);
  });
});

describe('a bare domain under a two-part ending', () => {
  const supported = SUPPORTED_DOMAINS as unknown as string[];
  it.each([
    ['example.co.uk', true],
    ['example.com.sg', true],
    ['links.example.co.uk', false],
    ['go.example.org', false],
  ])('%s: refused is %s', (domain, refused) => {
    supported.push(domain);
    try {
      expect(gallerySiteProblem(domain, site()) !== null).toBe(refused);
    } finally {
      supported.pop();
    }
  });
});

describe('an entry that is not used', () => {
  it.each<[string, string, GallerySite, RegExp]>([
    ['an unknown domain', 'links.example.org', site(), /SUPPORTED_DOMAINS/],
    ['a bare domain', 'example.com', site(), /bare domain/],
    [
      'a website on the same host',
      DOMAIN,
      site({ website: { label: 'x', url: `https://${DOMAIN}/` } }),
      /same host/,
    ],
    [
      'a website over http',
      DOMAIN,
      site({ website: { label: 'x', url: 'http://example.com/' } }),
      /https/,
    ],
    [
      'a website that is no address',
      DOMAIN,
      site({ website: { label: 'x', url: 'example.com' } }),
      /https/,
    ],
    [
      'a website with a password',
      DOMAIN,
      site({ website: { label: 'x', url: 'https://a:b@example.com/' } }),
      /https/,
    ],
    [
      'a picture over http',
      DOMAIN,
      site({ picture: { url: 'http://example.com/a.jpg', alt: '' } }),
      /picture/,
    ],
    [
      'a font file that is a path',
      DOMAIN,
      site({ font: { family: 'serif', file: '/a.woff2' } }),
      /font/,
    ],
    [
      'a script as a footer link',
      DOMAIN,
      site({ footer: [{ label: 'x', url: 'javascript:alert(1)' }] }),
      /footer/,
    ],
  ])('%s', (_what, domain, entry, problem) => {
    expect(gallerySiteProblem(domain, entry)).toMatch(problem);
    sites[domain] = entry;
    expect(gallerySite(domain)).toBeNull();
    expect(isGalleryDomain(domain)).toBe(false);
    expect(galleryDomains()).not.toContain(domain);
  });
});
