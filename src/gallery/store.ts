/**
 * The gallery list in D1: what the public page reads, and how
 * every route write keeps it right.
 *
 * The routes in KV are the record of truth, but KV answers from copies up to
 * a minute old, or more. So each listed link also has a row here, and the
 * page reads only these rows, from D1's primary and with no page cache: a
 * removal shows at the next page load.
 *
 * Order of writes. Removing: the row is taken off FIRST, then the route is
 * written. If the first step fails, the route is written all the same, because
 * a removal can be urgent, and the row goes later. Adding: the route is
 * written first, then listed. Every row carries the time of the
 * save it reflects (`version`) and only a save at least as new replaces it,
 * so a slow or repeated write never puts a removed link back.
 */

import {
  GALLERY_ERRORS,
  GALLERY_MAX_LINKS,
  GALLERY_SETTINGS_OFF,
  type GalleryEntry,
  type GalleryRuleInput,
  type GallerySettings,
  galleryEntry,
  isGalleryDomain,
} from '@bifrost/shared';
import { and, asc, count, desc, eq, exists, inArray, lt, lte, ne, or, sql } from 'drizzle-orm';
import { createDb, galleryLinks, gallerySettings } from '../db';
import type { Bindings, KVRouteConfig } from '../types';
import { credentialTargetParameters } from '../utils/credential-target';
import { hostRefusal } from '../utils/host-policy';
import { withinTime } from '../utils/time-limit';
import { isBeforeMigration, logGalleryFailure } from './log';

/** Longest a route write waits for the list: a D1 that hangs must not hold up a removal. */
const LIST_WRITE_LIMIT_MS = 3_000;
/** Before the one background retry of a removal that failed. */
const RETRY_AFTER_MS = 1_000;

type GalleryEnv = Pick<Bindings, 'DB' | 'ADMIN_API_DOMAIN'>;

/** A link's row values besides its key. */
type RowValues = Omit<typeof galleryLinks.$inferInsert, 'domain' | 'path'>;

/** The Admin API's host of this deployment, for the shared rules. */
export const adminHosts = (env: Pick<Bindings, 'ADMIN_API_DOMAIN'>): readonly string[] =>
  env.ADMIN_API_DOMAIN ? [env.ADMIN_API_DOMAIN] : [];

/**
 * The Worker's own reasons to keep a link off the page, besides the shared
 * rules: a target at a private or reserved address (the outbound host
 * policy), and one with a credential-named parameter, acknowledged or not.
 */
export function workerBlock(route: GalleryRuleInput): string | null {
  if (route.type === 'r2') return null;
  if (URL.canParse(route.target ?? '') && hostRefusal(new URL(route.target ?? '').hostname)) {
    return GALLERY_ERRORS.privateTarget;
  }
  const { type, target } = route;
  return credentialTargetParameters({ type, target }).length > 0 ? GALLERY_ERRORS.credential : null;
}

/** The route as the page may list it, or null: the shared decision plus {@link workerBlock}. */
export function listableEntry(
  env: Pick<Bindings, 'ADMIN_API_DOMAIN'>,
  domain: string,
  path: string,
  route: KVRouteConfig,
): GalleryEntry | null {
  const entry = galleryEntry(domain, path, route, adminHosts(env));
  return entry && workerBlock(route) === null ? entry : null;
}

/** The row of a listed link. */
export function listedRow(
  entry: GalleryEntry,
  version: number,
): Omit<GalleryRow, 'domain' | 'path'> {
  return {
    listed: true,
    waiting: false,
    title: entry.title,
    description: entry.description,
    linkGroup: entry.group,
    kind: entry.kind,
    featured: entry.featured,
    version,
  };
}

/** The row of a marked link the full page has no room for: ready, but not listed. */
export function waitingRow(
  entry: GalleryEntry,
  version: number,
): Omit<GalleryRow, 'domain' | 'path'> {
  return { ...listedRow(entry, version), listed: false, waiting: true };
}

/** The row of a link that is not listed: a tombstone, its public texts gone. */
export function unlistedRow(version: number): Omit<GalleryRow, 'domain' | 'path'> {
  return {
    listed: false,
    waiting: false,
    title: '',
    description: null,
    linkGroup: 'other',
    kind: 'page',
    featured: false,
    version,
  };
}

/**
 * Write a row unless the stored one reflects a newer save. A removal is written also
 * where there is no row, and for a link that reads as unmarked: the copy read from KV may
 * be older than a save that marked it, whose first row may still be on its way. That row
 * then finds a newer one and changes nothing. {@link clearOldRemovals} takes such rows
 * away again.
 */
