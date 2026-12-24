/**
 * The gallery's part in a route write: what refuses a mark, and what follows a write.
 */

import {
  GALLERY_DELAYED_NOTE,
  GALLERY_ERRORS,
  GALLERY_FULL_NOTE,
  GALLERY_IGNORED_NOTE,
  GALLERY_MARK_OFF_NOTE,
  GALLERY_UNREADY_NOTE,
  type GalleryRuleInput,
  galleryRuleError,
  isRecord,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { servedSite } from '../gallery/domains';
import {
  adminHosts,
  afterRouteWrite,
  buildsOnOldCopy,
  galleryIsFull,
  type ListLater,
  listableEntry,
  workerBlock,
} from '../gallery/store';
import { normalizePath } from '../kv/lookup';
import { ROUTE_COPY_TOO_OLD_MESSAGE, RouteSourceChangedError } from '../kv/routes';
import type { AppEnv, KVRouteConfig } from '../types';

/**
 * Why `route` at `path` on `domain` may not ask to be listed, or null. Called
 * by a create, by seed on the entries it creates, and by an update or a move
 * whose patch asks for it (`patchAppliesGalleryRules`). An acknowledged credential-shaped target
 * is refused too: the acknowledgement was for a link one hands out, not for a
 * public list. Any other edit is never refused: a listed link that stops
 * being listable just leaves the page.
 *
 * On a domain without a gallery a new mark is refused. One that is `known`, on a link
 * marked before or in a seed, means nothing there and is let through: the operator may
 * have taken the domain out since, and the link must still be saved or restored.
 */
export function galleryRefusal(
  c: Context<AppEnv>,
  domain: string,
  path: string,
  route: GalleryRuleInput,
  { known = false }: { known?: boolean } = {},
): string | null {
  if (route.showInGallery !== true) return null;
  if (!servedSite(c.env, domain)) return known ? null : GALLERY_ERRORS.domain;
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

/**
 * What the answer says of a mark (`sent`) on a domain without a gallery: it is stored
 * as it was sent, and does nothing.
 */
export const ignoredMarkNote = (
  c: Context<AppEnv>,
  domain: string,
  sent: { showInGallery?: unknown } | undefined,
): { galleryNote?: string } =>
  sent?.showInGallery === true && !servedSite(c.env, domain)
    ? { galleryNote: GALLERY_IGNORED_NOTE }
    : {};

/** What the answer says when an edit was saved without the mark of an old copy. */
export const markOffNote = (isMarkOld: boolean): { galleryNote?: string } =>
  isMarkOld ? { galleryNote: GALLERY_MARK_OFF_NOTE } : {};

/**
 * An edit or move built on an old copy of a marked link (`buildsOnOldCopy`): `before` is
 * the stored copy that was read, at `path`, and `sent` the body, which holds a save time
 * when a link that was read is sent back whole.
 *
 * - Its result would be on the gallery page: refused with 409 `ROUTE_SOURCE_CHANGED`.
 * - Its result is off the page: it always goes through, because taking a link off can be
 *   urgent. When a newer save took the link off, the mark is that of the old copy, and
 *   would list the link at its next edit: the answer is true, and it is saved without it.
 *
 * An unmarked result asks nothing. Nor is a mark that the edit sets itself the old
 * copy's: it stays, and on a copy without one it is not held against the row at all.
 */
export async function isMarkOfOldCopy(
  c: Context<AppEnv>,
  domain: string,
  path: string,
  before: KVRouteConfig,
  after: KVRouteConfig,
  sent: unknown,
): Promise<boolean> {
  if (after.showInGallery !== true) return false;
  const body = isRecord(sent) ? sent : {};
  const sentAt = typeof body['updatedAt'] === 'number' ? body['updatedAt'] : undefined;
  const setsMark = body['showInGallery'] === true && sentAt === undefined;
  if (setsMark && before.showInGallery !== true) return false;
  const newerSave = await buildsOnOldCopy(c.env, domain, normalizePath(path), before, sentAt);
  if (!newerSave) return false;
  if (listableEntry(c.env, domain, normalizePath(after.path), after) !== null) {
    throw new RouteSourceChangedError(ROUTE_COPY_TOO_OLD_MESSAGE);
  }
  return newerSave === 'off' && !setsMark;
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
    const { later, waits, unready } = await listing;
    if (waits) return { galleryNote: GALLERY_FULL_NOTE };
    if (unready) return { galleryNote: GALLERY_UNREADY_NOTE };
    listLater = later;
    if (listLater) keepRunning(c, listLater());
  }
  return unlistLater || (listLater && !wasListed) ? { galleryNote: GALLERY_DELAYED_NOTE } : {};
}
