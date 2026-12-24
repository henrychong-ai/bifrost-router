import { EXAMPLE_GALLERY_SITE, GALLERY_SITES, type GallerySite } from '@bifrost/shared';
import { afterAll, beforeAll } from 'vitest';

/** Written to as an operator would write the file; the exported type is read-only. */
const sites = GALLERY_SITES as Record<string, GallerySite>;

/**
 * Name gallery domains for one test file, as an operator does (the shipped
 * configuration names none), each with the neutral example site, and restore
 * the configuration after it.
 */
export function useGalleries(...domains: string[]): void {
  const shipped = { ...sites };
  beforeAll(() => {
    for (const domain of domains) sites[domain] = { ...EXAMPLE_GALLERY_SITE, name: domain };
  });
  afterAll(() => {
    for (const domain of Object.keys(sites)) Reflect.deleteProperty(sites, domain);
    Object.assign(sites, shipped);
  });
}
