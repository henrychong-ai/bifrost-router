/**
 * The half-hourly comparison of the gallery list with the routes.
 *
 * Every route write keeps the list right by itself (`store.ts`). This puts
 * right what it could not: a row whose write failed after the route was
 * saved, a link taken off for a write that then failed, a route changed
 * outside the API or restored from a backup, and a rule that a release has
 * changed.
 *
 * The routes in KV are the record of truth, but KV may still answer with an
 * old copy. So a route newer than its row counts at once, and an older one
 * only when the row is ten minutes old, which no copy outlives: until then a
 * removal is never undone, afterwards the row follows the route in both
 * directions. Such a correction keeps the row's own version, so it never
 * outranks a save it has not seen.
 *
 * It runs with the schedule in wrangler.toml, which the development
 * environment ships without: a row that a write could not put right there stays
 * until the link is saved again. Its page is right all the same: it checks each
 * entry (`content.ts`).
 */

import { GALLERY_MAX_LINKS } from '@bifrost/shared';
import { routeAtKeyPath, scanRoutes } from '../kv/routes';
import type { Bindings } from '../types';
import { errorName } from '../utils/error-name';
import { servedDomains } from './domains';
import { isBeforeMigration, logGallery, logGalleryFailure } from './log';
import {
  clearOldRemovals,
  correctRowAt,
  type GalleryRow,
  listableEntry,
  listedRow,
  mayBeOldCopy,
  putRow,
  readAllRows,
  SETTLED_AFTER_MS,
  unlistedRow,
  waitingRow,
} from './store';

/**
 * Most rows one run corrects, over all domains: the run shares its invocation
 * with other jobs, and D1 allows an invocation 1,000 queries.
 */
export const MAX_CORRECTIONS_PER_RUN = 300;

/**
 * How long a removal is remembered: far longer than a copy in KV, or a write to the
 * list that is still on its way, can last.
 */
export const REMOVALS_KEPT_MS = 24 * 60 * 60 * 1000;

type CompareEnv = Pick<Bindings, 'DB' | 'ROUTES' | 'ADMIN_API_DOMAIN'>;

/** Whether a stored row already says what `values` say. */
function sameRow(row: GalleryRow, values: ReturnType<typeof listedRow>): boolean {
  return Object.entries(values).every(([field, value]) => row[field as keyof GalleryRow] === value);
}

/** One correction the comparison found. */
type Correction = () => Promise<void>;

/** What one domain's list has to change: links to take off, everything else, and who waits. */
interface Findings {
  removals: Correction[];
  others: Correction[];
  /** Marked links that are not on the page, which is full. */
  notShown: number;
}

/** Compare one domain's list with its routes. */
async function findCorrections(env: CompareEnv, domain: string, now: number): Promise<Findings> {
  const [scan, rows] = await Promise.all([
    scanRoutes(env.ROUTES, domain),
    readAllRows(env.DB, domain),
  ]);
  const stored = new Map(rows.map(row => [row.path, row]));
  const settled = (row: GalleryRow) => row.version < now - SETTLED_AFTER_MS;
  const findings: Findings = { removals: [], others: [], notShown: 0 };
  let listed = rows.filter(row => row.listed).length;
  const removal = (row: GalleryRow, apply: Correction) => {
    if (row.listed) listed -= 1;
    findings.removals.push(apply);
  };
  /** Links that are to be on the page and are not: placed once all removals are known. */
  const newcomers: { row: GalleryRow | undefined; place: (hasRoom: boolean) => Correction }[] = [];
  for (const scanned of scan.routes) {
    // Named by its KV key, where it is served
    const route = routeAtKeyPath(scanned);
    const { path } = route;
    const row = stored.get(path);
    stored.delete(path);
    const entry = listableEntry(env, domain, path, route);
    if (!row && !entry) continue;
    // A record written outside the API may carry no save time
    const saved = route.updatedAt ?? 0;
    const older = row !== undefined && saved < row.version;
    if (row && mayBeOldCopy(row, saved, now)) continue;
    const version = older ? row.version : saved;
    const write = (values: ReturnType<typeof listedRow>) => () =>
      older ? correctRowAt(env.DB, row, values) : putRow(env.DB, domain, path, values);
    if (!entry) {
      if (row?.listed || row?.waiting) removal(row, write(unlistedRow(version)));
    } else if (!row?.listed) {
      newcomers.push({
        row,
        place: hasRoom => write((hasRoom ? listedRow : waitingRow)(entry, version)),
      });
    } else if (!sameRow(row, listedRow(entry, version))) {
      findings.others.push(write(listedRow(entry, version)));
    }
  }
  // Rows whose route is not in the listing at all, an unreadable one included
  for (const row of stored.values()) {
    if (!(row.listed || row.waiting) || !settled(row)) continue;
    removal(row, () => correctRowAt(env.DB, row, unlistedRow(row.version)));
  }
  for (const { row, place } of newcomers) {
    const hasRoom = listed < GALLERY_MAX_LINKS;
    if (hasRoom) listed += 1;
    else findings.notShown += 1;
    // One that waits already goes on waiting without a write
    if (hasRoom || !row?.waiting) findings.others.push(place(hasRoom));
  }
  // Past the limit only by rows written past the API
  findings.notShown += Math.max(0, listed - GALLERY_MAX_LINKS);
  return findings;
}

/**
 * Compare every gallery domain. One that fails is logged by class and tried
 * again at the next run; it never stops the others or fails the invocation.
 * One run writes at most MAX_CORRECTIONS_PER_RUN rows, the removals of every
 * domain before anything else; the next run finds the rest again. Removals older
 * than REMOVALS_KEPT_MS are forgotten, in one statement.
 */
export async function compareGalleries(env: CompareEnv, now: number): Promise<void> {
  const found = new Map<string, Findings>();
  const failed = new Set<string>();
  const fail = (domain: string, error: unknown) => {
    failed.add(domain);
    logGalleryFailure('gallery-compare-failed', domain, error);
  };
  const domains = servedDomains(env);
  if (domains.length === 0) return;
  for (const domain of domains) {
    try {
      found.set(domain, await findCorrections(env, domain, now));
    } catch (error) {
      // Before migration 0014 there is no list to compare, on any domain
      if (isBeforeMigration(error)) return;
      fail(domain, error);
    }
  }
  let left = MAX_CORRECTIONS_PER_RUN;
  const changed = new Map<string, number>();
  for (const kind of ['removals', 'others'] as const) {
    for (const [domain, findings] of found) {
      for (const apply of findings[kind]) {
        if (left === 0 || failed.has(domain)) break;
        left -= 1;
        try {
          await apply();
          changed.set(domain, (changed.get(domain) ?? 0) + 1);
        } catch (error) {
          fail(domain, error);
        }
      }
    }
  }
  for (const [domain, { removals, others, notShown }] of found) {
    const due = removals.length + others.length;
    if (due > 0) {
      const done = changed.get(domain) ?? 0;
      logGallery('warn', 'gallery-list-corrected', {
        domain,
        changed: done,
        ...(due > done ? { waiting: due - done } : {}),
      });
    }
    // Here and not at each view of the page
    if (notShown > 0) logGallery('warn', 'gallery-full', { domain, notShown });
  }
  try {
    await clearOldRemovals(env.DB, now - REMOVALS_KEPT_MS);
  } catch (error) {
    logGallery('error', 'gallery-clear-failed', { error: errorName(error) });
  }
}