export async function putRow(
  db: D1Database,
  domain: string,
  path: string,
  values: RowValues,
): Promise<void> {
  await createDb(db)
    .insert(galleryLinks)
    .values({ domain, path, ...values })
    .onConflictDoUpdate({
      target: [galleryLinks.domain, galleryLinks.path],
      set: values,
      setWhere: lte(galleryLinks.version, sql`excluded.version`),
    });
}

/**
 * List a link, or let it wait when the page already holds GALLERY_MAX_LINKS
 * others, unless the stored row reflects a newer save. Counted and written in
 * one statement, so two saves at the same moment cannot both take the last
 * place. Returns whether the link has to wait.
 */
async function listRow(
  db: D1Database,
  domain: string,
  path: string,
  entry: GalleryEntry,
  version: number,
): Promise<boolean> {
  const listed = and(eq(galleryLinks.domain, domain), eq(galleryLinks.listed, true));
  const session = createDb(db);
  const others = session
    .select({ others: count() })
    .from(galleryLinks)
    .where(and(listed, ne(galleryLinks.path, path)));
  const itself = session
    .select({ path: galleryLinks.path })
    .from(galleryLinks)
    .where(and(listed, eq(galleryLinks.path, path)));
  const hasRoom = sql<boolean>`(${others} < ${GALLERY_MAX_LINKS} OR ${exists(itself)})`;
  const values = listedRow(entry, version);
  const written = await session
    .insert(galleryLinks)
    .values({ domain, path, ...values, listed: hasRoom, waiting: sql`NOT ${hasRoom}` })
    .onConflictDoUpdate({
      target: [galleryLinks.domain, galleryLinks.path],
      set: { ...values, listed: sql`excluded.listed`, waiting: sql`excluded.waiting` },
      setWhere: lte(galleryLinks.version, sql`excluded.version`),
    })
    .returning({ waiting: galleryLinks.waiting });
  return written[0]?.waiting ?? false;
}

/** Listed, or waiting for room on the page. */
const onList = or(eq(galleryLinks.listed, true), eq(galleryLinks.waiting, true));

/**
 * Forget the removals from before `before`, on every domain. Such a row only keeps an
 * earlier write off the page, and none is on its way that long. A marked link without a
 * row is listed by the comparison.
 */
export async function clearOldRemovals(db: D1Database, before: number): Promise<void> {
  await createDb(db)
    .delete(galleryLinks)
    .where(
      and(
        eq(galleryLinks.listed, false),
        eq(galleryLinks.waiting, false),
        lt(galleryLinks.version, before),
      ),
    );
}

/** A write to the list still to be done, run once more in the background; null when none is. */
export type ListLater = (() => Promise<void>) | null;
/** What a route handler keeps of its gallery step. */
export interface GalleryStep {
  unlistLater: ListLater;
}

/** The one background retry of a write to the list. */
const retryLater =
  (domain: string, write: () => Promise<unknown>): (() => Promise<void>) =>
  async () => {
    await scheduler.wait(RETRY_AFTER_MS);
    await write().catch((error: unknown) =>
      logGalleryFailure('gallery-retry-failed', domain, error),
    );
  };

/**
 * Right before a route write that may take a link off the page: `after` is
 * the record about to be written, null for a delete or a move away. Does
 * nothing while the link stays listable. The row carries `savedAt`, the time of
 * this very save, so that the next edit of the link is not taken for one of an
 * older copy ({@link buildsOnOldCopy}).
 *
 * A row that cannot be written never holds up the route write, which can be
 * urgent: for a marked link the answer is the retry, which the caller runs
 * once in the background after its write, and the half-hourly comparison
 * follows. A link that reads as unmarked and goes away is taken off too, in
 * case that read was stale; a failure of that is only logged.
 */
export async function beforeRouteWrite(
  env: GalleryEnv,
  domain: string,
  path: string,
  before: KVRouteConfig | null,
  after: KVRouteConfig | null,
  savedAt: number = after?.updatedAt ?? Date.now(),
): Promise<ListLater> {
  if (!isGalleryDomain(domain)) return null;
  const marked = before?.showInGallery === true;
  // An unmarked link that stays has its row settled after the write
  if (after && (!marked || listableEntry(env, domain, path, after))) return null;
  // Newer than the record it removes, whatever the two clocks say
  const version = Math.max(savedAt, (before?.updatedAt ?? 0) + 1);
  const unlist = () =>
    withinTime(LIST_WRITE_LIMIT_MS, () => putRow(env.DB, domain, path, unlistedRow(version)));
  try {
    await unlist();
    return null;
  } catch (error) {
    if (isBeforeMigration(error)) return null;
    logGalleryFailure(marked ? 'gallery-unlist-delayed' : 'gallery-unlist-skipped', domain, error);
    return marked ? retryLater(domain, unlist) : null;
  }
}

