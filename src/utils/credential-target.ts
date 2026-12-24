/**
 * The credential-named parameters of a route's target: what the route-write
 * guard asks about (`src/routes/admin.ts`), and what keeps a link off its
 * gallery page, acknowledged or not (`src/gallery/store.ts`).
 */

import { findCredentialParams } from './unified-traffic';

/**
 * ⚠️ The WHATWG URL parser STRIPS tab, LF and CR from anywhere in a URL, so a
 * target whose query reads `to<TAB>ken=LIVE` scans clean and then SERVES
 * `?token=LIVE`. The schema now refuses control characters outright, but the
 * guard must not depend on that alone — a stored route predating this release,
 * or any future caller bypassing the schema, would slip through. So the scan
 * runs on the target with those three characters removed, and for a URL target
 * it ALSO scans what the parser actually produced, taking the union.
 */
const URL_STRIPPED_CHARACTERS = /[\t\n\r]/g;

export function credentialTargetParameters(route: {
  type?: string | undefined;
  target?: string | undefined;
  enabled?: boolean | undefined;
}): string[] {
  if (route.enabled === false) return [];
  if (route.type === 'r2') return [];
  if (!route.target) return [];

  const names = new Set(findCredentialParams(route.target.replace(URL_STRIPPED_CHARACTERS, '')));

  // What the redirect/proxy handler will actually emit, as the parser sees it.
  try {
    const parsed = new URL(route.target);
    for (const name of findCredentialParams(`${parsed.search}${parsed.hash}`)) names.add(name);
  } catch {
    // Not an absolute URL (a relative target, or an R2-shaped one on a
    // mistyped type) — the raw scan above is the whole answer.
  }

  return [...names];
}
