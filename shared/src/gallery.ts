/**
 * Link galleries: one public page at the root of a link domain, listing only
 * the links somebody has marked for it. Off by default, on domains the operator
 * names (`gallery-config.ts`).
 *
 * A route carries flat, optional gallery fields; an absent field means "not
 * listed", so no stored record needs a migration. This module is the one source
 * of the limits, the sanitiser, the write-time rules and the decision whether a
 * route may be listed, shared by the Worker, the MCP server and the dashboard.
 * What the page shows is only what {@link galleryEntry} returns: never the
 * target.
 */

import { isGalleryDomain } from './gallery-config.js';
import { isWildcardRoutePath, sanitizePreviewText } from './link-preview.js';
import { isPrivateNetworkName } from './private-names.js';
import { redirectTargetUrl } from './redirect-target.js';
import { replaceLoneSurrogates, stripHiddenCharacters } from './text-scan.js';

/** Longest gallery title, after sanitising. */
export const GALLERY_TITLE_MAX_LENGTH = 80;
/** Longest gallery description, after sanitising. */
export const GALLERY_DESCRIPTION_MAX_LENGTH = 160;
/**
 * Most links one page shows, and most a domain may have marked: a further mark
 * is refused. A marked link that becomes listable later, by being enabled,
 * waits for room, and the dashboard says how many do.
 */
export const GALLERY_MAX_LINKS = 100;

/** The groups of a gallery page, in the order it shows them. */
export const GALLERY_GROUPS = ['forms', 'brochures', 'reports', 'other'] as const;
export type GalleryGroup = (typeof GALLERY_GROUPS)[number];
export const GALLERY_GROUP_LABELS: Readonly<Record<GalleryGroup, string>> = {
  forms: 'Forms',
  brochures: 'Brochures and guides',
  reports: 'Reports',
  other: 'Other links',
};

/** What a link opens, shown with an icon beside its short address. */
export const GALLERY_KINDS = ['pdf', 'document', 'form', 'video', 'page'] as const;
export type GalleryKind = (typeof GALLERY_KINDS)[number];
export const GALLERY_KIND_LABELS: Readonly<Record<GalleryKind, string>> = {
  pdf: 'PDF',
  document: 'Document',
  form: 'Form',
  video: 'Video',
  page: 'Web page',
};

/** Every gallery field of a route. */
export const GALLERY_FIELDS = [
  'showInGallery',
  'galleryTitle',
  'galleryDescription',
  'galleryGroup',
  'galleryKind',
  'galleryFeatured',
] as const;
export type GalleryField = (typeof GALLERY_FIELDS)[number];
/** The gallery fields by stored type, for the stored-route guard. */
export const GALLERY_TEXT_FIELDS = [
  'galleryTitle',
  'galleryDescription',
  'galleryGroup',
  'galleryKind',
] as const;
export const GALLERY_BOOLEAN_FIELDS = ['showInGallery', 'galleryFeatured'] as const;

/** The gallery fields of a stored route (all optional; absent = not listed). */
export interface RouteGalleryFields {
  /** Listed on the domain's gallery page (default: false). */
  showInGallery?: boolean | undefined;
  /** The public title on the page; required while the link is listed. */
  galleryTitle?: string | undefined;
  galleryDescription?: string | undefined;
  /** One of {@link GALLERY_GROUPS}; absent or unknown reads as `other`. */
  galleryGroup?: string | undefined;
  /** One of {@link GALLERY_KINDS}; absent or unknown is derived from the route. */
  galleryKind?: string | undefined;
  /** Shown first, as "Start here"; of several, the one saved last wins. */
  galleryFeatured?: boolean | undefined;
}

/** One line without hidden characters, or null when nothing visible is left. */
const sanitizeLine = (raw: string | null | undefined): string | null =>
  sanitizePreviewText(raw == null ? raw : replaceLoneSurrogates(stripHiddenCharacters(raw)), {
    singleLine: true,
  });
/** The stored form of a gallery title, or null when it is empty. */
export const sanitizeGalleryTitle = sanitizeLine;
/** The stored form of a gallery description (one line), or null when it is empty. */
export const sanitizeGalleryDescription = sanitizeLine;

