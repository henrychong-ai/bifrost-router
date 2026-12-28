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
 * Whether an object was stored before its night was due. The nightly run stores
 * nothing so early: somebody else did, and the real backup then finds the name taken.
 * `uploaded` is R2's own time, which whoever writes a file cannot choose.
 */
export const isStoredEarly = (date: string, uploaded: Date): boolean =>
  uploaded.getTime() < dueAt(date) - CLOCK_ALLOWANCE_MS;
