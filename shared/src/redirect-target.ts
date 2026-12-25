/**
 * What a redirect may lead to: a web page, a new e-mail or a call. Any other
 * scheme can start a program on the visitor's device.
 */
const REDIRECT_SCHEMES: ReadonlySet<string> = new Set(['https:', 'http:', 'mailto:', 'tel:']);

/**
 * A web address written in full, up to the first character of its host. The URL
 * parser also takes `https:example.com` and `https:/example.com`, which a browser
 * reads as a path of the page they stand on.
 */
const FULL_WEB_ADDRESS = /^https?:\/\/[^/\\?#\s]/i;

/** The refusal of a redirect target {@link redirectTargetUrl} does not take. */
export const REDIRECT_TARGET_MESSAGE =
  'A redirect target must be a full address that begins with https://, http://, mailto: or tel:.';

/**
 * The address a redirect with this target may lead to, or null: it is no full
 * address, or has another scheme. One rule for the Worker, which writes and
 * follows the routes, and the dashboard, which links to the `href` of the answer,
 * not to the stored text.
 */
export function redirectTargetUrl(target: string): URL | null {
  try {
    const url = new URL(target);
    if (!REDIRECT_SCHEMES.has(url.protocol)) return null;
    const isWeb = url.protocol === 'https:' || url.protocol === 'http:';
    return isWeb && !FULL_WEB_ADDRESS.test(target) ? null : url;
  } catch {
    return null;
  }
}
