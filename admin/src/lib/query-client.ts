import { QueryClient } from '@tanstack/react-query';
import { retryReads } from './query-retry';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Stale time: 30 seconds - data is considered fresh for this long
      staleTime: 30 * 1000,
      // Cache time: 5 minutes - data stays in cache this long after becoming unused
      gcTime: 5 * 60 * 1000,
      // Retry a failed request 3 times, but never a final answer
      retry: retryReads(3),
      // Retry delay: exponential backoff
      retryDelay: attemptIndex => Math.min(1000 * 2 ** attemptIndex, 30000),
      // Refetch on window focus for fresh data
      refetchOnWindowFocus: true,
    },
    mutations: {
      // Don't retry mutations by default
      retry: false,
      // A write runs when it is asked for, never later (v1.51.7). By default
      // TanStack Query holds one started offline and sends it once the
      // connection is back, also after its dialog was closed. The API client
      // refuses it at once instead (`OfflineWriteError`).
      networkMode: 'always',
    },
  },
});
