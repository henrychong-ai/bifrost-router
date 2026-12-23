/** Backup days as text: YYYYMMDD, UTC. Text order is date order. */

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
