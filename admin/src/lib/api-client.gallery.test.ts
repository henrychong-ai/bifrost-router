/** The link-gallery calls, and the note a route write may carry. */
import { afterEach, describe, expect, it, vi } from 'vitest';

const { info } = vi.hoisted(() => ({ info: vi.fn<(text: string) => void>() }));
vi.mock('sonner', () => ({ toast: { info } }));
vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://api.example.test' } }));

import { api } from './api-client';

const domain = 'links.example.com';
const settings = { enabled: true, indexable: false };

function stubAnswer(body: unknown) {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json(body));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const asked = (mock: ReturnType<typeof stubAnswer>) => {
  const [url, init] = mock.mock.calls[0] ?? [];
  return { url: String(url), method: init?.method ?? 'GET', body: init?.body };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('api.gallery', () => {
  it('lists the galleries', async () => {
    const gallery = {
      domain,
      settings,
      rootLinkEnabled: false,
      links: [
        { path: '/a', title: 'A', description: null, group: 'forms', kind: 'pdf', featured: false },
      ],
      omitted: 0,
      pending: 0,
    };
    const mock = stubAnswer({ success: true, data: { galleries: [gallery] } });
    expect(await api.gallery.list()).toEqual([gallery]);
    expect(asked(mock).url).toBe('https://api.example.test/api/gallery');
    // An answer of another shape is an error, never an empty list
    stubAnswer({ success: true, data: {} });
    await expect(api.gallery.list()).rejects.toThrow(/galleries/);
  });

  it('draws one page', async () => {
    const page = { domain, html: '<p>', sample: true };
    const mock = stubAnswer({ success: true, data: page });
    expect(await api.gallery.preview(domain)).toEqual(page);
    expect(asked(mock).url).toContain(`/api/gallery/preview?domain=${domain}`);
  });

  it('changes only the switch it names', async () => {
    const mock = stubAnswer({ success: true, data: settings });
    expect(await api.gallery.updateSettings(domain, { enabled: true })).toEqual(settings);
    expect(asked(mock)).toEqual({
      url: `https://api.example.test/api/gallery/settings?domain=${domain}`,
      method: 'PUT',
      body: '{"enabled":true}',
    });
  });
});

describe('the note of a route write', () => {
  const route = { path: '/a', type: 'redirect', target: 'https://example.com/' };
  const data = { ...route, galleryNote: 'Follows later' };
  const input = { type: 'redirect' as const, path: '/a', target: 'https://example.com/' };

  it.each<[string, () => Promise<unknown>]>([
    ['create', () => api.routes.create(input, domain)],
    ['update', () => api.routes.update('/a', { enabled: false }, domain)],
    ['delete', () => api.routes.delete('/a', domain)],
    ['migrate', () => api.routes.migrate('/a', '/b', domain)],
    ['transfer', () => api.routes.transfer('/a', domain, 'user1.example.com')],
  ])('%s shows it once, and says nothing without one', async (_name, write) => {
    stubAnswer({ success: true, data });
    await write();
    expect(info).toHaveBeenCalledExactlyOnceWith('Follows later');
    info.mockClear();
    stubAnswer({ success: true, data: route });
    await write();
    expect(info).not.toHaveBeenCalled();
  });
});
