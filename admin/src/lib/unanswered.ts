/**
 * What a page shows for a read that has no answer. A read asked for offline is
 * paused: it is neither loading nor failed, so a page that looks only at
 * `isLoading` and `error` would show it as "nothing there".
 */
export const OFFLINE_READ = 'You are offline. This will load when the connection is back.';

/** The line in place of a count: why there is no answer yet. */
export const waitingText = (isPaused: boolean): string => (isPaused ? OFFLINE_READ : 'Loading...');

/**
 * Whether a list has no answer to what was asked. Also while the rows kept from
 * the page or filter before stand in for an answer that is not on its way: they
 * would pass for the answer.
 */
export const isUnanswered = (read: {
  isPending: boolean;
  isPaused: boolean;
  isPlaceholderData: boolean;
}): boolean => read.isPending || (read.isPlaceholderData && read.isPaused);
