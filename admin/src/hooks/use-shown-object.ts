import { useState } from 'react';
import { type R2ObjectInfo, storageApi } from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';

/** What the edit dialog says about the version it shows, when there is something to say. */
export const SHOWN_OBJECT_NOTICE = {
  /** A write was refused because the file had changed; the current one is on show. */
  changed:
    'This file was changed meanwhile, so nothing was saved. You now see the current version, and what you typed or chose is still here. Check it, then try again.',
  /** A write got no definite answer; what is stored now is on show. */
  reread:
    'The last change could not be confirmed. You now see what is stored; if your change is not there, try again.',
  gone: 'This file is no longer there.',
  unknown: 'What is stored now could not be read. Check again before you change the file.',
  /** Only from a Worker older than this dashboard: no write could name what is on show. */
  unversioned:
    'The server did not say which version of this file it is, so it cannot be changed safely. Reload the page. If this stays, the server runs an older release than the dashboard.',
} as const;
export type ShownObjectNotice = keyof typeof SHOWN_OBJECT_NOTICE;

/**
 * The version of a file the edit dialog shows. Every write the dialog
 * sends names it (`expectedVersion`), so a file somebody else changed since is
 * never overwritten unseen. After a write that was refused for that reason, or
 * that got no definite answer, `recheck` shows what is stored now; until it can,
 * `blocked` holds the dialog's writes, and it holds them for a file that came
 * without a version.
 */
export function useShownObject(bucket: string, opened: R2ObjectInfo) {
  const [shown, setShown] = useState(opened);
  const [notice, setNotice] = useState<ShownObjectNotice | null>(
    opened.version === undefined ? 'unversioned' : null,
  );
  const [checking, setChecking] = useState(false);

  /** Read the file again; the current version, or null when there is none to show. */
  const recheck = async (reason: 'changed' | 'reread'): Promise<R2ObjectInfo | null> => {
    setChecking(true);
    try {
      const now = await storageApi.getObjectMeta(bucket, opened.key);
      setShown(now);
      setNotice(now.version === undefined ? 'unversioned' : reason);
      return now;
    } catch (error) {
      setNotice(error instanceof ApiError && error.status === 404 ? 'gone' : 'unknown');
      return null;
    } finally {
      setChecking(false);
    }
  };

  /**
   * Show what this dialog's own write stored. An answer without a version does not
   * say what is there now: the next write waits for a check.
   */
  const showStored = (stored: Partial<R2ObjectInfo>): R2ObjectInfo => {
    // The answer of a write never names the note
    const now = { ...shown, ...stored };
    setShown(now);
    setNotice(stored.version === undefined ? 'unknown' : null);
    return now;
  };

  return {
    shown,
    notice,
    checking,
    blocked: checking || notice === 'gone' || notice === 'unknown' || notice === 'unversioned',
    recheck,
    showStored,
  };
}
