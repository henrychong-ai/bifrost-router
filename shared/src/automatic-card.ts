/**
 * The automatic link-preview card: what a recognised fetcher gets for a PDF or
 * a film whose link nobody wrote a card for. Its title comes from the link's
 * own address (`automaticTitle`) and its image is the domain's default. Nothing
 * is stored, so it covers every such link at once.
 *
 * OFF by default, and on per domain: {@link AUTOMATIC_CARD_DOMAINS}. One module
 * for the Worker's serving branch, the dashboard's link panel and the route
 * form's live card.
 */

import { automaticTitle } from './automatic-title.js';
import {
  isCardEligibleFile,
  isServableImageRef,
  PREVIEW_DEFAULT_IMAGES,
  type PreviewDefaultImages,
  type ServablePreview,
} from './link-preview.js';
import { getContentTypeFromKey } from './mime.js';
import { ownEntry } from './types.js';

/**
 * The domains whose links to PDFs and films get an automatic card. OPERATOR
 * CONFIGURATION, shipped empty: no link gets a title nobody wrote.
 *
 * Naming a domain here shows words of its links' addresses as titles in chat
 * apps, for every such link on it. Leave out a domain whose addresses are not
 * meant to be read, such as one that serves private files. A domain needs an
 * entry in `PREVIEW_DEFAULT_IMAGES` too; `automatic-card.test.ts` checks both.
 */
export const AUTOMATIC_CARD_DOMAINS: readonly string[] = [];

/** Whether links on `host` may have an automatic card at all. */
export const automaticCardsOn = (host: string): boolean => AUTOMATIC_CARD_DOMAINS.includes(host);

/** What an automatic card is made for. Every other type of file stays the bare file. */
export const AUTOMATIC_CARD_KINDS = ['document', 'film'] as const;
export type AutomaticCardKind = (typeof AUTOMATIC_CARD_KINDS)[number];

/** The kind of a file by its stored content type, or null: no automatic card. */
export function automaticCardKind(contentType: string): AutomaticCardKind | null {
  const mediaType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (mediaType === 'application/pdf') return 'document';
  return mediaType.startsWith('video/') ? 'film' : null;
}

/**
 * The apps that can do something better with the bare file than show a card
 * nobody wrote: Discord and Slack with a film, Telegram and Iframely with a film
 * or a document. They go on getting the file, by kind. A card somebody wrote is
 * given to every app. Apple Messages: {@link playsByAddress}.
 */
const SHOWN_BY_THE_APP: Readonly<Record<string, readonly AutomaticCardKind[]>> = {
  discord: ['film'],
  iframely: ['document', 'film'],
  slack: ['film'],
  telegram: ['document', 'film'],
};

/** Apple Messages plays a film whose ADDRESS ends like a video file; any other gains a card. */
const playsByAddress = (platform: string, path: string): boolean =>
  platform === 'imessage' && (getContentTypeFromKey(path) ?? '').startsWith('video/');

/** Whether `platform` keeps the bare file of this kind at `path`. */
export function appShowsFile(platform: string, kind: AutomaticCardKind, path: string): boolean {
  if ((ownEntry(SHOWN_BY_THE_APP, platform) ?? []).includes(kind)) return true;
  return kind === 'film' && playsByAddress(platform, path);
}

/** What the automatic card reads of a link. */
export interface AutomaticCardRoute {
  type?: string | undefined;
  path: string;
  previewTitle?: string | undefined;
  previewMode?: string | undefined;
}

/**
 * Whether a link can have an automatic card at all, asked before its file is
 * looked at. Not when:
 * - the domain is not on {@link AUTOMATIC_CARD_DOMAINS}, or has no default
 *   image a card could show;
 * - somebody wrote a title (also one that cannot be served: that link gives the
 *   file, as before);
 * - a `previewMode` is stored: `none`, or one this version does not know;
 * - it is no r2 route that serves one file. Any address below a wildcard link
 *   leads to its file, and each would show one title.
 */
export function mayHaveAutomaticCard(
  route: AutomaticCardRoute,
  host: string,
  defaults: PreviewDefaultImages = PREVIEW_DEFAULT_IMAGES,
): boolean {
  if (!automaticCardsOn(host) || route.previewTitle || route.previewMode) return false;
  const image = ownEntry(defaults, host);
  return isCardEligibleFile(route, '') && !!image && isServableImageRef(image);
}

/**
 * The automatic preview of a link whose file has `contentType`, or null when it
 * has none: {@link mayHaveAutomaticCard}, for a PDF or a film. Its image is left
 * to `previewCard`, which shows the domain's default.
 */
export function automaticPreview(
  route: AutomaticCardRoute,
  host: string,
  contentType: string,
  defaults: PreviewDefaultImages = PREVIEW_DEFAULT_IMAGES,
): (ServablePreview & { kind: AutomaticCardKind }) | null {
  const kind = automaticCardKind(contentType);
  if (kind === null || !mayHaveAutomaticCard(route, host, defaults)) return null;
  return { kind, title: automaticTitle(route.path, host, kind) };
}
