// @vitest-environment happy-dom

/**
 * The route form's read of a file's details (`useObjectMeta`, v1.51.2): the
 * image maker waits until it answers, so it has the maker's own details
 * deadline. Past it the request is aborted and the read fails with the
 * maker's fixed text; the query's own cancellation reaches the request; a
 * refusal keeps its own error, which the live card reads.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api-error';
import { PREVIEW_MAKER_TEXT, PREVIEW_SOURCE_DETAILS_TIMEOUT_MS } from '@/lib/preview-image';

const meta = vi.hoisted(() =>
  vi.fn<(bucket: string, key: string, signal?: AbortSignal) => Promise<unknown>>(),
);
vi.mock('@/lib/api-client', () => ({ api: { storage: { getObjectMeta: meta } } }));

import { useObjectMeta } from './use-storage';

let root: Root | undefined;
/** What the mounted hook last reported. */
const seen: { data?: unknown; error?: unknown } = {};

function Harness() {
  const read = useObjectMeta('assets', 'cards/a.png', { retry: false });
  useEffect(() => {
    seen.data = read.data;
    seen.error = read.error;
  });
  return null;
}

async function mount(client: QueryClient) {
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>,
    );
  });
}

/** A request that settles only through the signal it was given. */
function hanging() {
  const signals: (AbortSignal | undefined)[] = [];
  meta.mockImplementation(
    (_bucket, _key, signal) =>
      new Promise((_resolve, reject) => {
        signals.push(signal);
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
  );
  return signals;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  seen.data = undefined;
  seen.error = undefined;
  meta.mockReset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useObjectMeta has a deadline', () => {
  it('a read that never answers is aborted at the deadline, with the fixed text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const signals = hanging();
    await mount(new QueryClient());
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_SOURCE_DETAILS_TIMEOUT_MS - 1);
    });
    expect(signals[0]?.aborted).toBe(false);
    expect(seen.error).toBeFalsy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(signals[0]?.aborted).toBe(true);
    // The query reports on its own next timer turn
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect((seen.error as Error | undefined)?.message).toBe(PREVIEW_MAKER_TEXT.sourceTimedOut);
  });

  it('a request that ignores its signal is still given up at the deadline', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    meta.mockImplementation(() => new Promise(() => {}));
    await mount(new QueryClient());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_SOURCE_DETAILS_TIMEOUT_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect((seen.error as Error | undefined)?.message).toBe(PREVIEW_MAKER_TEXT.sourceTimedOut);
  });

  it('cancelling the query aborts the request', async () => {
    const signals = hanging();
    const client = new QueryClient();
    await mount(client);
    expect(signals[0]?.aborted).toBe(false);
    await act(async () => {
      await client.cancelQueries();
    });
    expect(signals[0]?.aborted).toBe(true);
  });

  it('a refusal keeps its own error, and an answer is the data; no timer is left', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    meta.mockRejectedValueOnce(new ApiError(404, 'Object not found'));
    await mount(new QueryClient());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(seen.error).toBeInstanceOf(ApiError);
    expect((seen.error as ApiError).status).toBe(404);
    await act(async () => {
      root?.unmount();
    });
    root = undefined;

    const details = { key: 'cards/a.png', size: 10, etag: 'e1', uploaded: '2026-12-01T00:00:00Z' };
    meta.mockResolvedValueOnce(details);
    await mount(new QueryClient());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(seen.data).toEqual(details);
    // The deadline was cleared with the answer: passing it changes nothing
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PREVIEW_SOURCE_DETAILS_TIMEOUT_MS);
    });
    expect(seen.data).toEqual(details);
    expect(seen.error).toBeFalsy();
  });
});
