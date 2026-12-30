import { linkAddress } from '@bifrost/shared';
import { findRoutesByR2Target } from '../kv/routes';
import {
  type Bindings,
  CLOUDFLARE_ZONE_IDS,
  getR2CustomDomainUrls,
  getZoneIdForDomain,
} from '../types';
import { guard, isRecord, readResponseJson } from './boundary';
import { errorName } from './error-name';

/**
 * Result of a cache purge operation.
 */
export interface PurgeCacheResult {
  /** Number of cache entries successfully purged */
  purged: number;
  /** Number of cache entries that failed to purge */
  failed: number;
  /** URLs that were targeted for purging */
  urls: string[];
}

/** The result of an object purge ({@link purgeR2CacheForObject}). */
export interface ObjectPurgeResult extends PurgeCacheResult {
  /**
   * Whether every route serving the object was found (v1.38.0). `false` when
   * the KV route listing failed: the URLs known without it (the bucket's
   * custom-domain URLs) were still purged, but a route's own URL may still
   * serve the old bytes until its max-age.
   */
  routeDiscoveryComplete: boolean;
}

/** The fixed log line of a purge whose route discovery failed (v1.38.0). */
export const ROUTE_DISCOVERY_INCOMPLETE = 'route discovery incomplete';

/**
 * Purge Cloudflare CDN cache globally for all URLs serving a specific R2 object.
 *
 * Uses the Zone Cache Purge API (POST /zones/{zone_id}/purge_cache) which purges
 * all edge PoPs worldwide — unlike Workers Cache API cache.delete() which only
 * purges the single PoP where the Worker runs.
 *
 * Collects URLs from two sources:
 * 1. Bifrost KV routes pointing to this R2 object (e.g., https://links.example.com/report)
 * 2. R2 custom domain URLs for the bucket (e.g., https://files.example.com/report.pdf)
 *
 * Groups URLs by zone ID and batches in groups of 30 (CF API limit).
 * Gracefully degrades: returns URLs but purged=0 if no API token.
 */
export async function purgeR2CacheForObject(
  kv: KVNamespace,
  bucket: string,
  key: string,
  cfApiToken?: string,
  /**
   * The routes serving the object, when the caller has already listed them
   * (v1.48.0: a storage write's preview-image check lists them before the
   * write): no second scan of the route namespace in the same invocation
   */
  servingRoutes?: ReadonlyArray<{ domain: string; path: string }>,
): Promise<ObjectPurgeResult> {
  // Step 1: Collect all URLs that need purging
  const urlsWithZones: { url: string; zoneId: string }[] = [];
  const skippedUrls: string[] = [];

  // 1a. Bifrost KV route URLs.
  //
  // Two paths are unusable and must never enter the batch. A WILDCARD path
  // purges nothing — Cloudflare's purge-by-URL does not expand `*`. (Purge by
  // prefix is offered on every plan, rate-limited, but is not used: whether it
  // evicts entries this Worker wrote with the Cache API is unverified; see
  // TODO.md.) A path with a raw space (or any
  // character the request URL percent-encodes) is rejected by the API, and the
  // rejection fails the WHOLE 30-URL batch — taking the correctly-encoded
  // custom-domain URLs down with it. So: encode the path, and drop
  // wildcard routes with a warning rather than poisoning the batch.
  //
  // A failed route listing must not cost the URLs that need no KV (v1.38.0):
  // the custom-domain URLs are still purged, and the result says that the
  // route discovery was incomplete instead of skipping every purge.
  let routes: ReadonlyArray<{ domain: string; path: string }> = servingRoutes ?? [];
  let routeDiscoveryComplete = true;
  if (!servingRoutes) {
    try {
      // Only routes that SERVE the object: a route that shows it as its
      // link-preview image (v1.48.0) serves another file at its URL
      routes = (await findRoutesByR2Target(kv, bucket, key)).filter(
        route => route.usage === 'file',
      );
    } catch (error) {
      routeDiscoveryComplete = false;
      console.error(
        JSON.stringify({
          level: 'error',
          message: ROUTE_DISCOVERY_INCOMPLETE,
          // The bucket, never the object key (v1.47.0)
          bucket,
          errorName: errorName(error),
        }),
      );
    }
  }
  for (const route of routes) {
    if (route.path.includes('*')) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          message: 'purge not possible for wildcard route — cached sub-paths expire via TTL',
          domain: route.domain,
          path: route.path,
        }),
      );
      continue;
    }
    const urls = cachedUrls(route.domain, route.path);
    const zoneId = getZoneIdForDomain(route.domain);
    if (zoneId) {
      urlsWithZones.push(...urls.map(url => ({ url, zoneId })));
    } else {
      skippedUrls.push(...urls);
    }
  }

  // 1b. R2 custom domain URLs (key is encoded as URL path)
  const customDomainUrls = getR2CustomDomainUrls(bucket, key);
  urlsWithZones.push(...customDomainUrls);

  if (skippedUrls.length > 0) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'Skipped cache purge for domains without zone ID',
        // A count, never the URLs: they repeat the object key (v1.47.0)
        urlCount: skippedUrls.length,
      }),
    );
  }

  const allUrls = [...urlsWithZones.map(u => u.url), ...skippedUrls];

  // Step 2: Purge via Zone Cache Purge API
  if (!cfApiToken || urlsWithZones.length === 0) {
    return { purged: 0, failed: 0, urls: allUrls, routeDiscoveryComplete };
  }

  const { purged, failed } = await purgeZoneCache(cfApiToken, urlsWithZones);
  return { purged, failed, urls: allUrls, routeDiscoveryComplete };
}

