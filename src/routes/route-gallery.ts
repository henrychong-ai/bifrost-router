/**
 * The gallery's part in a route write: what refuses a mark, and what follows a write.
 */

import {
  GALLERY_DELAYED_NOTE,
  GALLERY_ERRORS,
  GALLERY_FULL_NOTE,
  type GalleryRuleInput,
  galleryRuleError,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { servedSite } from '../gallery/domains';
import {
  adminHosts,
  afterRouteWrite,
  galleryIsFull,
  type ListLater,
  workerBlock,
} from '../gallery/store';
import { normalizePath } from '../kv/lookup';
import type { AppEnv, KVRouteConfig } from '../types';

/**
 * Why `route` at `path` on `domain` may not ask to be listed, or null. Called
 * by a create, by seed on the entries it creates, and by an update or a move
 * whose patch asks for it (`patchAppliesGalleryRules`). An acknowledged credential-shaped target
 * is refused too: the acknowledgement was for a link one hands out, not for a
 * public list. Any other edit is never refused: a listed link that stops
 * being listable just leaves the page.
 */
export function galleryRefusal(
  c: Context<AppEnv>,
  domain: string,
  path: string,
  route: GalleryRuleInput,
): string | null {
  if (route.showInGallery !== true) return null;
  if (!servedSite(c.env, domain)) return GALLERY_ERRORS.domain;
  return (
    galleryRuleError(domain, normalizePath(path), route, adminHosts(c.env)) ?? workerBlock(route)
  );
}

/**
 * The refusal of a further mark on a full gallery, or null: only for a write
 * that marks the link, never for one that is marked already or for any other
 * edit.
 */
export async function galleryFullRefusal(
  c: Context<AppEnv>,
  domain: string,
  before: KVRouteConfig | null,
  after: GalleryRuleInput,
): Promise<string | null> {
  if (after.showInGallery !== true || before?.showInGallery === true) return null;
  return (await galleryIsFull(c.env, domain, 1)) ? GALLERY_ERRORS.full : null;
}

/** Keep `work` running when the caller has gone; without a context (tests) it just runs. */
function keepRunning(c: Context<AppEnv>, work: Promise<unknown>): void {
  try {
    c.executionCtx.waitUntil(work);
  } catch {
    // executionCtx not available
  }
}

/**
 * The gallery's part after a route write, called once everything else the
 * write needs (audit row, picture check, purge) is registered: it can wait
 * seconds for a slow list, and the caller may be gone by then. A removal that
 * could not be done before the write (`unlistLater`), and a marked link that
 * cannot be listed now, are tried once more in the background; the note for
 * the answer says so. A link that was on the page before gets no note for an
 * edit: the page takes its texts from the link itself. A link the full page
 * has no room for, such as a marked one that is switched on again, is saved
 * and says so: the gallery never stands in the way of a link.
 */
export async function settleGallery(
  c: Context<AppEnv>,
  domain: string,
  route: KVRouteConfig | null,
  options: { unlistLater?: ListLater; wasListed?: boolean } = {},
): Promise<{ galleryNote?: string }> {
  const { unlistLater = null, wasListed = false } = options;
  if (unlistLater) keepRunning(c, unlistLater());
  let listLater: ListLater = null;
  if (route) {
    const listing = afterRouteWrite(c.env, domain, route);
    keepRunning(c, listing);
    const { later, waits } = await listing;
    if (waits) return { galleryNote: GALLERY_FULL_NOTE };
    listLater = later;
    if (listLater) keepRunning(c, listLater());
  }
  return unlistLater || (listLater && !wasListed) ? { galleryNote: GALLERY_DELAYED_NOTE } : {};
}
