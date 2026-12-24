/**
 * Which domains can have a link gallery, and how each one looks. OPERATOR
 * CONFIGURATION: one object, {@link GALLERY_SITES}, shipped empty, so no domain
 * of a new deployment can have one.
 *
 * A gallery is one public page at the root of a link domain. Name a domain here
 * only when nothing else is meant to answer there. The checks below keep a page
 * off a domain that looks like a website's own ({@link gallerySiteProblem});
 * the Worker adds the domains it knows to have a website or the Admin API
 * (`src/gallery/domains.ts`). Naming a domain switches nothing on: each gallery
 * has its own switch in the dashboard, off until somebody turns it on.
 */

import { isSupportedDomain, ownEntry, SUPPORTED_DOMAINS, type SupportedDomain } from './types.js';

/**
 * The colours of one mode, each a CSS colour. `test/gallery/page.test.ts`
 * measures them: text 4.5:1 on its ground, icons and focus outlines 3:1.
 */
export interface GalleryColours {
  /** Page, and text on it. */
  page: string;
  text: string;
  muted: string;
  /** Header band, its text, and the line under it (a CSS border). */
  header: string;
  headerTitle: string;
  headerText: string;
  headerLine: string;
  /** A row: its ground, line, title, and hover line. */
  card: string;
  line: string;
  link: string;
  hover: string;
  groupTitle: string;
  icon: string;
  iconGround: string;
  /** The "Start here" row. */
  lead: string;
  leadLine: string;
  leadLink: string;
  leadText: string;
  leadMuted: string;
  leadLabel: string;
  leadIcon: string;
  leadIconGround: string;
  /** Keyboard focus. */
  ring: string;
  leadRing: string;
}

/** Everything a gallery page takes from its operator. */
export interface GallerySite {
  /** Whose page it is: the heading. */
  name: string;
  /** The line under the heading. */
  intro: string;
  /** Shown square beside the heading, cut from the top, and as the tab's icon. Null for none. */
  picture: { url: string; alt: string } | null;
  /**
   * The typeface: a CSS `font-family` list. `file` is an optional WOFF2 of your
   * own, for the family named `Gallery`, which then leads the list.
   */
  font: { family: string; file: string | null };
  /** Corner radius in pixels. */
  radius: number;
  light: GalleryColours;
  dark: GalleryColours;
  /**
   * The website the page belongs to, on another host. A gallery that is on but
   * has no link to show sends its visitors there.
   */
  website: { label: string; url: string };
  /** More links for the foot of the page, after the website. */
  footer: readonly { label: string; url: string }[];
}

/**
 * A neutral example, and a starting point to copy: greys and one blue, the
 * visitor's own system typeface, no picture, nothing from another host.
 */
export const EXAMPLE_GALLERY_SITE: Readonly<GallerySite> = {
  name: 'Example',
  intro: 'Links and documents, in one place.',
  picture: null,
  font: {
    family:
      'ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    file: null,
  },
  radius: 8,
  light: {
    page: '#F8FAFC',
    text: '#1E293B',
    muted: '#475569',
    header: '#1E293B',
    headerTitle: '#FFFFFF',
    headerText: '#E2E8F0',
    headerLine: '4px solid #3B82F6',
    card: '#FFFFFF',
    line: '#E2E8F0',
    link: '#1D4ED8',
    hover: '#1D4ED8',
    groupTitle: '#1E293B',
    icon: '#1D4ED8',
    iconGround: '#EFF6FF',
    lead: '#DBEAFE',
    leadLine: '#93C5FD',
    leadLink: '#1E3A8A',
    leadText: '#1E293B',
    leadMuted: '#334155',
    leadLabel: '#1E3A8A',
    leadIcon: '#FFFFFF',
    leadIconGround: '#1D4ED8',
    ring: '#1D4ED8',
    leadRing: '#1D4ED8',
  },
  dark: {
    page: '#0F172A',
    text: '#F1F5F9',
    muted: '#94A3B8',
    header: '#1E293B',
    headerTitle: '#FFFFFF',
    headerText: '#E2E8F0',
    headerLine: '4px solid #3B82F6',
    card: '#1E293B',
    line: '#334155',
    link: '#FFFFFF',
    hover: '#93C5FD',
    groupTitle: '#E2E8F0',
    icon: '#93C5FD',
    iconGround: '#334155',
    lead: '#1E293B',
    leadLine: '#93C5FD',
    leadLink: '#FFFFFF',
    leadText: '#F1F5F9',
    leadMuted: '#94A3B8',
    leadLabel: '#93C5FD',
    leadIcon: '#0F172A',
    leadIconGround: '#93C5FD',
    ring: '#93C5FD',
    leadRing: '#93C5FD',
  },
  website: { label: 'example.com', url: 'https://example.com/' },
  footer: [],
};

/**
 * The gallery domains, each with its site. OPERATOR CONFIGURATION, shipped
 * empty. For example:
 *
 * ```ts
 * 'links.example.com': {
 *   ...EXAMPLE_GALLERY_SITE,
 *   name: 'Example Ltd',
 *   website: { label: 'example.com', url: 'https://example.com/' },
 * },
 * ```
 */
export const GALLERY_SITES: Readonly<Partial<Record<SupportedDomain, GallerySite>>> = {};

/** An absolute `https:` address without a user name or password, or null. */
function secureUrl(text: string): URL | null {
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && url.username === '' && url.password === '' ? url : null;
  } catch {
    return null;
  }
}

/** A bare domain under one of the usual two-part endings, such as `example.co.uk`. */
const UNDER_A_SHARED_ENDING = /^[^.]+\.(?:ac|co|com|edu|gov|net|org)\.[a-z]{2}$/;

/**
 * Why the entry of `domain` is not used, or null. An entry with a problem
 * counts as absent everywhere, so a mistake here never puts a page on a
 * domain; `gallery-config.test.ts` fails on it, with this text.
 */
export function gallerySiteProblem(domain: string, site: GallerySite): string | null {
  if (!isSupportedDomain(domain)) return 'it is not in SUPPORTED_DOMAINS';
  // A website lives on the bare domain, or above the domains of its services
  if (domain.split('.').length < 3 || UNDER_A_SHARED_ENDING.test(domain)) {
    return 'it is a bare domain, where a website belongs';
  }
  if (SUPPORTED_DOMAINS.some(other => other.endsWith(`.${domain}`))) {
    return 'another supported domain lies below it, so it looks like a website of its own';
  }
  const website = secureUrl(site.website.url);
  if (!website) return 'its website is not an https:// address';
  if (website.hostname === domain) return 'its website is on the same host';
  const others = [site.picture?.url, site.font.file, ...site.footer.map(({ url }) => url)];
  if (others.some(url => typeof url === 'string' && !secureUrl(url))) {
    return 'its picture, font file or a footer link is not an https:// address';
  }
  return null;
}

/** The site of a gallery domain, or null: not named, or named with a problem. */
export function gallerySite(domain: string): GallerySite | null {
  const site = ownEntry(GALLERY_SITES, domain);
  return site && gallerySiteProblem(domain, site) === null ? site : null;
}

/** Whether `domain` can have a gallery. */
export const isGalleryDomain = (domain: string): domain is SupportedDomain =>
  gallerySite(domain) !== null;

/** Every domain that can have a gallery. Read when it is asked, like the other operator maps. */
export const galleryDomains = (): SupportedDomain[] =>
  Object.keys(GALLERY_SITES).filter(isGalleryDomain);
