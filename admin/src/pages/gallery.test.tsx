// @vitest-environment happy-dom

/** The Link Gallery page: states, switches, and the preview frame. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gallery } from '@/lib/api-client';

const mocks = vi.hoisted(() => ({
  query: {} as Record<string, unknown>,
  preview: {} as Record<string, unknown>,
  mutate: vi.fn<(...args: unknown[]) => void>(),
  setFilters: vi.fn<(filters: object) => void>(),
  toastError: vi.fn<(text: string) => void>(),
}));
vi.mock('@/context', () => ({
  useRoutesFilters: () => ({ filters: {}, setFilters: mocks.setFilters }),
}));
vi.mock('sonner', () => ({
  toast: { error: mocks.toastError, success: vi.fn<(text: string) => void>() },
}));
vi.mock('@/lib/api-client', () => ({ api: {} }));
vi.mock('@/hooks/use-gallery', () => ({
  useGalleries: () => mocks.query,
  useGalleryPreview: () => mocks.preview,
  useUpdateGallerySettings: () => ({ mutate: mocks.mutate, isPending: false }),
}));

import { ApiError } from '@/lib/api-error';
import { GalleryPage } from './gallery';

const gallery = (overrides: Partial<Gallery> = {}): Gallery => ({
  domain: 'links.example.com',
  settings: { enabled: false, indexable: false },
  rootLinkEnabled: false,
  links: [
    {
      path: '/pack',
      title: 'Onboarding pack',
      description: null,
      group: 'forms',
      kind: 'form',
      featured: true,
    },
  ],
  omitted: 0,
  pending: 0,
  ...overrides,
});
const ON = { enabled: true, indexable: false };
const loaded = (...galleries: Gallery[]) => {
  mocks.query = {
    data: galleries,
    error: null,
    isPending: false,
    isFetching: false,
    refetch: vi.fn<() => Promise<unknown>>(),
  };
};

let root: Root;
let container: HTMLDivElement;
async function render() {
  await act(async () =>
    root.render(
      <MemoryRouter>
        <GalleryPage />
      </MemoryRouter>,
    ),
  );
}
const switches = () => [...container.querySelectorAll<HTMLButtonElement>('[role="switch"]')];
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent?.trim()) === name,
  )!;
const click = (element: HTMLElement) => act(async () => element.click());

beforeEach(() => {
  mocks.preview = {};
  mocks.mutate.mockClear();
  mocks.setFilters.mockClear();
  mocks.toastError.mockClear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('GalleryPage', () => {
  it.each([
    ['Off', gallery(), 'do not get this page'],
    ['Live', gallery({ settings: ON }), 'Anyone can open this page'],
    ['Hidden', gallery({ settings: ON, rootLinkEnabled: true }), 'The link at / answers'],
    ['Empty', gallery({ settings: ON, links: [] }), 'No link is on this page yet'],
    ['Empty', gallery({ settings: ON, links: [], pending: 1 }), 'cannot be shown right now'],
  ])('says what visitors get: %s', async (label, item, text) => {
    loaded(item);
    await render();
    expect(container.querySelector('[data-slot="badge"]')?.textContent).toBe(label);
    expect(container.textContent).toContain(text);
  });

  it('says which links the page leaves out, and which are still being updated', async () => {
    loaded(gallery({ omitted: 2, pending: 1 }));
    await render();
    expect(container.textContent).toContain('Links of this page (4)');
    expect(container.textContent).toContain('The page is full: 2 more marked links are not shown');
    expect(container.textContent).toContain('1 link is being updated');
  });

  it('asks before a page goes live or open to search engines, and not before it goes off', async () => {
    loaded(gallery());
    await render();
    await click(switches()[0]!);
    expect(mocks.mutate).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Show the gallery at links.example.com?');
    await click(button('Cancel'));
    expect(mocks.mutate).not.toHaveBeenCalled();
    await click(switches()[1]!);
    await click(button('Switch on'));
    expect(mocks.mutate.mock.calls[0]?.[0]).toEqual({
      domain: 'links.example.com',
      changes: { indexable: true },
    });
    loaded(gallery({ settings: ON }));
    await render();
    await click(switches()[0]!);
    expect(mocks.mutate.mock.calls[1]?.[0]).toEqual({
      domain: 'links.example.com',
      changes: { enabled: false },
    });
  });

  it('has the two switches and no other', async () => {
    loaded(gallery());
    await render();
    expect(switches().map(({ disabled }) => disabled)).toEqual([false, false]);
    expect(container.textContent).not.toMatch(/statistics|administrator/i);
  });

  it('opens the Routes page on a listed link', async () => {
    loaded(gallery());
    await render();
    const link = [...container.querySelectorAll('a')].find(
      ({ textContent }) => textContent === 'Onboarding pack',
    )!;
    expect(link.getAttribute('href')).toBe('/routes');
    await click(link);
    expect(mocks.setFilters).toHaveBeenCalledWith({
      domain: 'links.example.com',
      search: '/pack',
    });
  });

  it('says why a switch was not saved, and when it may have been', async () => {
    loaded(gallery({ settings: ON }));
    await render();
    await click(switches()[0]!);
    const options = mocks.mutate.mock.calls[0]?.[1] as { onError: (error: Error) => void };
    options.onError(new ApiError(400, 'Not this one'));
    expect(mocks.toastError).toHaveBeenLastCalledWith('Nothing was changed: Not this one');
    options.onError(new ApiError(502, 'Bad gateway'));
    expect(mocks.toastError).toHaveBeenLastCalledWith(
      expect.stringContaining('Could not confirm the change'),
    );
  });

  it('shows the page in a frame without scripts, and says when it holds samples', async () => {
    loaded(gallery());
    mocks.preview = {
      data: { domain: 'links.example.com', html: '<head></head><p>Page</p>', sample: true },
      isFetching: false,
    };
    await render();
    await click(button('Preview links.example.com'));
    const frame = document.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-popups allow-popups-to-escape-sandbox');
    expect(frame.getAttribute('srcdoc')).toContain('<p>Page</p>');
    expect(document.body.textContent).toContain('the page shows samples');
    await click(button('Phone'));
    expect(document.querySelector('iframe')?.style.width).toBe('390px');
  });

  it('says that the galleries could not be read, never that there are none', async () => {
    const refetch = vi.fn<() => Promise<unknown>>(async () => undefined);
    mocks.query = {
      data: undefined,
      error: new ApiError(500, 'Database away'),
      isPending: false,
      isFetching: false,
      refetch,
    };
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'The link galleries could not be read.',
    );
    await click(button('Try again'));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('says how a domain gets a gallery while none can have one, as shipped', async () => {
    loaded();
    await render();
    expect(container.textContent).toContain('No domain can have a gallery yet');
    expect(container.textContent).toContain('GALLERY_SITES');
  });
});