/** The refusals of a gallery write. Fixed texts: they name no path, target or value. */
export const GALLERY_ERRORS = {
  domain: 'This domain has no link gallery',
  root: 'The link at / is not listed: the gallery page itself is at /',
  path: 'A link whose address has hidden characters or a "." or ".." part cannot be listed in the gallery',
  full: `The gallery of this domain is full: at most ${GALLERY_MAX_LINKS} links. Take one off first`,
  wildcard: 'A wildcard link has no single address, so it cannot be listed in the gallery',
  privateTarget:
    'A link that opens the Admin API or a private network cannot be listed in the gallery',
  target: 'A link whose target is not a web address cannot be listed in the gallery',
  credential:
    'A link whose target looks like it carries a credential cannot be listed in the gallery',
  title: 'A link in the gallery needs a gallery title (galleryTitle)',
} as const;

/**
 * Said with the answer to a change that puts a link on its gallery page or
 * takes it off while the gallery list could not be reached.
 */
export const GALLERY_DELAYED_NOTE =
  'The change is saved. The gallery list could not be updated at the same moment: a link taken off is no longer shown after about a minute, and a newly marked one appears later, normally within the hour.';

/** Said with the answer to a change of a marked link the full page has no room for. */
export const GALLERY_FULL_NOTE = `The change is saved. The gallery of this domain already shows ${GALLERY_MAX_LINKS} links, so this one is not on the page. It follows within the hour after another is taken off.`;

/** Said with the answer to a change of a marked link while migration 0014 is not applied. */
export const GALLERY_UNREADY_NOTE =
  'The change is saved, but the link is on no gallery page: the database is not ready for galleries yet. Migration 0014 must be applied first; the link then follows within the hour.';

/** Said with the answer to a write that carries a mark on a domain without a gallery. */
export const GALLERY_IGNORED_NOTE =
  'The change is saved. This domain has no link gallery, so the mark for the gallery does nothing here.';

/** Said when an edit built on an old copy of a link was saved without that copy's mark. */
export const GALLERY_MARK_OFF_NOTE =
  'The change is saved. This link was taken off its gallery page a moment ago, so its mark for the gallery is off now. Set it again if you want the link on the page.';

/** The route fields the gallery rules examine. */
export interface GalleryRuleInput {
  type?: string | undefined;
  target?: string | undefined;
  enabled?: boolean | null | undefined;
  showInGallery?: unknown;
  galleryTitle?: unknown;
  galleryDescription?: unknown;
  galleryGroup?: unknown;
  galleryKind?: unknown;
  galleryFeatured?: unknown;
}

/** Whether a browser would open another address than `path`, or its text hides something. */
const unsafePath = (path: string): boolean =>
  path.split('/').some(segment => /^(?:\.|%2e){1,2}$/i.test(segment)) ||
  /[\u200c\u200d]/.test(path) ||
  stripHiddenCharacters(path) !== path;

/** A host name as the rules compare it: lower case, without the root dot. */
const plainHost = (host: string): string => host.toLowerCase().replace(/\.$/, '');

/**
 * Why a redirect or proxy target keeps its link off the page, or null: not an
 * absolute web address, a user name or password in it, or the Admin API's host
 * (`adminHosts`, which the Worker knows) or a private network name behind it.
 * The Worker adds its own checks for private addresses and credential-named
 * parameters (`src/gallery/store.ts`).
 */
function targetError(target: string | undefined, adminHosts: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(target ?? '');
  } catch {
    return GALLERY_ERRORS.target;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return GALLERY_ERRORS.target;
  if (url.username !== '' || url.password !== '') return GALLERY_ERRORS.credential;
  const host = plainHost(url.hostname);
  const admin = adminHosts.some(name => plainHost(name) === host);
  if (admin || isPrivateNetworkName(host)) return GALLERY_ERRORS.privateTarget;
  return null;
}

/**
 * Why the link at `path` on `domain` may never be listed as it is, or null.
 * The switch (`showInGallery`), `enabled` and the title are not part of it:
 * a disabled link may be marked, and is listed once it is enabled.
 */
