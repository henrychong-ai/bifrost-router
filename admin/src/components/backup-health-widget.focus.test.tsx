// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BackupHealthResponse } from '@/lib/api-client';

const read = vi.hoisted(() => vi.fn<() => Promise<unknown>>());
vi.mock('@/lib/api-client', () => ({ api: { backup: { health: read } } }));

import { BackupHealthWidget } from './backup-health-widget';

const healthy = {
  status: 'healthy',
  timestamp: '',
  lastBackup: null,
  issues: [],
  checks: {},
} as unknown as BackupHealthResponse;
let client: QueryClient;
let container: HTMLDivElement;
let root: Root;
const button = () => {
  const found = container.querySelector('button');
  if (!found) throw new Error('The button is not on the page');
  return found;
};
const settle = () => act(async () => new Promise(resolve => setTimeout(resolve, 0)));
/** Until the read, the hook's own second try included, is over. */
const isIdle = async () => {
  await act(async () =>
    vi.waitFor(() => expect(button().getAttribute('aria-disabled')).toBe('false')),
  );
  await settle();
};
const press = async () => {
  await act(async () => button().click());
  await settle();
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  read.mockReset();
  // The hook itself asks once more after a failure: at once
  client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});

// The real query library and hook: the button keeps the focus from one state to the next
it.each(['never read', 'read before'])('a status %s, tried again', async before => {
  if (before === 'read before') read.mockResolvedValueOnce(healthy);
  read.mockRejectedValue(new Error('down'));
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <BackupHealthWidget />
      </QueryClientProvider>,
    ),
  );
  await isIdle();
  const kept = button();
  expect(kept.title).toBe(
    before === 'read before' ? 'Refresh backup status' : 'Retry loading backup status',
  );
  kept.focus();

  const reading = Promise.withResolvers<unknown>();
  read.mockReturnValueOnce(reading.promise);
  await press();
  expect(document.activeElement).toBe(kept);
  expect(kept.getAttribute('aria-disabled')).toBe('true');
  // happy-dom leaves the focus on a disabled button; a browser does not
  expect(kept.disabled).toBe(false);
  const reads = read.mock.calls.length;
  await press();
  expect(read).toHaveBeenCalledTimes(reads);

  await act(async () => reading.reject(new Error('still down')));
  await isIdle();
  expect(container.textContent).toContain('Failed to load backup health');
  expect(document.activeElement).toBe(kept);

  read.mockResolvedValueOnce(healthy);
  await press();
  expect(container.textContent).toContain('healthy');
  expect(document.activeElement).toBe(kept);
});
