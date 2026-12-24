// @vitest-environment happy-dom

/**
 * The route dialog's link-gallery section, with only the data hooks mocked:
 * what it shows, what a save sends, and that typing never takes a mark off.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGalleryDomains } from '@/lib/galleries.fixture';
import type { Route } from '@/lib/schemas';

type Send = (variables: Record<string, unknown>) => Promise<unknown>;
const state = vi.hoisted(() => ({
  update: vi.fn<(variables: Record<string, unknown>) => Promise<unknown>>(),
  create: vi.fn<(variables: Record<string, unknown>) => Promise<unknown>>(),
  migrate: vi.fn<(variables: Record<string, unknown>) => Promise<unknown>>(),
  routes: [] as unknown[],
}));
const toasts = vi.hoisted(() => ({
  success: vi.fn<(message: string) => void>(),
  error: vi.fn<(message: string) => void>(),
  warning: vi.fn<(message: string) => void>(),
}));
vi.mock('@/hooks', () => {
  const write = (mutateAsync: Send) => () => ({ mutateAsync, isPending: false });
  const unused = write(vi.fn<Send>());
  return {
    routeKeys: { list: (...args: unknown[]) => ['routes', ...args] },
    useRoutes: () => ({
      data: {
        routes: state.routes,
        invalidRoutes: [],
        total: state.routes.length,
        offset: 0,
        hasMore: false,
      },
      isLoading: false,
    }),
    useCreateRoute: write(state.create),
    useUpdateRoute: write(state.update),
    useMigrateRoute: write(state.migrate),
    useDeleteRoute: unused,
    useToggleRoute: unused,
    useTransferRoute: unused,
    useCreateQr: unused,
    useObjectMeta: () => ({ data: undefined, error: null }),
    useQrCodes: () => ({ data: undefined }),
    useDebounce: <T,>(value: T) => value,
    usePrefetchAllDomainRoutes: () => undefined,
    usePendingRouteView: () => ({
      version: 0,
      project: (list: unknown) => list,
      projectRows: (rows: unknown) => rows,
    }),
    usePendingRouteAdmission: () => ({ version: 0, isPending: () => false }),
  };
});
vi.mock('@/context', () => ({
  SUPPORTED_DOMAINS: ['example.com', 'links.example.com'],
  useRoutesFilters: () => ({ filters: {}, setFilters: vi.fn<() => void>() }),
}));
vi.mock('@/components/link-preview', () => ({ LinkPreview: () => null }));
vi.mock('sonner', () => ({ toast: toasts }));

import { RoutesPage } from './routes';

const DOMAIN = 'links.example.com';
useGalleryDomains(DOMAIN);

/** A target no visitor may be shown. */
const PRIVATE_TARGET = 'https://dash.your-tailnet.ts.net/x';
const plain = (overrides: Partial<Route> = {}): Route => ({
  path: '/pack',
  domain: DOMAIN,
  type: 'redirect',
  target: 'https://example.com/pack',
  createdAt: 1,
  updatedAt: 1,
  ...overrides,
});
const marked = (overrides: Partial<Route> = {}) =>
  plain({ showInGallery: true, galleryTitle: 'Speaker pack', ...overrides });

let root: Root;
let container: HTMLDivElement;

/** The Routes page; with `route`, its edit dialog open. */
async function open(route?: Route) {
  state.routes = route ? [route] : [];
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter
          initialEntries={[{ pathname: '/routes', state: route ? { editRoute: route } : null }]}
        >
          <RoutesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}
