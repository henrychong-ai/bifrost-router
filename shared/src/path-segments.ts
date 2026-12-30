/**
 * A route path or slug as the tail of an API URL path (v1.39.0): each
 * `/`-separated segment percent-encoded on its own, the slashes kept and any
 * leading ones dropped, for the Worker's `:path{.*}` and `:slug{.*}` routes,
 * which take the rest of the path and decode it. A route path always starts
 * with `/`, and the Worker adds it back, so dropping it loses nothing. Object
 * keys have their own rule, {@link objectKeySegments}, because a key's
 * leading slash is part of the key.
 *
 * One rule for the dashboard and the API client (the MCP server). A raw value
 * pasted into a URL is read as something else: `#` and `?` end the path, a
 * backslash becomes a slash, `%2e` decodes to a dot. A whole value through
 * `encodeURIComponent` hides its slashes as `%2F`, which the dashboard's
 * /api proxy refuses (nginx matches the decoded path but forwards the raw
 * one). A `.` or `..` segment cannot be sent at all, because every URL
 * parser resolves `.` and `..` (and `%2E` spellings of them) before the
 * request leaves, so it would address another value; that throws instead.
 */
export function pathSegments(value: string): string {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) === 0x2f) start += 1;
  return value
    .slice(start)
    .split('/')
    .map(segment => {
      if (segment === '.' || segment === '..') {
        throw new RangeError('A . or .. path segment cannot be sent in a URL');
      }
      return encodeURIComponent(segment);
    })
    .join('/');
}

/**
 * The short address of a link, as a QR code holds it: the one that opens the link stored
 * at `path` on `domain`. `path` is a stored one, which is in `normalizeRoutePath`'s form;
 * bring any other into it first. An ordinary path stands in the address as it is, so a
 * printed one stays the same. Encoded is only what would be read as something else: a
 * backslash (a slash), a space at the end (dropped), the slash before a `.` or `..` segment
 * (a step, also with encoded dots), and `%`, `?`, `#` and control characters (dropped),
 * which only links from before today's path rule have. The first slash has to stay, so a second one follows it there;
 * the Worker reads the two as one.
 *
 * It does not help a link at an address that the Worker answers itself, such as `/health`.
 */
export function linkAddress(domain: string, path: string): string {
  const spelled = path
    .replace(/[\\%?#\p{Cc}]/gu, encodeURIComponent)
    .replace(/ $/, '%20')
    .replace(/\/(?=\.\.?(?:\/|$))/g, (_slash, at: number) => (at === 0 ? '/%2F' : '%2F'));
  return `https://${domain}${spelled}`;
}

/** The message {@link objectKeySegments} throws with (no key in it). */
export const UNADDRESSABLE_OBJECT_KEY =
  'This object key cannot be addressed in a URL: it starts with a slash, or has an empty, . or .. segment';

/**
 * An R2 object key as the tail of an API or public URL path (v1.39.0), each
 * `/`-separated segment percent-encoded on its own, for the Worker's
 * `:key{.+}` routes and a bucket's custom domain.
 *
 * The key is sent exactly or not at all: a key that starts with `/`, has an
 * empty segment (`a//b`, a trailing `/`, the empty key) or a `.` or `..`
 * segment throws a `RangeError` ({@link UNADDRESSABLE_OBJECT_KEY}) instead of
 * being sent. Each would reach the server as another key: a leading slash
 * dropped (as {@link pathSegments} drops a route path's) makes `/report.pdf`
 * address `report.pdf`, `//` is refused by the dashboard's /api proxy and
 * merged by others, and URL parsers resolve dot segments before the request
 * leaves. The Worker refuses every such key too (`validateR2Key`), so none
 * can be acted on through the API; they can only predate it.
 */
export function objectKeySegments(key: string): string {
  return key
    .split('/')
    .map(segment => {
      if (segment === '' || segment === '.' || segment === '..') {
        throw new RangeError(UNADDRESSABLE_OBJECT_KEY);
      }
      return encodeURIComponent(segment);
    })
    .join('/');
}
