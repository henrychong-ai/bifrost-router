import {
  AUTOMATIC_CARD_DOMAINS,
  AUTOMATIC_PICTURE_DOMAINS,
  R2_BUCKET_CUSTOM_DOMAINS,
} from '@bifrost/shared';
import { afterAll, afterEach, beforeAll } from 'vitest';

/**
 * The operator configuration the dashboard's link-preview tests (v1.48.0)
 * run under. The template ships `R2_BUCKET_CUSTOM_DOMAINS` empty, so no
 * bucket may hold a preview image; a test file that needs one calls
 * {@link usePreviewBuckets}, which sets the map for the file (the shared
 * functions read the same object) and restores it afterwards.
 */
export const PREVIEW_CUSTOM_DOMAINS: Readonly<Record<string, string[]>> = {
  assets: ['assets.example.com'],
  files: ['files.example.com'],
};

/** Set the custom-domain map for one test file, and restore it after it. */
export function usePreviewBuckets(): void {
  let saved: Record<string, string[]> = {};
  beforeAll(() => {
    saved = structuredClone(R2_BUCKET_CUSTOM_DOMAINS);
    Object.assign(R2_BUCKET_CUSTOM_DOMAINS, structuredClone(PREVIEW_CUSTOM_DOMAINS));
  });
  afterAll(() => {
    for (const key of Object.keys(R2_BUCKET_CUSTOM_DOMAINS)) {
      Reflect.deleteProperty(R2_BUCKET_CUSTOM_DOMAINS, key);
    }
    Object.assign(R2_BUCKET_CUSTOM_DOMAINS, saved);
  });
}

/** Turn the automatic card on for a domain, as an operator does; off again after each test. */
export const useAutomaticCards = (): ((host: string) => void) =>
  useDomains(AUTOMATIC_CARD_DOMAINS as string[]);

/** Let cards on a domain show a picture of the file, as an operator does; not after each test. */
export const useAutomaticPictures = (): ((host: string) => void) =>
  useDomains(AUTOMATIC_PICTURE_DOMAINS as string[]);

/** A way to add to the operator's list `domains`, which is put back after each test. */
function useDomains(domains: string[]): (host: string) => void {
  const named = [...domains];
  afterEach(() => {
    domains.splice(0, domains.length, ...named);
  });
  return host => {
    domains.push(host);
  };
}
