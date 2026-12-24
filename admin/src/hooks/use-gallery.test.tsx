// @vitest-environment happy-dom

/** The gallery hooks: what they read, and when a switch reads the list again. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api-error';

const gallery = vi.hoisted(() => ({
  list: vi.fn<() => Promise<unknown[]>>(async () => []),
  preview: vi.fn<(domain: string) => Promise<unknown>>(async domain => ({
    domain,
    html: '',
    sample: true,
  })),
  updateSettings: vi.fn<(domain: string, changes: object) => Promise<unknown>>(),
}));
vi.mock('@/lib/api-client', () => ({ api: { gallery } }));

import { useGalleries, useGalleryPreview, useUpdateGallerySettings } from './use-gallery';

let root: Root;
const latest: { save?: ReturnType<typeof useUpdateGallerySettings> } = {};
function Probe({ domain }: { domain: string | null }) {
  useGalleries();
  useGalleryPreview(domain);
  const save = useUpdateGallerySettings();
  useEffect(() => {
    latest.save = save;
  });
  return null;
}
const render = (domain: string | null) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Probe domain={domain} />
      </QueryClientProvider>,
    ),
  );
let client: QueryClient;
beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.createElement('div'));
});
afterEach(() => act(async () => root.unmount()));

it('draws a page only once a domain is chosen', async () => {
  await render(null);
  expect(gallery.list).toHaveBeenCalledTimes(1);
  expect(gallery.preview).not.toHaveBeenCalled();
  await render('links.example.com');
  expect(gallery.preview).toHaveBeenCalledWith('links.example.com');
});

it('reads the list again after a saved or unconfirmed switch, not after a refused one', async () => {
  await render(null);
  const change = { domain: 'links.example.com', changes: { enabled: true } };
  const attempt = () =>
    act(async () => {
      await latest.save?.mutateAsync(change).catch(() => {});
    });
  gallery.updateSettings.mockRejectedValueOnce(new ApiError(400, 'no'));
  await attempt();
  expect(gallery.list).toHaveBeenCalledTimes(1);
  gallery.updateSettings.mockRejectedValueOnce(new ApiError(502, ''));
  await attempt();
  expect(gallery.list).toHaveBeenCalledTimes(2);
  gallery.updateSettings.mockResolvedValueOnce({ enabled: true });
  await attempt();
  expect(gallery.updateSettings).toHaveBeenLastCalledWith('links.example.com', { enabled: true });
  expect(gallery.list).toHaveBeenCalledTimes(3);
});
