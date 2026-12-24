/**
 * The public side of a link gallery: the answer at the root of a domain
 * that has no enabled link there and no website behind it.
 *
 * The list is read from D1 on every request and each entry held against its
 * stored link (`content.ts`), and the answer is never stored (`no-store`), so
 * a removed link is gone at the next load.
 * With the gallery off, or its switch unreadable (a D1 outage or delay, or the
 * tables missing), the root answers as it always has (null here, the caller's
 * 404): nothing changes on a domain until its switch is read as on.
 */

import type { GallerySettings } from '@bifrost/shared';
import type { Context } from 'hono';
import { normalizePath } from '../kv/lookup';
import type { AppEnv } from '../types';
import { withinTime } from '../utils/time-limit';
import { checkedContent } from './content';
import { servedSite } from './domains';
import { isBeforeMigration, logGalleryFailure } from './log';
import type { GalleryContent } from './model';
import { renderGalleryPage } from './page';
import { type GalleryRow, readGallerySettings, readListedRows } from './store';

/** Longest a root waits for its switch: past it the answer is the usual 404. */
const SWITCH_READ_LIMIT_MS = 1_000;
/** Longest a page waits for its list: past it the visitor goes to the website. */
const LIST_READ_LIMIT_MS = 3_000;

/** The answer, and whether it is the page (a view) or a redirect to the site's website. */
export interface GalleryAnswer {
  response: Response;
  shown: boolean;
}

/** A temporary redirect to the site's website, never stored. */
function toWebsite(url: string): GalleryAnswer {
  return {
    response: new Response(null, {
      status: 302,
      headers: { Location: url, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
    }),
    shown: false,
  };
}

/**
 * The gallery's answer to a request no route matched, or null when there is
 * none: not a gallery domain, not a read of the root, or not switched on. A
 * stored root link that cannot be read never gets here: the lookup ends in the
 * caller's 404, so the page never covers a link that may be enabled.
 */
export async function serveGallery(
  c: Context<AppEnv>,
  domain: string,
  requestPath: string,
): Promise<GalleryAnswer | null> {
  const { method } = c.req;
  if (method !== 'GET' && method !== 'HEAD') return null;
  const site = servedSite(c.env, domain);
  if (!site || normalizePath(requestPath) !== '/') return null;
  const website = site.website.url;

  // The switch alone first: a domain whose gallery is off costs one short read
  let settings: GallerySettings | undefined;
  try {
    const stored = await withinTime(SWITCH_READ_LIMIT_MS, () =>
      readGallerySettings(c.env.DB, [domain]),
    );
    settings = stored.get(domain);
  } catch (error) {
    // Deployed before its migration: nothing to report on every request
    if (!isBeforeMigration(error)) logGalleryFailure('gallery-settings-unread', domain, error);
    return null;
  }
  if (!settings?.enabled) return null;

  let rows: GalleryRow[];
  try {
    rows = await withinTime(LIST_READ_LIMIT_MS, () => readListedRows(c.env.DB, domain));
  } catch (error) {
    logGalleryFailure('gallery-read-failed', domain, error);
    return toWebsite(website);
  }
  let content: GalleryContent;
  try {
    content = await checkedContent(c.env, domain, rows);
  } catch (error) {
    logGalleryFailure('gallery-check-failed', domain, error);
    return toWebsite(website);
  }
  if (content.shown === 0) return toWebsite(website);

  const { html, headers } = await renderGalleryPage({
    domain,
    site,
    content,
    indexable: settings.indexable,
  });
  return {
    response: new Response(method === 'HEAD' ? null : html, { status: 200, headers }),
    shown: true,
  };
}
