/** Backup days as text: YYYYMMDD, UTC. Text order is date order. */

import { BACKUP_DUE_HOUR_UTC } from './constants';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** 00:00 UTC of a YYYYMMDD day, in ms. */
export const dayStart = (date: string): number =>
  Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));

/** The YYYYMMDD day (UTC) that holds `ms`. */
export const dayOf = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

/** A real calendar day written YYYYMMDD: 20260230 or 20269999 is not one. */
export const isCalendarDay = (date: string): boolean =>
  /^\d{8}$/.test(date) && dayOf(dayStart(date)) === date;

/** When the daily backup for `date` is due, in ms. */
export const dueAt = (date: string): number =>
  dayStart(date) + BACKUP_DUE_HOUR_UTC * 60 * 60 * 1000;

/** How far R2's clock and the cron's may differ. */
export const CLOCK_ALLOWANCE_MS = 5 * 60 * 1000;

/**
 * When the night of a stored archive was due (ms), as its own metadata names it (`dueAt`,
 * since v1.62.0): the hour of the backup can be moved, and a night is judged by the hour it
 * was stored under. A time that is not of its day does not count, and today's hour is taken.
 * Undefined for an archive that names none, of an earlier version: its hour is not known.
 */
export function ownDueAt(date: string, archive: R2Object): number | undefined {
  const raw = archive.customMetadata?.['dueAt'];
  if (raw === undefined) return undefined;
  const due = /^\d{1,15}$/.test(raw) ? Number(raw) : NaN;
  return due >= dayStart(date) && due < dayStart(date) + DAY_MS ? due : dueAt(date);
}

/**
 * Whether an archive was stored before its night was due. The nightly run stores nothing so
 * early: somebody else did, and the real backup then finds the name taken. `uploaded` is
 * R2's own time, which whoever writes a file cannot choose. Where the hour is not known,
 * only an archive from before the day itself is early.
 */
export const isStoredEarly = (date: string, archive: R2Object): boolean =>
  archive.uploaded.getTime() < (ownDueAt(date, archive) ?? dayStart(date)) - CLOCK_ALLOWANCE_MS;

/**
 * When the first backup after the one of `due` is due, if the hour is that of `laterDue` by
 * then. For the same hour that is a day later. When the hour was moved, up to a day more
 * goes by, because the change can have come just before the old hour.
 */
export function nextDueAt(due: number, laterDue: number): number {
  const earliest = due + DAY_MS;
  const day = dayStart(dayOf(earliest));
  const next = day + (laterDue - dayStart(dayOf(laterDue)));
  return next < earliest ? next + DAY_MS : next;
}
