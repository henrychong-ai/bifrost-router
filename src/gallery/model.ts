/**
 * What a gallery page shows, and in which order. Pure: rows in, the
 * page's content out. The rows are read as stored text, so the group and kind
 * are checked again here and an unknown one falls back.
 */

import {
  GALLERY_GROUPS,
  GALLERY_KINDS,
  GALLERY_MAX_LINKS,
  type GalleryEntry,
  type GalleryGroup,
} from '@bifrost/shared';
import type { GalleryRow } from './store';

/** The page's links: at most one featured, then the groups that hold any. */
export interface GalleryContent {
  featured: GalleryEntry | null;
  groups: { group: GalleryGroup; links: GalleryEntry[] }[];
  /** How many links the page shows. */
  shown: number;
  /** How many were left out by the limit. */
  omitted: number;
}

const byTitle = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

function entryOf(row: GalleryRow): GalleryEntry {
  return {
    path: row.path,
    title: row.title,
    description: row.description,
    group: GALLERY_GROUPS.find(group => group === row.linkGroup) ?? 'other',
    kind: GALLERY_KINDS.find(kind => kind === row.kind) ?? 'page',
    featured: row.featured,
  };
}

/** A page's content from its listed rows. Of several featured links the one saved last leads. */
export function galleryContent(rows: readonly GalleryRow[]): GalleryContent {
  const lead = rows
    .filter(row => row.featured)
    .toSorted((a, b) => b.version - a.version || (a.path < b.path ? -1 : 1))[0];
  const rest = rows
    .filter(row => row !== lead)
    .map(entryOf)
    .toSorted((a, b) => byTitle.compare(a.title, b.title) || (a.path < b.path ? -1 : 1));
  const inOrder = GALLERY_GROUPS.flatMap(group => rest.filter(entry => entry.group === group));
  const kept = inOrder.slice(0, GALLERY_MAX_LINKS - (lead ? 1 : 0));
  return {
    featured: lead ? entryOf(lead) : null,
    groups: GALLERY_GROUPS.map(group => ({
      group,
      links: kept.filter(entry => entry.group === group),
    })).filter(({ links }) => links.length > 0),
    shown: kept.length + (lead ? 1 : 0),
    omitted: inOrder.length - kept.length,
  };
}

/** The page's links as one list, in the order it shows them. */
export const contentLinks = (content: GalleryContent): GalleryEntry[] => [
  ...(content.featured ? [content.featured] : []),
  ...content.groups.flatMap(({ links }) => links),
];
