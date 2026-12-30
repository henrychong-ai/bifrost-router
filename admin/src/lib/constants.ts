import { objectKeySegments, ownEntry } from '@bifrost/shared';

export const DEFAULT_PAGE_SIZE = 50;
export const PAGE_SIZE_OPTIONS = [50, 100, 250] as const;
export const PAGE_SIZE_STORAGE_KEY = 'bifrost-page-size';

export function getPersistedPageSize(): number {
  try {
    const stored = localStorage.getItem(PAGE_SIZE_STORAGE_KEY);
    if (stored) {
      const num = Number(stored);
      if ((PAGE_SIZE_OPTIONS as readonly number[]).includes(num)) return num;
    }
  } catch {
    // localStorage not available
  }
  return DEFAULT_PAGE_SIZE;
}

export function persistPageSize(size: number): void {
  try {
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size));
  } catch {
    // localStorage not available
  }
}

/**
 * Maps R2 bucket names to their Cloudflare custom domain: a copy, with one
 * domain for each bucket, of the map of this name in shared/src/types.ts.
 * List each origin in the dashboard container's R2_PREVIEW_ORIGINS too, or the
 * CSP blocks PDF previews from it (admin/scripts/render-nginx-conf.sh).
 */
export const R2_BUCKET_CUSTOM_DOMAINS: Record<string, string> = {
  // Configure with your R2 custom domain URLs.
  // Example: files: 'files.example.com',
};

/**
 * Build the public URL for an R2 object on its bucket's custom domain. Returns
 * null if the bucket has no custom domain, or if the key cannot be addressed
 * in a URL (a leading slash, an empty segment or a `.` or `..` segment, which
 * would open another object): the same rule as the API calls,
 * `objectKeySegments` (`@bifrost/shared`).
 */
export function getR2ObjectUrl(bucket: string, key: string): string | null {
  // Own entries only: a bucket name such as `constructor` has no custom domain
  // (a plain read built the address from the `Object` function's source text)
  const domain = ownEntry(R2_BUCKET_CUSTOM_DOMAINS, bucket);
  if (!domain) return null;
  try {
    return `https://${domain}/${objectKeySegments(key)}`;
  } catch {
    return null;
  }
}

// -----------------------------------------------------------------------------
// First-visit welcome (v1.30.0)
// -----------------------------------------------------------------------------

export const WELCOME_SEEN_STORAGE_KEY = 'bifrost-welcome-seen-v1';

export function getWelcomeSeen(): boolean {
  try {
    if (localStorage.getItem(WELCOME_SEEN_STORAGE_KEY) !== null) return true;
    // Probe writeability: if persisting "seen" later would fail (quota,
    // some private-browsing modes), report seen now — the dialog must never
    // reappear on every visit because its flag cannot stick.
    const probe = `${WELCOME_SEEN_STORAGE_KEY}-probe`;
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return false;
  } catch {
    // localStorage unavailable → treat as seen (never-nag over always-show).
    return true;
  }
}

export function persistWelcomeSeen(): void {
  try {
    localStorage.setItem(WELCOME_SEEN_STORAGE_KEY, new Date().toISOString());
  } catch {
    // localStorage not available
  }
}
