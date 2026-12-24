/**
 * What a gallery shows a visitor: the listed links, each held against its
 * stored link right before the page is drawn. The list only proposes; an entry
 * is shown while the link stored at its path, now, is there, readable,
 * enabled, public and marked, and its texts and place come from that link. So
 * the page never depends on the list being right. It only hides, never adds.
 *
 * KV can answer with a copy a minute old, or older: a removal the list missed
 * can show that long, and a newly marked link can appear that much later.
 */

import { routeKey } from '../kv/schema';
import { readRoutesOnce } from '../kv/stored-route';
import type { Bindings } from '../types';
import { withinTime } from '../utils/time-limit';
import { contentLinks, type GalleryContent, galleryContent } from './model';
import { type GalleryRow, listableEntry, listedRow } from './store';

/** Longest a page waits for its stored links. */
const CHECK_LIMIT_MS = 3_000;

/** The page's content, and how many proposed links are held back for now. */
export interface CheckedContent extends GalleryContent {
  /** Listed, but the stored link does not carry it (or not yet). */
  pending: number;
}

/** The listed `rows` of `domain` as the page may show them. Throws when KV cannot be read. */
export async function checkedContent(
  env: Pick<Bindings, 'ROUTES' | 'ADMIN_API_DOMAIN'>,
  domain: string,
  rows: readonly GalleryRow[],
): Promise<CheckedContent> {
  const proposed = galleryContent(rows);
  const paths = contentLinks(proposed).map(({ path }) => path);
  const stored = await withinTime(CHECK_LIMIT_MS, () =>
    readRoutesOnce(
      env.ROUTES,
      paths.map(path => routeKey(domain, path)),
    ),
  );
  const shown = paths.flatMap(path => {
    const route = stored.get(routeKey(domain, path));
    const entry = route && listableEntry(env, domain, path, route);
    return entry ? [{ domain, path, ...listedRow(entry, route.updatedAt ?? 0) }] : [];
  });
  return {
    ...galleryContent(shown),
    omitted: proposed.omitted,
    pending: paths.length - shown.length,
  };
}