/**
 * Purge the edge cache for one route's own URL (r2 routes only).
 *
 * `purgeR2CacheForObject` purges by OBJECT — it finds every route pointing at a
 * key. This is the complement: the object is unchanged but the route→object
 * mapping is, so the route's own URL is the thing holding a stale body.
 *
 * ZONE purge only, deliberately: `caches.default.delete()` evicts a single colo
 * and would read as a global purge while leaving every other PoP stale. The
 * Workers cache entry is keyed on the URL, so a zone purge of that URL evicts
 * it too. Gracefully degrades to purged=0 with no token or no zone mapping,
 * mirroring `purgeR2CacheForObject`.
 */
export async function purgeRouteUrl(
  domain: string,
  path: string,
  cfApiToken?: string,
): Promise<PurgeCacheResult> {
  // Encoded as a browser does it. `normalizePath()` DECODES the path, but the cache entry lives
  // under the request URL, which is encoded — purging `/my report` would miss
  // `/my%20report` — and Cloudflare rejects a purge list containing a URL with
  // raw spaces or control characters, failing the whole batch.
  const urls = cachedUrls(domain, path);
  const zoneId = getZoneIdForDomain(domain);

  // Only worth warning about when SOME zones are configured and this one is
  // missing — that is a genuine gap. With the shipped empty configuration every
  // purge would otherwise warn on every mutation forever, which trains an
  // operator to ignore the line that matters.
  if (!zoneId && Object.keys(CLOUDFLARE_ZONE_IDS).length > 0) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'Skipped route cache purge for domain without zone ID',
        domain,
      }),
    );
  }

  if (!cfApiToken || !zoneId) {
    return { purged: 0, failed: 0, urls };
  }

  const { purged, failed } = await purgeZoneCache(
    cfApiToken,
    urls.map(url => ({ url, zoneId })),
  );
  return { purged, failed, urls };
}

/**
 * The addresses under which the Worker caches the file of a link (`c.req.url`,
 * src/handlers/r2.ts): as a browser asks for it, with a space or an accent encoded, and, where
 * that is another one, with signs such as `&` and `+` encoded too, as a gallery page may have written it.
 */