const button = (text: string) => {
  const found = [...document.querySelectorAll('button')].filter(
    item => item.textContent?.trim() === text,
  );
  return found.at(-1)!;
};
const click = (element: HTMLElement) => act(async () => element.click());
const input = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;
async function type(id: string, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setValue?.call(input(id), value);
    input(id).dispatchEvent(new Event('input', { bubbles: true }));
  });
}
/** Pick an option of the dialog's select labelled `label`. */
async function choose(label: string, option: string) {
  const dialog = document.querySelector('[role="dialog"]')!;
  const trigger = [...dialog.querySelectorAll('label')]
    .find(node => node.textContent?.trim() === label)
    ?.parentElement?.querySelector<HTMLElement>('[role="combobox"]');
  await act(async () =>
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    ),
  );
  const items = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  await click(items.find(node => node.textContent?.trim().startsWith(option))!);
}
const gallerySwitch = () => document.querySelector<HTMLButtonElement>('#showInGallery');
const isMarked = () => gallerySwitch()?.getAttribute('aria-checked') === 'true';
const sent = () => state.update.mock.calls[0]?.[0]?.['data'];
/** Empty a field from its end, then write `value`, one character at a time. */
async function retype(id: string, value: string) {
  for (let text = input(id).value; text !== ''; ) {
    text = text.slice(0, -1);
    await type(id, text);
    expect(isMarked()).toBe(true);
  }
  for (let end = 1; end <= value.length; end += 1) {
    await type(id, value.slice(0, end));
    expect(isMarked()).toBe(true);
  }
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.update.mockReset().mockResolvedValue({});
  state.create.mockReset().mockResolvedValue({});
  state.migrate.mockReset().mockImplementation(async () => marked({ path: '/press' }));
  for (const toast of Object.values(toasts)) toast.mockReset();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe('the link-gallery section of the route dialog', () => {
  it('needs a title, then sends the switch and the texts', async () => {
    await open(plain());
    expect(input('galleryTitle')).toBeNull();
    await click(gallerySwitch()!);
    expect(button('Update').disabled).toBe(true);
    expect(document.body.textContent).toContain('Add the title visitors will read');
    await type('galleryTitle', 'Speaker pack');
    await click(button('Update'));
    expect(sent()).toMatchObject({ showInGallery: true, galleryTitle: 'Speaker pack' });
  });

  it('marks a listed link in the list; switching it off sends the switch alone', async () => {
    await open(marked());
    expect(container.textContent).toContain('Marked for gallery');
    await click(gallerySwitch()!);
    await click(button('Update'));
    expect(sent()).toEqual({ showInGallery: false });
  });

  it('a link that can never be listed says why and cannot be switched on', async () => {
    await open(plain({ target: PRIVATE_TARGET }));
    expect(gallerySwitch()?.disabled).toBe(true);
    expect(document.body.textContent).toContain('a private network cannot be listed');
  });

  it('retyping the target keeps the mark at every character, and saves only the target', async () => {
    await open(marked());
    await retype('target', 'https://example.org/new');
    await click(button('Update'));
    expect(sent()).toEqual({ target: 'https://example.org/new' });
    expect(toasts.warning).not.toHaveBeenCalled();
  });

  it('retyping the path keeps the mark, and moves the link with it', async () => {
    await open(marked());
    await retype('path', '/press');
    await click(button('Update'));
    await click(button('Migrate Route'));
    expect(state.migrate).toHaveBeenCalledWith(expect.objectContaining({ newPath: '/press' }));
    expect(JSON.stringify(state.migrate.mock.calls)).not.toMatch(/gallery/i);
  });

  it('says why while the target is private; a save then takes the mark off, and says so', async () => {
    await open(marked());
    await type('target', PRIVATE_TARGET);
    expect(isMarked()).toBe(true);
    expect(document.body.textContent).toContain('Saved like this, the link is not in the gallery.');
    expect(toasts.warning).not.toHaveBeenCalled();
    await click(button('Update'));
    expect(sent()).toEqual({ target: PRIVATE_TARGET, showInGallery: false });
    expect(toasts.warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('This save goes without the gallery.'),
    );
  });

  it('a new link that cannot be listed is made without the gallery, and that is said', async () => {
    await open();
    await click(button('New Route'));
    await choose('Domain', DOMAIN);
    await type('path', '/pack');
    await type('target', 'https://example.com/pack');
    await click(gallerySwitch()!);
    await type('galleryTitle', 'Speaker pack');
    await type('target', PRIVATE_TARGET);
    await click(button('Create'));
    const data = (state.create.mock.calls[0]?.[0]?.['data'] ?? {}) as Record<string, unknown>;
    expect(data).toMatchObject({ path: '/pack', target: PRIVATE_TARGET });
    expect(
      Object.keys(data).filter(key => /gallery/i.test(key) && data[key] !== undefined),
    ).toEqual([]);
    expect(toasts.warning).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining('This save goes without the gallery.'),
    );
  });

  it('is not offered on a domain without a gallery', async () => {
    await open(plain({ domain: 'example.com' }));
    expect(gallerySwitch()).toBeNull();
    expect(input('target').value).toBe('https://example.com/pack');
  });
});
