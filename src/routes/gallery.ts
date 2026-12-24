/**
 * Link galleries over the Admin API, mounted at /api/gallery inside adminRoutes, so it
 * inherits the host restriction and the admin key check.
 *
 * - `GET /api/gallery`            what each gallery is set to and would show
 * - `GET /api/gallery/preview`    the page of one domain, for the dashboard
 * - `PUT /api/gallery/settings`   the per-domain switches
 *
 * Which links a page lists is set on the links themselves (`showInGallery`
 * and the other gallery fields of /api/routes).
 */

import {
  GALLERY_ERRORS,
  GALLERY_SETTINGS_OFF,
  type GallerySettings,
  type GallerySite,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { recordAuditLog } from '../db/analytics';
import { checkedContent } from '../gallery/content';
import { servedDomains, servedSite } from '../gallery/domains';
import { isBeforeMigration, logGallery } from '../gallery/log';
import { contentLinks } from '../gallery/model';
import { renderGalleryPage } from '../gallery/page';
import { SAMPLE_CONTENT } from '../gallery/samples';
import {
  countListed,
  countWaiting,
  readGallerySettings,
  readListedRows,
  writeGallerySettings,
} from '../gallery/store';
import { getRouteByNormalizedPath } from '../kv/routes';
import type { AppEnv } from '../types';
import { errorName } from '../utils/error-name';
import { knownRequest, refuseUnknownFields } from '../utils/known-fields';
import { writeBodyLimit } from '../utils/write-body-limit';
import {
  getActorInfo,
  getDomainFromRequest,
  getRequiredDomainFromRequest,
} from './request-context';

/** A 400 in the shape of the route endpoints' refusals. */
const invalid = (message: string) =>
  new HTTPException(400, {
    message,
    res: Response.json({ success: false, error: message }, { status: 400 }),
  });

export const galleryRoutes = new Hono<AppEnv>();

/**
 * A list that cannot be read or written: a fixed text, never the database's own, which
 * quotes the statement.
 */
galleryRoutes.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse();
  const isUnready = isBeforeMigration(error);
  if (!isUnready) logGallery('error', 'gallery-request-failed', { error: errorName(error) });
  return c.json(
    {
      success: false,
      error: isUnready
        ? 'The database is not ready for galleries yet: apply migration 0014 (drizzle/0014_link_galleries.sql) first.'
        : 'The database gave no answer, so whether anything was changed is not known. Load the page again.',
    },
    503,
  );
});

/** The gallery domain a request names, and its site. */
function requireGallery(c: Context<AppEnv>): { domain: string; site: GallerySite } {
  const result = getRequiredDomainFromRequest(c);
  if (!result.valid) throw invalid(result.error);
  const site = servedSite(c.env, result.domain);
  if (!site) throw invalid(GALLERY_ERRORS.domain);
  return { domain: result.domain, site };
}

/** What one gallery is set to, the links its page shows in order, and what it leaves out. */
async function describeGallery(c: Context<AppEnv>, domain: string) {
  const [rows, listed, waiting, root] = await Promise.all([
    readListedRows(c.env.DB, domain),
    countListed(c.env.DB, domain),
    countWaiting(c.env.DB, domain),
    getRouteByNormalizedPath(c.env.ROUTES, domain, '/'),
  ]);
  const content = await checkedContent(c.env, domain, rows);
  return {
    domain,
    // A link at / that is enabled, or that cannot be read, answers the root
    rootLinkEnabled:
      root.status === 'invalid' || (root.status === 'ok' && root.value.enabled !== false),
    links: contentLinks(content),
    // Against the full count: no limit of a read or a page goes unsaid
    omitted: waiting + Math.max(0, listed - content.shown - content.pending),
    pending: content.pending,
  };
}

/** Every gallery, or the one `?domain` (or X-Domain) names. */
galleryRoutes.get('/', async c => {
  const named = getDomainFromRequest(c);
  if (!named.valid) throw invalid(named.error);
  const domains = named.domain ? [requireGallery(c).domain] : servedDomains(c.env);
  const [settings, galleries] = await Promise.all([
    readGallerySettings(c.env.DB, domains),
    Promise.all(domains.map(domain => describeGallery(c, domain))),
  ]);
  return c.json({
    success: true,
    data: {
      galleries: galleries.map(gallery => ({
        ...gallery,
        settings: settings.get(gallery.domain) ?? { ...GALLERY_SETTINGS_OFF },
      })),
    },
  });
});

/**
 * The page a domain would serve, switched on or not, drawn by the same
 * renderer from the same rows. While nothing is marked it shows samples,
 * which the page itself says. JSON, not a page of its own: the dashboard
 * shows it in a sandboxed frame.
 */
galleryRoutes.get('/preview', async c => {
  const { domain, site } = requireGallery(c);
  const [settings, rows] = await Promise.all([
    readGallerySettings(c.env.DB, [domain]),
    readListedRows(c.env.DB, domain),
  ]);
  const listed = await checkedContent(c.env, domain, rows);
  const sample = listed.shown === 0;
  const { html } = await renderGalleryPage({
    domain,
    site,
    content: sample ? SAMPLE_CONTENT : listed,
    indexable: settings.get(domain)?.indexable ?? false,
    sample,
  });
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex');
  return c.json({ success: true, data: { domain, html, sample } });
});

/** The switches a change may name. */
const SWITCHES = { enabled: z.boolean().optional(), indexable: z.boolean().optional() };
const SettingsChangeSchema = z
  .strictObject(SWITCHES)
  .refine(changes => Object.values(changes).some(value => value !== undefined), {
    message: 'Name at least one of enabled and indexable',
  });

const settingsBodyLimit = writeBodyLimit(1024, 'gallery switches');

/** The switches put a public page live. A field left out keeps its value. */
galleryRoutes.put('/settings', knownRequest(['domain']), settingsBodyLimit, async c => {
  const body = await c.req.json<unknown>().catch(() => {
    throw invalid('Invalid JSON body');
  });
  refuseUnknownFields(body, SWITCHES);
  const { domain } = requireGallery(c);
  const parsed = SettingsChangeSchema.safeParse(body);
  if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? 'Validation failed');
  const { enabled, indexable } = parsed.data;
  const changes: Partial<GallerySettings> = {
    ...(enabled !== undefined && { enabled }),
    ...(indexable !== undefined && { indexable }),
  };
  const actor = getActorInfo(c);
  await writeGallerySettings(c.env.DB, domain, changes, actor.login);
  // Stored: from here on it is recorded, read back or not
  let stored: GallerySettings | undefined;
  let unread: unknown;
  try {
    stored = (await readGallerySettings(c.env.DB, [domain])).get(domain);
  } catch (error) {
    unread = error;
  }
  try {
    c.executionCtx.waitUntil(
      recordAuditLog(c.env.DB, {
        domain,
        action: 'gallery_settings_update',
        actorLogin: actor.login,
        actorName: actor.name,
        path: '/',
        details: JSON.stringify({ changes, after: stored }),
        ipAddress: c.req.header('CF-Connecting-IP') || null,
      }),
    );
  } catch {
    // executionCtx not available (tests): skip audit logging
  }
  if (!stored) throw unread;
  return c.json({ success: true, data: stored });
});
