/** The gallery's log lines, and the one failure they leave out. */

import { errorName } from '../utils/error-name';
import { isMissingTable } from '../utils/missing-table';

/** One structured line. It names a domain, counts and error classes: never a path, a text or a message. */
export function logGallery(
  level: 'warn' | 'error',
  message: string,
  fields: Record<string, string | number>,
): void {
  console[level](JSON.stringify({ level, message, ...fields }));
}

/** A failure on `domain`, by the error's class. */
export function logGalleryFailure(message: string, domain: string, error: unknown): void {
  logGallery('error', message, { domain, error: errorName(error) });
}

/** Whether a D1 failure means that migration 0014 is not applied yet. */
export const isBeforeMigration = (error: unknown): boolean =>
  isMissingTable(error, ['gallery_links', 'gallery_settings']);