function cachedUrls(domain: string, path: string): string[] {
  const { href, origin, pathname } = new URL(linkAddress(domain, path));
  const encoded = pathname.replace(/[^\w.!~*'()%/-]/g, encodeURIComponent);
  return [...new Set([href, `${origin}${encoded}`])];
}

/**
 * Call Cloudflare Zone Cache Purge API for a batch of URLs.
 * Groups by zone ID and batches in groups of 30 (CF API limit per call).
 * Zones are purged in parallel; batches within a zone are sequential.
 * Returns counts of successfully purged and failed URLs.
 */
async function purgeZoneCache(
  cfApiToken: string,
  urlsWithZones: { url: string; zoneId: string }[],
): Promise<{ purged: number; failed: number }> {
  const byZone = new Map<string, string[]>();
  for (const { url, zoneId } of urlsWithZones) {
    const existing = byZone.get(zoneId) ?? [];
    existing.push(url);
    byZone.set(zoneId, existing);
  }

  const results = await Promise.all(
    [...byZone.entries()].map(([zoneId, urls]) => purgeZone(cfApiToken, zoneId, urls)),
  );

  return results.reduce(
    (acc, r) => ({ purged: acc.purged + r.purged, failed: acc.failed + r.failed }),
    { purged: 0, failed: 0 },
  );
}

/** How the key of the cache purges stands with Cloudflare ({@link checkPurgeKey}). */
export interface PurgeKeyCheck {
  /**
   * `refused`: Cloudflare turned it down for the `zones` named, because of the key or of
   * the zone id; `missing`: there is none; `unknown`: Cloudflare gave no usable answer
   * for those `zones`; `off`: nothing is to be purged here.
   */
  status: 'ok' | 'refused' | 'missing' | 'unknown' | 'off';
  /** The domains of `CLOUDFLARE_ZONE_IDS` that a `refused` or `unknown` is about. */
  zones?: string[];
}

/**
 * The address the check clears: no file or link belongs there. On a domain with a route
 * `/*` that route can answer it, and then its next request is fetched again.
 */
const PURGE_CHECK_PATH = '/.well-known/bifrost-purge-check';
const PURGE_CHECK_TIMEOUT_MS = 10_000;

/** Statuses that say nothing about the key: a timeout and a rate limit. */
const NOT_ABOUT_THE_KEY: ReadonlySet<number> = new Set([408, 429]);

/**
 * Cloudflare's codes that mean the key or the zone id. Cloudflare has no one list of them:
 * each has its source here. A code that is not here is no refusal, so a new one can only
 * leave the notice out, never show it wrongly.
 */
const REFUSAL_CODES: ReadonlySet<number> = new Set([
  // "Authentication error": the token lacks the permission, or the zone is not among its
  // zones (developers.cloudflare.com/d1/observability/debug-d1, "Error 10000")
  10_000,
  // No credentials that can be read (Wrangler's own AUTHENTICATION_ERROR_CODES)
  9106,
  // "Invalid access token" (the hint of certbot's Cloudflare plugin, certbot_dns_cloudflare).
  // Not 6003, "Invalid request headers": it does not say which header
  9109,
  // "No route for the URI": the zone id is none (Cloudflare's API reference, the errors of
  // /zones/{zone_id}/purge_cache)
  7003,
]);

/**
 * One zone's answer. A refusal is one in Cloudflare's own shape, `success: false` with one
 * of {@link REFUSAL_CODES}. Anything else that is no success, such as an outage or a page
 * of a gateway, says nothing about the key.
 */
async function checkPurgeKeyForZone(
  cfApiToken: string,
  domain: string,
  zoneId: string,
): Promise<'ok' | 'refused' | 'unknown'> {
  try {
    const response = await fetch(
      `https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfApiToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: [`https://${domain}${PURGE_CHECK_PATH}`] }),
        signal: AbortSignal.timeout(PURGE_CHECK_TIMEOUT_MS),
      },
    );
    if (response.status >= 500 || NOT_ABOUT_THE_KEY.has(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      return 'unknown';
    }
    const read = await readResponseJson(response, guard(isRecord));
    if (read.status !== 'ok') return 'unknown';
    const { success, errors } = read.value;
    if (success === true) return response.ok ? 'ok' : 'unknown';
    const isAboutTheKey =
      Array.isArray(errors) &&
      errors.some(
        error =>
          isRecord(error) && typeof error['code'] === 'number' && REFUSAL_CODES.has(error['code']),
      );
    return success === false && isAboutTheKey ? 'refused' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Whether the automatic purges can work. They run after the answer to a write, so a key
 * that Cloudflare refuses shows only in the log and in the audit rows, while visitors go
 * on getting old files. Each zone is asked, because a key can lack a single one, to clear
 * one address of its own ({@link PURGE_CHECK_PATH}).
 */
export async function checkPurgeKey(
  env: Pick<Bindings, 'CLOUDFLARE_API_TOKEN' | 'ENVIRONMENT'>,
): Promise<PurgeKeyCheck> {
  // Without a zone id no purge is ever sent, whatever the key; an empty one is none
  const configured = Object.entries(CLOUDFLARE_ZONE_IDS).filter(([, id]) => id);
  const zones = new Map(configured.map(([domain, id]) => [id, domain]));
  const token = env.CLOUDFLARE_API_TOKEN;
  if (zones.size === 0) return { status: 'off' };
  if (!token) return { status: env.ENVIRONMENT === 'development' ? 'off' : 'missing' };
  const answers = new Map(
    await Promise.all(
      [...zones].map(
        async ([zoneId, domain]) =>
          [zoneId, await checkPurgeKeyForZone(token, domain, zoneId)] as const,
      ),
    ),
  );
  for (const status of ['refused', 'unknown'] as const) {
    // Every domain of the zone, though it is asked once
    const named = configured
      .filter(([, id]) => answers.get(id) === status)
      .map(([domain]) => domain);
    if (named.length === 0) continue;
    if (status === 'refused') {
      console.error(
        JSON.stringify({ level: 'error', message: 'cache purge key refused', zones: named }),
      );
    }
    return { status, zones: named };
  }
  return { status: 'ok' };
}

/** Purge all URLs for a single zone, batched in groups of 30. */
async function purgeZone(
  cfApiToken: string,
  zoneId: string,
  urls: string[],
): Promise<{ purged: number; failed: number }> {
  let purged = 0;
  let failed = 0;
  for (let i = 0; i < urls.length; i += 30) {
    const batch = urls.slice(i, i + 30);
    let response: Response;
    try {
      response = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfApiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ files: batch }),
      });
    } catch (error) {
      // No answer: a failed batch like any other, so the other batches still go out
      failed += batch.length;
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'Zone cache purge failed',
          zoneId,
          errorName: errorName(error),
          urlCount: batch.length,
        }),
      );
      continue;
    }

    if (response.ok) {
      // CF API can return 200 with success: false in the body. The body is
      // read as unknown and validated (v1.38.0): anything but a JSON object
      // is unparseable
      const read = await readResponseJson(response, guard(isRecord));
      if (read.status === 'ok') {
        if (read.value['success'] === true) {
          purged += batch.length;
        } else {
          failed += batch.length;
          console.error(
            JSON.stringify({
              level: 'error',
              message: 'Zone cache purge returned success: false',
              zoneId,
              urlCount: batch.length,
            }),
          );
        }
      } else {
        // Failed to parse response body — treat as failure
        failed += batch.length;
        console.error(
          JSON.stringify({
            level: 'error',
            message: 'Zone cache purge returned unparseable response',
            zoneId,
            urlCount: batch.length,
          }),
        );
      }
    } else {
      failed += batch.length;
      console.error(
        JSON.stringify({
          level: 'error',
          message: 'Zone cache purge failed',
          zoneId,
          status: response.status,
          urlCount: batch.length,
        }),
      );
    }
  }
  return { purged, failed };
}
