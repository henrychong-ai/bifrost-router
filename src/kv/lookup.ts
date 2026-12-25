import { MAX_WILDCARD_DEPTH, normalizeRoutePath } from '@bifrost/shared';
import type { KVRouteConfig } from '../types';
import { routeKey } from './schema';
import { logInvalidServedRoute, readStoredRoute } from './stored-route';

/**
 * Normalize a path for consistent lookup
 *
 * Operations performed:
 * - Decodes URL-encoded characters
 * - Removes query string and hash
 * - Collapses multiple slashes
 * - Removes trailing slashes (except for root)
 * - Ensures path starts with /
 */
export function normalizePath(path: string): string {
  // One implementation, shared with the write schemas' key limit
  return normalizeRoutePath(path);
}

/**
 * The wildcard paths a normalised path is matched against, most specific first
 * Example: "/blog/post/123" → ["/blog/post/*", "/blog/*", "/*"]
 *
 * At most MAX_WILDCARD_DEPTH + 1, however long the path: the levels nearest the
 * root, the only ones a wildcard can be stored at.
 */
export function getWildcardCandidates(path: string): string[] {
  const candidates: string[] = [];
  let slash = path === '/' ? -1 : 0;
  while (slash !== -1 && candidates.length <= MAX_WILDCARD_DEPTH) {
    candidates.push(`${path.slice(0, slash)}/*`);
    slash = path.indexOf('/', slash + 1);
  }
  return candidates.toReversed();
}

/**
 * The outcome of a route lookup (v1.38.0): a route to serve, no route
 * (`missing`: the caller may fall back to a service binding), or `invalid`:
 * a stored record on the way that cannot be read, which the caller answers
 * with a 404 and nothing else, never a broader wildcard and never a fallback.
 * The route's `path` is that of the KV key that matched, where it is served (a
 * wildcard as it is stored), and what the handlers judge a request by; a record
 * written outside the API can hold another one.
 */
export type RouteLookup =
  { status: 'ok'; route: KVRouteConfig } | { status: 'missing' } | { status: 'invalid' };

/** The route with the path of its key; the same object when its record agrees. */
const atKeyPath = (route: KVRouteConfig, path: string): KVRouteConfig =>
  route.path === path ? route : { ...route, path };

/**
 * Look up the route a request path is served by
 *
 * @param kv - The unified KV namespace
 * @param domain - The domain to look up routes for
 * @param requestPath - The request path to match
 *
 * Matching priority:
 * 1. Exact match
 * 2. Longest wildcard prefix match
 * 3. Root wildcard (/*) if exists
 *
 * At most MAX_WILDCARD_DEPTH + 2 KV reads for any address: the exact key and
 * the candidates of {@link getWildcardCandidates}.
 *
 * A disabled route is skipped. Each record is read as text and validated
 * (readStoredRoute; a key over KV's 512-byte limit reads as absent, since no
 * route can be stored there). An invalid record met on the way STOPS the
 * lookup as `invalid` rather than falling through to a broader wildcard, and
 * only that record, the one the lookup selected, is logged: an unreadable
 * broader wildcard behind the route that serves the request is not.
 */
export async function lookupRoute(
  kv: KVNamespace,
  domain: string,
  requestPath: string,
): Promise<RouteLookup> {
  const path = normalizePath(requestPath);

  // 1. Try exact match first
  const exactKey = routeKey(domain, path);
  const exact = await readStoredRoute(kv, exactKey);
  if (exact.status === 'invalid') {
    // The domain and the candidate kind, never the key (v1.47.0): the exact
    // key is the visitor's normalised path
    logInvalidServedRoute(domain, 'exact');
    return { status: 'invalid' };
  }
  if (exact.status === 'ok' && exact.value.enabled !== false) {
    return { status: 'ok', route: atKeyPath(exact.value, path) };
  }

  // 2. Try wildcard matches (longest prefix wins)
  const wildcardPaths = getWildcardCandidates(path);

  // Candidate precedence is positional, not temporal. Load all fallbacks in
  // parallel, then inspect the results from most-specific to least-specific.
  // A deep root-wildcard hit or miss therefore pays one wildcard KV round trip
  // instead of one round trip per path segment.
  const wildcardRoutes = await Promise.all(
    wildcardPaths.map(async wildcardPath => ({
      wildcardPath,
      wildcard: await readStoredRoute(kv, routeKey(domain, wildcardPath)),
    })),
  );

  for (const { wildcardPath, wildcard } of wildcardRoutes) {
    // An invalid wildcard stops too, never yielding to a broader one
    if (wildcard.status === 'invalid') {
      logInvalidServedRoute(domain, 'wildcard');
      return { status: 'invalid' };
    }
    if (wildcard.status === 'ok' && wildcard.value.enabled !== false) {
      return { status: 'ok', route: atKeyPath(wildcard.value, wildcardPath) };
    }
  }

  // No match found
  return { status: 'missing' };
}

/**
 * The remainder of the RAW request path (`URL.pathname`, still
 * percent-encoded) after a wildcard route's base, for the handlers that append
 * it to a target: the redirect's `preservePath`, the proxy and the own-host
 * preview (v1.37.2). Example: `/blog/my-post` against `/blog/*` gives
 * `/my-post`.
 *
 * The raw path is walked segment by segment against the route's base segments
 * (empty segments skipped, as normalizePath collapses them): each raw base
 * segment is decoded once and must equal the base segment as the lookup
 * normalised it (case-insensitive). A raw base segment that decodes to a `/` or
 * `\` (`/docs%2Fv1/page` against `/docs/v1/*`), or a malformed escape in one,
 * aligns with nothing, so the answer is null (the caller answers 404). The rest
 * of the raw path, as written, is the remainder; `/` when nothing follows the
 * base. Slicing the raw path by the length of the normalised base cut into the
 * remainder whenever the two differed (`//blog/post`, `/%62log/post`).
 */
export function rawWildcardRemainder(rawPath: string, routePath: string): string | null {
  if (!routePath.endsWith('/*')) return null;
  const baseSegments = routePath.slice(0, -2).split('/').filter(Boolean);
  const parts = rawPath.split('/');
  let cut = 1;
  let matched = 0;
  while (matched < baseSegments.length) {
    if (cut >= parts.length) return null;
    const part = parts[cut] ?? '';
    cut += 1;
    if (part === '') continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (decoded.includes('/') || decoded.includes('\\')) return null;
    if (decoded.toLowerCase() !== baseSegments[matched]) return null;
    matched += 1;
  }
  return `/${parts.slice(cut).join('/')}`;
}
