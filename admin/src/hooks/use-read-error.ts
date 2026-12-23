import { useState } from 'react';

/**
 * A read's error, kept while the same thing is asked for again. A query that
 * never had data drops its error as soon as it is asked again, so what shows the
 * error would go and come back: the focus on "Try again" would be lost, and
 * nobody would see that it is trying. `key` names what is read; another key
 * starts without an error.
 */
export function useReadError(
  { error, isFetching }: { error: Error | null; isFetching: boolean },
  key: string,
): Error | null {
  const [last, setLast] = useState<{ key: string; error: Error } | null>(null);
  const kept = last?.key === key ? last.error : null;
  const shown = error ?? (isFetching ? kept : null);
  // During render, so that no frame shows the wrong one
  if (shown !== kept || (shown === null && last !== null)) {
    setLast(shown && { key, error: shown });
  }
  return shown;
}
