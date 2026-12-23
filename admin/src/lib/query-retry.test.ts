import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError, MalformedAnswerError } from './api-error';
import { queryClient } from './query-client';
import { isFinalAnswer, retryReads } from './query-retry';

const zodError = z.object({ data: z.string() }).safeParse({}).error ?? new Error('it parsed');
const notJson = (() => {
  try {
    JSON.parse('<html>');
    throw new Error('it parsed');
  } catch (error) {
    return error as Error;
  }
})();

describe('a final answer', () => {
  it.each([
    ['400', new ApiError(400, 'bad')],
    ['401', new ApiError(401, 'no key')],
    ['403', new ApiError(403, 'refused')],
    ['404', new ApiError(404, 'missing')],
    ['409', new ApiError(409, 'ROUTE_RECORD_INVALID')],
    ['an answer of another shape', zodError],
    ['an answer that is not JSON', notJson],
    ['an unreadable answer', new MalformedAnswerError()],
  ])('is asked once: %s', (_name, error) => {
    expect(isFinalAnswer(error)).toBe(true);
    expect(retryReads(3)(0, error)).toBe(false);
  });

  it.each([
    ['no network', new TypeError('Failed to fetch')],
    ['408', new ApiError(408, 'timeout')],
    ['425', new ApiError(425, 'too early')],
    ['429', new ApiError(429, 'slow down')],
    ['500', new ApiError(500, 'error')],
    ['503', new ApiError(503, 'FEEDBACK_UNREADABLE')],
    ['no status', new ApiError(0, 'unconfirmed')],
  ])('is not: %s', (_name, error) => {
    expect([0, 1, 2, 3].map(count => retryReads(3)(count, error))).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it.each([
    [new ApiError(404, 'missing'), 1],
    [new ApiError(503, 'away'), 4],
  ])('the dashboard’s own query client follows it: %s', async (error, asked) => {
    const defaults = queryClient.getDefaultOptions();
    const client = new QueryClient({
      defaultOptions: { queries: { ...defaults.queries, retryDelay: 0 } },
    });
    let calls = 0;
    const observer = new QueryObserver(client, {
      queryKey: ['item'],
      queryFn: async () => {
        calls += 1;
        throw error;
      },
    });
    await new Promise<void>(resolve => {
      const stop = observer.subscribe(({ isError }) => {
        if (!isError) return;
        stop();
        resolve();
      });
    });
    expect(calls).toBe(asked);
    client.clear();
  });
});
