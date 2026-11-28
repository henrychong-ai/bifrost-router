/**
 * Headers every answer served through a signed media address carries
 * (v1.49.0), beside the
 * object's own length, type and validators. A media element ignores all of
 * them; a browser that is made to open the address as a page does not run
 * it: `sandbox` gives the document no scripts, plugins or origin,
 * `attachment` turns a navigation into a download, and `nosniff` keeps the
 * declared film type. `private, no-store`: the answer is never cached. The
 * dashboard's nginx replaces the policy with its own always-enforced sandbox
 * policy for every /api answer and sets `attachment` itself too
 * (`admin/nginx.conf.template`), so these are the Worker's own defence.
 */
export const MEDIA_ADDRESS_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': 'sandbox',
  'Content-Disposition': 'attachment',
  'Cache-Control': 'private, no-store',
};