/**
 * After a route was written: list it, or take it off, as the record now says.
 * An unmarked link's row is taken off as well, unless it reflects a newer
 * save. Never fails the save, which is done: when a marked
 * link's row could not be written the answer is the retry, which the caller
 * runs once in the background, and the half-hourly comparison follows. A link
 * the full page has no room for waits; the comparison lists it when it has.
 * `unready`: the list does not exist yet (migration 0014).
 */
export async function afterRouteWrite(
  env: GalleryEnv,
  domain: string,
  route: KVRouteConfig,
): Promise<{ later: ListLater; waits: boolean; unready?: boolean }> {
  const done = { later: null, waits: false };
  if (!isGalleryDomain(domain)) return done;
  const { path, updatedAt } = route;
  const marked = route.showInGallery === true;
  const entry = listableEntry(env, domain, path, route);
  const write = () =>
    withinTime(LIST_WRITE_LIMIT_MS, async () => {
      if (entry) return listRow(env.DB, domain, path, entry, updatedAt);
      await putRow(env.DB, domain, path, unlistedRow(updatedAt));
      return false;
    });
  try {
    return { later: null, waits: await write() };
  } catch (error) {
    const missing = isBeforeMigration(error);
    // Before migration 0014 an ordinary save has nothing to report
    if (!marked && missing) return done;
    logGalleryFailure(marked ? 'gallery-list-failed' : 'gallery-unlist-skipped', domain, error);
    if (missing) return { ...done, unready: true };
    return { ...done, later: marked ? retryLater(domain, write) : null };
  }
}

/**
 * After a seed: take off the rows a link without the mark now stands behind,
 * left at a path that was used before. One read for the whole seed, and a
 * write only for a row that is there. Never fails the seed.
 */
export async function afterUnmarkedSeed(
  env: GalleryEnv,
  domain: string,
  paths: ReadonlySet<string>,
  /** No later than the save time of the seeded links, so that no edit of one looks old. */
  version: number,
): Promise<void> {
  if (!isGalleryDomain(domain) || paths.size === 0) return;
  try {
    await withinTime(LIST_WRITE_LIMIT_MS, async () => {
      const listed = await createDb(env.DB)
        .select({ path: galleryLinks.path })
        .from(galleryLinks)
        .where(and(eq(galleryLinks.domain, domain), onList));
      for (const { path } of listed) {
        if (paths.has(path)) await putRow(env.DB, domain, path, unlistedRow(version));
      }
    });
  } catch (error) {
    if (isBeforeMigration(error)) return;
    logGalleryFailure('gallery-unlist-skipped', domain, error);
  }
}

/** The stored switches of the given domains; one with no row has everything off. */
export async function readGallerySettings(
  db: D1Database,
  domains: readonly string[],
): Promise<Map<string, GallerySettings>> {
  // As shipped: nothing to ask, and before migration 0014 no table to ask
  if (domains.length === 0) return new Map();
  const rows = await createDb(db)
    .select()
    .from(gallerySettings)
    .where(inArray(gallerySettings.domain, [...domains]));
  const stored = new Map(rows.map(row => [row.domain, row]));
  return new Map(
    domains.map(domain => {
      const row = stored.get(domain);
      const settings = row
        ? { enabled: row.enabled, indexable: row.indexable }
        : { ...GALLERY_SETTINGS_OFF };
      return [domain, settings];
    }),
  );
}

/** Store the switches `changes` names, leaving the others as they are. */
export async function writeGallerySettings(
  db: D1Database,
  domain: string,
  changes: Partial<GallerySettings>,
  updatedBy: string | null,
): Promise<void> {
  const set = { ...changes, updatedAt: Date.now(), updatedBy };
  await createDb(db)
    .insert(gallerySettings)
    .values({ domain, ...set })
    .onConflictDoUpdate({ target: gallerySettings.domain, set });
}

/** A stored link's row. */
export type GalleryRow = typeof galleryLinks.$inferSelect;

/**
 * Most listed rows one read takes. Five times what a page shows, and marking
 * stops at the page's own limit, so only rows written past the API reach it.
 */
const LISTED_READ_LIMIT = 5 * GALLERY_MAX_LINKS;

/** The listed rows of a domain, the featured ones first, at most LISTED_READ_LIMIT. */
export async function readListedRows(db: D1Database, domain: string): Promise<GalleryRow[]> {
  return createDb(db)
    .select()
    .from(galleryLinks)
    .where(and(eq(galleryLinks.domain, domain), eq(galleryLinks.listed, true)))
    .orderBy(desc(galleryLinks.featured), asc(galleryLinks.path))
    .limit(LISTED_READ_LIMIT);
}

