// @vitest-environment happy-dom

/**
 * The reads that try once more: a final answer is asked once, any other
 * failure twice. The real hooks, over a stubbed fetch.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://bifrost.example.com' } }));

import { useBackupHealth } from './use-backup-health';
import { useChangelog } from './use-changelog';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('a read that tries once more', () => {
  it.each([
    ['the backup card', 400, 1, () => void useBackupHealth()],
    ['the backup card', 503, 2, () => void useBackupHealth()],
    ['the changelog', 404, 1, () => void useChangelog()],
    ['the changelog', 503, 2, () => void useChangelog()],
  ])('%s, answered %i, asks %i time(s)', async (_name, status, asked, useRead) => {
    const fetched = vi.fn<() => Promise<Response>>(async () => new Response('<html>', { status }));
    vi.stubGlobal('fetch', fetched);
    const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    const Probe = () => {
      useRead();
      return null;
    };
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(client.getQueryCache().getAll()[0]?.state.status).toBe('error');
    });
    expect(fetched).toHaveBeenCalledTimes(asked);
  });
});
