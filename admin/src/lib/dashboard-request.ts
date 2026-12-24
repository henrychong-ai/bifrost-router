/**
 * The dashboard's own API requests (v1.39.0).
 *
 * The dashboard holds no admin key: it calls its own origin, and the server in
 * front of it (nginx in the containers, the Vite dev server under `pnpm dev`)
 * adds `X-Admin-Key` and forwards the call to the Worker. Because that server
 * adds the key to whatever it forwards, it forwards only the dashboard's own
 * requests, never one a page on another site makes a visitor's browser send
 * (a plain `text/plain` or form POST needs no CORS preflight). Every API call
 * the dashboard makes carries {@link DASHBOARD_REQUEST_HEADER}; a page on
 * another origin cannot set a custom header without a preflight, and the
 * preflight lacks it too. The same rule is written twice, here for the dev
 * server and as maps in `admin/nginx.conf.template`;
 * `scripts/check-dashboard-security.test.mjs` keeps the header name in step.
 */

/** The header every dashboard API call sends, and its one accepted value. */
export const DASHBOARD_REQUEST_HEADER = 'X-Bifrost-Dashboard';
export const DASHBOARD_REQUEST_VALUE = '1';

/** Why a request to the key-adding proxy is refused. */
export type CrossSiteRefusal = 'header' | 'site' | 'origin';

/** The request headers the check reads, as Node lower-cases them. */
export interface DashboardRequestHeaders {
  [name: string]: string | string[] | undefined;
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(', ') : value;
}

/**
 * Null when the request is the dashboard's own, else why not: the dashboard
 * header missing or not `1`; a `Sec-Fetch-Site` other than `same-origin` (a
 * browser that sends none passes this check); or an `Origin` whose host is
 * not this request's `Host` (no `Origin` passes). The same three checks, in
 * the same order, as nginx's `$bifrost_api_refused`.
 */
export function crossSiteRefusal(headers: DashboardRequestHeaders): CrossSiteRefusal | null {
  if (single(headers[DASHBOARD_REQUEST_HEADER.toLowerCase()]) !== DASHBOARD_REQUEST_VALUE) {
    return 'header';
  }
  const site = single(headers['sec-fetch-site']);
  if (site !== undefined && site !== '' && site !== 'same-origin') return 'site';
  return foreignOrigin(headers) ? 'origin' : null;
}

/**
 * Whether the request names an `Origin` whose host is not this request's
 * `Host` (no `Origin` passes), as nginx's `$bifrost_api_csrf_origin`.
 */
function foreignOrigin(headers: DashboardRequestHeaders): boolean {
  const origin = single(headers['origin']);
  if (origin === undefined || origin === '') return false;
  const host = single(headers['host']) ?? '';
  const match = /^https?:\/\/([^/\s]+)$/i.exec(origin);
  return !match || host === '' || match[1]?.toLowerCase() !== host.toLowerCase();
}

/**
 * A request the media rule judges (v1.49.0): its query has a parameter named
 * `media`, in any letter case. The same expression as nginx's
 * `$bifrost_media_request` map (`dashboard-request.test.ts` compares them).
 */
export const MEDIA_REQUEST_TARGET = /^[^?]*\?(?:[^&]*&)*media(?:[=&]|$)/i;

/**
 * The one target the media rule admits: the storage download of a
 * bucket-shaped name whose whole query is one `media=<token>`. The same
 * expression as nginx's `$bifrost_media_uri_ok` map; the image maker checks
 * an issued address against it too.
 */
export const MEDIA_ADDRESS_TARGET =
  /^\/api\/storage\/[a-z0-9-]+\/objects\/[^?]+\?media=[A-Za-z0-9._-]{1,512}$/;

