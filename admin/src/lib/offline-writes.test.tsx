// @vitest-environment happy-dom

/**
 * A write asked for while the browser is offline fails at once and says so
 * (v1.51.7). TanStack Query held it and sent it once the connection was back,
 * without another click and also after its dialog was closed. Every write hook
 * runs here on the app's own query client and API client; only `fetch` is
 * stubbed.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as feedback from '@/hooks/use-feedback';
import * as gallery from '@/hooks/use-gallery';
import * as qr from '@/hooks/use-qr-codes';
import * as routes from '@/hooks/use-routes';
import * as storage from '@/hooks/use-storage';
import { routesApi, storageApi } from './api-client';
import { isUncertainAnswer, OfflineWriteError } from './api-error';
import { queryClient } from './query-client';
import { routeWriteFailureText } from './route-write-outcome';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://dashboard.example.com' } }));

const OFFLINE_TEXT = 'You are offline, so this change was not sent. Connect, then try again.';

const request = vi.fn<typeof fetch>();

/** What the browser does when its connection goes or comes back. */
function setOnline(online: boolean) {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  window.dispatchEvent(new Event(online ? 'online' : 'offline'));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', request);
  request.mockImplementation(async () => new Response('{"success":true}'));
});

afterEach(() => {
  setOnline(true);
  queryClient.clear();
  request.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface Write {
  mutateAsync: (variables: never) => Promise<unknown>;
}

const domain = 'example.com';
const route = { path: '/a', type: 'redirect', target: 'https://example.net/' };
const file = new File(['x'], 'a.png', { type: 'image/png' });
/** Every write hook the dashboard has, with what it is called with. */
const writes: Record<string, [() => unknown, unknown]> = {
  useUploadObject: [storage.useUploadObject, { bucket: 'files', file, key: 'a.png' }],
  useDeleteObject: [storage.useDeleteObject, { bucket: 'files', key: 'a.png' }],
  useRenameObject: [storage.useRenameObject, { bucket: 'files', oldKey: 'a', newKey: 'b' }],
  useMoveObject: [storage.useMoveObject, { bucket: 'files', key: 'a', destinationBucket: 'b' }],
  useUpdateObjectMetadata: [
    storage.useUpdateObjectMetadata,
    { bucket: 'files', key: 'a', metadata: { contentType: 'text/plain' } },
  ],
  useSetObjectComment: [
    storage.useSetObjectComment,
    { bucket: 'files', key: 'a', comment: 'note', expectedComment: null },
  ],
  usePurgeCache: [storage.usePurgeCache, { bucket: 'files', key: 'a' }],
  useCreateRoute: [routes.useCreateRoute, { data: route, domain }],
  useUpdateRoute: [routes.useUpdateRoute, { path: '/a', data: { target: 'x' }, domain }],
  useDeleteRoute: [routes.useDeleteRoute, { path: '/a', domain }],
  useToggleRoute: [routes.useToggleRoute, { path: '/a', enabled: false, domain }],
  useMigrateRoute: [routes.useMigrateRoute, { oldPath: '/a', newPath: '/b', domain }],
  useTransferRoute: [
    routes.useTransferRoute,
    { path: '/a', fromDomain: domain, toDomain: 'links.example.com' },
  ],
  useCreateQr: [qr.useCreateQr, { input: { type: 'url' }, domain }],
  useUpdateQr: [qr.useUpdateQr, { id: 'a', input: { description: 'x' }, domain }],
  useDeleteQr: [qr.useDeleteQr, { id: 'a', domain }],
  useSubmitFeedback: [feedback.useSubmitFeedback, new FormData()],
  useTriageFeedback: [feedback.useTriageFeedback, { id: 'a', patch: { status: 'triaged' } }],
  useDeleteFeedback: [feedback.useDeleteFeedback, 'a'],
  useUpdateGallerySettings: [
    gallery.useUpdateGallerySettings,
    { domain, changes: { enabled: true } },
  ],
};

describe('a write asked for offline', () => {
  it('is checked for every hook that writes', () => {
    const sources = import.meta.glob<string>('../hooks/*.ts', {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    const hooks = Object.values(sources).flatMap(source =>
      [...source.matchAll(/export function (use\w+)\([^)]*\) \{(?:(?!\n\}).)*useMutation\(/gs)].map(
        match => match[1],
      ),
    );
    expect(hooks.toSorted()).toEqual(Object.keys(writes).toSorted());
  });

  it.each(Object.entries(writes))('%s', async (_name, [useWrite, variables]) => {
    let write: Write | undefined;
    function Harness() {
      const mutation = useWrite() as Write;
      useEffect(() => {
        write = mutation;
      });
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Harness />
        </QueryClientProvider>,
      ),
    );
    setOnline(false);
    // Settled without a connection, or still held after half a second
    let outcome: unknown = 'still held';
    await act(async () => {
      await Promise.race([
        write?.mutateAsync(variables as never).then(
          () => (outcome = 'done'),
          (error: unknown) => (outcome = error),
        ),
        new Promise(resolve => setTimeout(resolve, 500)),
      ]);
    });
    await act(async () => root.unmount());
    // Back online, with the page that asked for it gone: still nothing goes out
    setOnline(true);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(request).not.toHaveBeenCalled();
    expect(outcome).toBeInstanceOf(OfflineWriteError);
    expect(outcome).toHaveProperty('message', OFFLINE_TEXT);
  });

  it('is a definite failure: the Routes page says why, never "it may have gone through"', () => {
    const error = new OfflineWriteError();
    expect(isUncertainAnswer(error)).toBe(false);
    expect(routeWriteFailureText(error, 'update', 'Failed to update route')).toBe(
      `Failed to update route: ${OFFLINE_TEXT}`,
    );
  });
});

describe('the API client offline', () => {
  it('refuses the writes that use no hook, and still sends reads', async () => {
    setOnline(false);
    await expect(storageApi.setComment('files', 'a.png', 'note', null)).rejects.toThrow(
      OFFLINE_TEXT,
    );
    await expect(storageApi.purgeCache('files', 'a.png')).rejects.toThrow(OFFLINE_TEXT);
    expect(request).not.toHaveBeenCalled();
    await routesApi.list('example.com').catch(() => {});
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['http://localhost:3001', 'http://127.0.0.1:3001', 'http://[::1]:3001'])(
    'sends a write to an API on this computer: %s',
    async origin => {
      vi.resetModules();
      vi.doMock('@/env', () => ({ env: { API_ORIGIN: origin } }));
      const local = await import('./api-client');
      setOnline(false);
      await local.storageApi.deleteObject('files', 'a.png').catch(() => {});
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it('sends a write when the browser is online', async () => {
    await storageApi.deleteObject('files', 'a.png').catch(() => {});
    expect(request).toHaveBeenCalledOnce();
  });
});
