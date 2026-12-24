/**
 * How the gallery fields of a route are written: one definition for a
 * new route (`normalizeNewGallery`) and one for an update or a move with
 * changes (`applyGalleryPatch`), so the record the rules check is the record
 * written. Text is sanitised to one line; an empty text drops its field;
 * switching the listing off keeps the texts for the next time.
 */

import { GALLERY_FIELDS, sanitizeGalleryDescription, sanitizeGalleryTitle } from '@bifrost/shared';
import type { KVRouteConfig } from '../types';

type Mutable = Record<string, unknown>;

const SANITISERS: Readonly<Record<string, (raw: string) => string | null>> = {
  galleryTitle: sanitizeGalleryTitle,
  galleryDescription: sanitizeGalleryDescription,
};

/** Store `field` as it may be kept: sanitised text, or nothing at all when it is empty. */
function settle(record: Mutable, field: string): void {
  const value = record[field];
  const sanitise = SANITISERS[field];
  const kept = typeof value === 'string' && sanitise ? sanitise(value) : value;
  if (kept === undefined || kept === null || kept === '') delete record[field];
  else record[field] = kept;
}

/** The gallery fields of a NEW route as they are stored. Returns a copy; idempotent. */
export function normalizeNewGallery<T extends object>(input: T): T {
  const record = { ...input } as Mutable;
  for (const field of GALLERY_FIELDS) settle(record, field);
  return record as T;
}

/**
 * Apply the gallery fields of `updates` to `merged` (the stored record with
 * the patch already spread over it), in place: only a field the patch names.
 */
export function applyGalleryPatch(merged: KVRouteConfig, updates: object): void {
  for (const field of GALLERY_FIELDS) {
    if ((updates as Mutable)[field] !== undefined) settle(merged as unknown as Mutable, field);
  }
}

/** The fields that decide whether a link may be listed, and as what. */
const JUDGED_FIELDS = [...GALLERY_FIELDS, 'type', 'target'] as const;

/**
 * Whether the gallery's rules must hold for the result of a patch: it names a
 * gallery field, and changes one or what the link opens. So a mark is refused
 * where it is made; an unrelated edit never is, nor a link that was read and is
 * sent back whole.
 */
export function patchAppliesGalleryRules(
  patch: object,
  before: KVRouteConfig,
  after: KVRouteConfig,
): boolean {
  return (
    GALLERY_FIELDS.some(field => (patch as Mutable)[field] !== undefined) &&
    JUDGED_FIELDS.some(field => before[field] !== after[field])
  );
}
