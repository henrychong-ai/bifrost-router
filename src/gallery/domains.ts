/**
 * The domains this deployment serves a gallery on: the ones the operator named
 * (`GALLERY_SITES`), without those the Worker knows to answer otherwise. A
 * domain whose unmatched requests go to a website, and the Admin API's own host,
 * never have a gallery, whatever the configuration says.
 */

import { type GallerySite, gallerySite, galleryDomains as namedDomains } from '@bifrost/shared';
import type { Bindings } from '../types';
import { DOMAIN_SERVICE_FALLBACK } from '../types';

type GalleryDomainEnv = Pick<Bindings, 'ADMIN_API_DOMAIN'>;

/** Whether something else answers at the root of `domain`. */
const isTaken = (env: GalleryDomainEnv, domain: string): boolean =>
  domain === env.ADMIN_API_DOMAIN || Object.hasOwn(DOMAIN_SERVICE_FALLBACK, domain);

/** The site of a domain that can have a gallery here, or null. */
export const servedSite = (env: GalleryDomainEnv, domain: string): GallerySite | null =>
  isTaken(env, domain) ? null : gallerySite(domain);

/** Every domain that can have a gallery here. */
export const servedDomains = (env: GalleryDomainEnv): string[] =>
  namedDomains().filter(domain => !isTaken(env, domain));