/** How many marked links of a domain wait for room on its page. */
export async function countWaiting(db: D1Database, domain: string): Promise<number> {
  const rows = await createDb(db)
    .select({ waiting: count() })
    .from(galleryLinks)
    .where(
      and(
        eq(galleryLinks.domain, domain),
        eq(galleryLinks.listed, false),
        eq(galleryLinks.waiting, true),
      ),
    );
  return rows[0]?.waiting ?? 0;
}

/** How many links of a domain are listed, whatever a page or a read can take. */
export async function countListed(db: D1Database, domain: string): Promise<number> {
  const rows = await createDb(db)
    .select({ listed: count() })
    .from(galleryLinks)
    .where(and(eq(galleryLinks.domain, domain), eq(galleryLinks.listed, true)));
  return rows[0]?.listed ?? 0;
}

/**
 * Whether marking `adding` more links would take a domain's gallery past what
 * its page shows. While the list cannot be read the answer is no: a save never
 * waits for the gallery, and the dashboard says when a page leaves links out.
 */
export async function galleryIsFull(
  env: GalleryEnv,
  domain: string,
  adding: number,
): Promise<boolean> {
  if (!isGalleryDomain(domain) || adding === 0) return false;
  try {
    const listed = await withinTime(LIST_WRITE_LIMIT_MS, () => countListed(env.DB, domain));
    return listed + adding > GALLERY_MAX_LINKS;
  } catch (error) {
    if (!isBeforeMigration(error)) logGalleryFailure('gallery-count-failed', domain, error);
    return false;
  }
}

/** How old a row must be before a route that reads as gone, or as older, corrects it. */
export const SETTLED_AFTER_MS = 10 * 60 * 1000;

/**
 * Whether a route saved at `saved` may be an old KV copy: its row reflects a
 * newer save, and is not yet of an age that no copy outlives.
 */
export const mayBeOldCopy = (row: Pick<GalleryRow, 'version'>, saved: number, now: number) =>
  saved < row.version && row.version >= now - SETTLED_AFTER_MS;

/**
 * Whether an edit or move of a marked link was built on an old copy of it: the gallery
 * row at `path` reflects a newer save than the stored copy `before` that was read. Such
 * an edit would put back what that save took off, or undo it. The answer is where the
 * link was after that save, on the page (`on`, also while it waits for room) or `off` it;
 * null: not an old copy. The row counts for as long as a KV copy can be old
 * ({@link mayBeOldCopy}).
 *
 * `sentAt`: the save time of a link that was read earlier and is sent back whole. It
 * may be of any age, longer than a row is kept, so it is held against the stored copy,
 * where it would bring a link back that is not on the page now: one that is older than
 * the stored copy is old. One that is the stored copy, such as a restored link, is not.
 *
 * When the list cannot be read the edit goes through, with one log line: a save never
 * waits for the gallery.
 */
export async function buildsOnOldCopy(
  env: GalleryEnv,
  domain: string,
  path: string,
  before: KVRouteConfig,
  sentAt?: number,
): Promise<'on' | 'off' | null> {
  if (!isGalleryDomain(domain)) return null;
  try {
    const rows = await withinTime(LIST_WRITE_LIMIT_MS, () =>
      createDb(env.DB)
        .select({
          version: galleryLinks.version,
          listed: galleryLinks.listed,
          waiting: galleryLinks.waiting,
        })
        .from(galleryLinks)
        .where(and(eq(galleryLinks.domain, domain), eq(galleryLinks.path, path))),
    );
    const row = rows[0];
    const saved = before.updatedAt ?? 0;
    const comesBack = listableEntry(env, domain, path, before) === null;
    const isOld =
      (row !== undefined && mayBeOldCopy(row, saved, Date.now())) ||
      (comesBack && sentAt !== undefined && sentAt < saved);
    if (!isOld) return null;
    return row?.listed || row?.waiting ? 'on' : 'off';
  } catch (error) {
    if (!isBeforeMigration(error)) logGalleryFailure('gallery-age-unread', domain, error);
    return null;
  }
}

/** Every row of a domain, the tombstones included (the half-hourly comparison). */
export async function readAllRows(db: D1Database, domain: string): Promise<GalleryRow[]> {
  return createDb(db).select().from(galleryLinks).where(eq(galleryLinks.domain, domain));
}

/**
 * Make a row say what `values` say if it still holds the version it was read
 * with, keeping that version: the comparison's own correction, which never
 * outranks a save it has not seen.
 */
export async function correctRowAt(
  db: D1Database,
  row: Pick<GalleryRow, 'domain' | 'path' | 'version'>,
  values: RowValues,
): Promise<void> {
  await createDb(db)
    .update(galleryLinks)
    .set({ ...values, version: row.version })
    .where(
      and(
        eq(galleryLinks.domain, row.domain),
        eq(galleryLinks.path, row.path),
        eq(galleryLinks.version, row.version),
      ),
    );
}
