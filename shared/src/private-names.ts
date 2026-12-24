/**
 * Host names only a private network answers: a single label (`printer`,
 * resolved through a browser's search domains) or one of these suffixes. Used
 * for what a link preview hands to the dashboard's browser (`og-parser.ts` in
 * the Worker) and for what a link gallery may list. Names
 * are not resolved, and addresses are the outbound host policy's work
 * (`src/utils/host-policy.ts`).
 */
const PRIVATE_NAME_SUFFIXES = [
  '.ts.net',
  '.lan',
  '.home.arpa',
  '.corp',
  // RFC 6762 Appendix G names in common private use
  '.home',
  '.intranet',
  '.private',
  '.localdomain',
] as const;

/** Whether `hostname` (a URL's `hostname`) is a name only a private network answers. */
export function isPrivateNetworkName(hostname: string): boolean {
  if (hostname.startsWith('[')) return false;
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return !host.includes('.') || PRIVATE_NAME_SUFFIXES.some(suffix => `.${host}`.endsWith(suffix));
}