/**
 * Whether a request with `media` passes the media rule (v1.49.0, the one
 * exception to the dashboard header, as in admin/nginx.conf.template): a GET
 * or HEAD of {@link MEDIA_ADDRESS_TARGET}, loaded by the browser as a video
 * from the dashboard's own origin (`Sec-Fetch-Dest: video`,
 * `Sec-Fetch-Site: same-origin`), naming no other Origin. nginx compares the
 * two fetch-metadata values without regard to case and this compares them
 * exactly, so this is never wider; the Worker compares them exactly too.
 */
export function isMediaAddressLoad(
  method: string,
  rawTarget: string,
  headers: DashboardRequestHeaders,
): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  if (!MEDIA_ADDRESS_TARGET.test(rawTarget)) return false;
  if (single(headers['sec-fetch-dest']) !== 'video') return false;
  if (single(headers['sec-fetch-site']) !== 'same-origin') return false;
  return !foreignOrigin(headers);
}

/**
 * nginx's path hygiene for the key-adding proxy (`$bifrost_api_path_refused`,
 * the same two expressions, compared by `dashboard-request.test.ts`): a raw
 * path holding an encoded slash, dot or backslash, or `//`, is refused; and
 * the whole raw target must be `/api/` followed only by RFC 3986 path and
 * query characters, which refuses a raw `#` (a URL parser ends the path there
 * and forwards only what comes before it), a backslash and anything a
 * browser would have encoded.
 */
export const API_PATH_REFUSED_TARGET = /^[^?]*(?:%2f|%2e|%5c|\/\/)/i;
export const API_PATH_ALLOWED_TARGET =
  /^\/api\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*(?:\?[A-Za-z0-9._~!$&'()*+,;=:@%/?-]*)?$/;

/**
 * A raw path with a `.` or `..` segment (an encoded one is refused above).
 * nginx chooses its location by the merged path, so `/api/../x` never reaches
 * its key-adding proxy. The dev proxy is chosen by the raw one and merges it
 * when it forwards, so it would send the key along to `/x`. No request of the
 * dashboard has such a segment: a browser resolves them before it sends.
 */
export const DOT_SEGMENT_TARGET = /^[^?]*\/\.\.?(?:[/?]|$)/;

/**
 * Whether the key-adding proxy refuses this raw /api target with 400
 * `BAD_API_PATH`: what nginx refuses, and a dot segment.
 */
export function apiPathRefused(rawTarget: string): boolean {
  return (
    API_PATH_REFUSED_TARGET.test(rawTarget) ||
    !API_PATH_ALLOWED_TARGET.test(rawTarget) ||
    DOT_SEGMENT_TARGET.test(rawTarget)
  );
}

/** The body of a refused path, as nginx answers it (400). */
export const BAD_API_PATH_BODY = JSON.stringify({
  success: false,
  error: 'BAD_API_PATH',
  message:
    'The API path must start with /api/ and hold only URL path and query characters, no encoded slash, dot or backslash, and no empty segment.',
});

/**
 * The refusal for a request to the key-adding proxy, or null to forward it,
 * in nginx's order: the path hygiene first (`path`, 400), before any
 * exception, so a raw target the media expressions would admit but the dev
 * proxy would forward differently (a raw `#`, after which a URL parser drops
 * the query) is refused; then a request with a `media` parameter is judged by
 * the media rule alone (v1.49.0, as nginx's `$bifrost_api_refused`), the
 * dashboard header notwithstanding; any other by {@link crossSiteRefusal}.
 */
export function apiRequestRefusal(
  method: string,
  rawTarget: string,
  headers: DashboardRequestHeaders,
): CrossSiteRefusal | 'media' | 'path' | null {
  if (apiPathRefused(rawTarget)) return 'path';
  if (MEDIA_REQUEST_TARGET.test(rawTarget)) {
    return isMediaAddressLoad(method, rawTarget, headers) ? null : 'media';
  }
  return crossSiteRefusal(headers);
}

/** The body of a refused request, as nginx answers it. */
export const CROSS_SITE_REFUSAL_BODY = JSON.stringify({
  success: false,
  error: 'CROSS_SITE_REQUEST',
  message: 'The dashboard API answers only the dashboard itself.',
});