export function galleryBlock(
  domain: string,
  path: string,
  route: GalleryRuleInput,
  adminHosts: readonly string[] = [],
): string | null {
  if (!isGalleryDomain(domain)) return GALLERY_ERRORS.domain;
  if (path === '/') return GALLERY_ERRORS.root;
  if (isWildcardRoutePath(path)) return GALLERY_ERRORS.wildcard;
  if (unsafePath(path)) return GALLERY_ERRORS.path;
  if (route.type === 'r2') return null;
  // A visitor would get a 404 there
  if (route.type === 'redirect' && !redirectTargetUrl(route.target ?? '')) {
    return GALLERY_ERRORS.target;
  }
  return targetError(route.target, adminHosts);
}

/**
 * The write-time rule for a route that asks to be listed: the refusal text,
 * or null. A route that does not ask passes, whatever texts it keeps.
 */
export function galleryRuleError(
  domain: string,
  path: string,
  route: GalleryRuleInput,
  adminHosts: readonly string[] = [],
): string | null {
  if (route.showInGallery !== true) return null;
  const block = galleryBlock(domain, path, route, adminHosts);
  if (block !== null) return block;
  return storedTitle(route) === null ? GALLERY_ERRORS.title : null;
}

/** A stored text exactly as the sanitiser leaves it and within its cap, else null. */
function storedText(
  value: unknown,
  max: number,
  sanitise: (raw: string) => string | null,
): string | null {
  if (typeof value !== 'string') return null;
  const clean = sanitise(value);
  return clean !== null && clean.length <= max ? clean : null;
}
const storedTitle = (route: GalleryRuleInput): string | null =>
  storedText(route.galleryTitle, GALLERY_TITLE_MAX_LENGTH, sanitizeGalleryTitle);

const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'csv',
  'txt',
  'zip',
]);
const VIDEO_EXTENSIONS: ReadonlySet<string> = new Set(['mp4', 'webm', 'mov', 'm4v']);

/** What a link opens when nobody has said: a file by its extension, else a web page. */
export function deriveGalleryKind(route: Pick<GalleryRuleInput, 'type' | 'target'>): GalleryKind {
  if (route.type !== 'r2') return 'page';
  const extension = (route.target ?? '').split('.').pop()?.toLowerCase() ?? '';
  if (extension === 'pdf') return 'pdf';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (extension === 'html' || extension === 'htm') return 'page';
  return DOCUMENT_EXTENSIONS.has(extension) ? 'document' : 'page';
}

/** One link as the gallery page may show it: public text only. */
export interface GalleryEntry {
  path: string;
  title: string;
  description: string | null;
  group: GalleryGroup;
  kind: GalleryKind;
  featured: boolean;
}

const oneOf = <T extends string>(values: readonly T[], value: unknown): T | undefined =>
  values.find(candidate => candidate === value);

/**
 * The route as the page may list it, or null when it must not be there: not
 * marked, disabled, blocked by {@link galleryBlock}, or without a usable
 * title. The one decision for every surface; it is made again whenever a
 * route is saved and by the half-hourly comparison.
 */
export function galleryEntry(
  domain: string,
  path: string,
  route: GalleryRuleInput,
  adminHosts: readonly string[] = [],
): GalleryEntry | null {
  if (route.showInGallery !== true || route.enabled === false) return null;
  if (galleryBlock(domain, path, route, adminHosts) !== null) return null;
  const title = storedTitle(route);
  if (title === null) return null;
  return {
    path,
    title,
    description: storedText(
      route.galleryDescription,
      GALLERY_DESCRIPTION_MAX_LENGTH,
      sanitizeGalleryDescription,
    ),
    group: oneOf(GALLERY_GROUPS, route.galleryGroup) ?? 'other',
    kind: oneOf(GALLERY_KINDS, route.galleryKind) ?? deriveGalleryKind(route),
    featured: route.galleryFeatured === true,
  };
}

/** Remove every gallery field from `record`, in place (a move to another domain). */
export function clearGalleryFields(record: object): void {
  for (const field of GALLERY_FIELDS) delete (record as Record<string, unknown>)[field];
}

/** The per-domain switches. All off until they are switched on. */
export interface GallerySettings {
  /** The page is served at the domain's root. */
  enabled: boolean;
  /** Search engines may index the page. */
  indexable: boolean;
}

export const GALLERY_SETTINGS_OFF: Readonly<GallerySettings> = {
  enabled: false,
  indexable: false,
};
