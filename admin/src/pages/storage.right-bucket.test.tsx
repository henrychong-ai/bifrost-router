// @vitest-environment happy-dom

/**
 * A Storage dialog acts on what it was opened for (v1.51.7): the bucket and
 * file of its row, or the bucket and folder of an upload.
 *
 * After another bucket was selected, the rows of the old one stayed on screen
 * until the new listing arrived, and Delete, Rename and Replace sent their
 * keys with the new bucket's name. The page, its data hooks and the app's own
 * query client are real; only the API's storage calls are stubbed.
 */
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactNode, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClientModule from '@/lib/api-client';
import type {
  PictureLeft,
  PurgeKeyCheck,
  R2ListResponse,
  StorageListParams,
} from '@/lib/api-client';

const state = vi.hoisted(() => ({
  /** Whether `assets` is a read-only bucket. */
  assetsAccess: 'read-write' as 'read-write' | 'read-only',
  left: [] as PictureLeft[],
  purgeKey: { status: 'off' } as PurgeKeyCheck,
  list: vi.fn<(bucket: string, params?: StorageListParams) => Promise<R2ListResponse>>(),
  remove: vi.fn<(bucket: string, key: string, version?: string) => Promise<void>>(),
  rename: vi.fn<(bucket: string, oldKey: string, newKey: string) => Promise<unknown>>(),
  upload: vi.fn<(bucket: string, file: File, key: string, options?: unknown) => Promise<unknown>>(),
  children: (props: { children?: ReactNode }) => props.children,
  toast: {
    success: vi.fn<(message: string) => void>(),
    error: vi.fn<(message: string) => void>(),
    warning: vi.fn<(message: string) => void>(),
    info: vi.fn<(message: string) => void>(),
  },
}));

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://dashboard.example.com' } }));
vi.mock('@/lib/api-client', async importOriginal => {
  const actual = await importOriginal<typeof ApiClientModule>();
  const storage = {
    ...actual.storageApi,
    listBuckets: async () => [
      { name: 'files', access: 'read-write' },
      { name: 'assets', access: state.assetsAccess },
    ],
    listObjects: state.list,
    picturesLeft: async () => state.left,
    purgeCheck: async () => state.purgeKey,
    // A linked file's details: still on their way
    getObjectMeta: () => new Promise(() => {}),
    deleteObject: state.remove,
    renameObject: state.rename,
    uploadObject: state.upload,
  };
  return {
    ...actual,
    storageApi: storage,
    api: { ...actual.api, storage, routes: { ...actual.api.routes, byTarget: async () => [] } },
  };
});
vi.mock('sonner', () => ({ toast: state.toast }));
// The bucket choice as a plain button, and the row menu always open
vi.mock('@/components/ui/select', () => ({
  Select: (props: { onValueChange?: (value: string) => void; children?: ReactNode }) => (
    <div>
      <button type="button" onClick={() => props.onValueChange?.('assets')}>
        Choose assets
      </button>
      {props.children}
    </div>
  ),
  SelectContent: () => null,
  SelectItem: () => null,
  SelectTrigger: () => null,
  SelectValue: () => null,
}));
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: state.children,
  DropdownMenuContent: state.children,
  DropdownMenuTrigger: state.children,
  DropdownMenuItem: (props: { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={props.onClick}>
      {props.children}
    </button>
  ),
}));

import { ApiError } from '@/lib/api-error';
import { useAutomaticPictures } from '@/lib/preview-buckets.fixture';
import { queryClient } from '@/lib/query-client';
import { StoragePage } from './storage';

/** A listing of one folder and the files `keys`. */
const listing = (...keys: string[]): R2ListResponse => ({
  objects: keys.map(key => ({
    key,
    version: `v-${key}`,
    size: 1,
    etag: 'e',
    uploaded: '2026-11-28T00:00:00.000Z',
  })),
  delimitedPrefixes: ['docs/'],
  truncated: false,
  meta: { total: 2, count: 2, offset: 0, limit: 25, hasMore: false, totalIsExact: true },
});
const never = () => new Promise<R2ListResponse>(() => {});

let container: HTMLDivElement;
let root: Root;
let go: (to: string) => void;

function Navigator() {
  const navigate = useNavigate();
  useEffect(() => {
    go = to => void navigate(to);
  }, [navigate]);
  return null;
}

/** Turns until `done()` holds: never a fixed wait, which a busy machine outlasts. */
async function until(what: string, done: () => boolean) {
  const end = performance.now() + 4000;
  while (!done()) {
    if (performance.now() > end) throw new Error(`Not reached: ${what}`);
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
}

/** Clicks the button `text`; the `nth` of them when there are several. */
async function click(text: string, within: ParentNode = document.body, nth = 0) {
  const found = [...within.querySelectorAll('button')].filter(
    item => item.textContent?.trim() === text,
  )[nth];
  if (!found) throw new Error(`No button ${text}`);
  await act(async () => found.click());
}

const dialog = () => {
  const found = document.body.querySelector('[role="dialog"], [role="alertdialog"]');
  if (!found) throw new Error('No open dialog');
  return found;
};

/** Another page's link, or the browser's Back, selects the other bucket. */
async function selectAssets() {
  await act(async () => go('/storage?bucket=assets'));
  await until('assets selected', () => state.list.mock.lastCall?.[0] === 'assets');
}

/** Picks `file` in the open dialog's file field, as the browser does. */
async function choose(file: File) {
  const input = dialog().querySelector<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input?.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Types a new name over `from` in the open dialog and presses Rename. */
async function rename(from: string, to: string) {
  const field = [...dialog().querySelectorAll('input')].find(item => item.value === from);
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setValue?.call(field, to);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('Rename', dialog());
}

/** Closes the open dialog as Escape does, then presses `button` of the second file. */
async function openSecond(button: string) {
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  await until('no dialog', () => !document.body.querySelector('[role$="dialog"]'));
  await click(button, container, 1);
}

/** An answer, or a refusal, the test gives when it is ready. */
function heldAnswer(refusal: Error | null = null) {
  const held: { give?: () => void } = {};
  const answer = new Promise<void>((resolve, reject) => {
    held.give = () => (refusal ? reject(refusal) : resolve());
  });
  return { answer, give: () => held.give?.() };
}

const allowPictures = useAutomaticPictures();
beforeEach(async () => {
  allowPictures('example.com');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  queryClient.clear();
  // The first bucket answers; the other one's listing is still on its way
  state.assetsAccess = 'read-write';
  state.left = [];
  state.purgeKey = { status: 'off' };
  state.list.mockImplementation(bucket =>
    bucket === 'files' ? Promise.resolve(listing('logo.png', 'photo.png')) : never(),
  );
  state.remove.mockResolvedValue(undefined);
  state.rename.mockResolvedValue({});
  state.upload.mockResolvedValue({ key: 'logo.png' });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/storage']}>
          <Navigator />
          <StoragePage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await until('the first listing', () => container.textContent.includes('logo.png'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  onlineManager.setOnline(true);
  queryClient.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('says which picture could not be removed', async () => {
  state.left = [{ bucket: 'files', key: 'previews/auto/left.jpg', left: 'stored' }];
  await act(async () => queryClient.invalidateQueries());
  await until('the warning', () => container.textContent.includes('files/previews/auto/left.jpg'));
  expect(container.textContent).toContain('A picture of a file may still be public.');
});

it('says that Cloudflare refuses the purge key', async () => {
  expect(container.textContent).not.toContain('A changed file may not show at once.');
  state.purgeKey = { status: 'refused', zones: ['example.com'] };
  await act(async () => queryClient.invalidateQueries());
  await until('the warning', () =>
    container.textContent.includes('Cloudflare refuses to clear its cache for example.com.'),
  );
});

describe('Storage rows and the selected bucket', () => {
  it('shows no row of the old bucket while the new listing loads', async () => {
    await click('Choose assets');
    await until('assets selected', () => state.list.mock.lastCall?.[0] === 'assets');
    expect(state.list).toHaveBeenLastCalledWith('assets', expect.anything());
    expect(container.textContent).not.toContain('logo.png');
    expect(container.textContent).not.toContain('docs/');
    expect([...container.querySelectorAll('button')].map(item => item.textContent)).not.toContain(
      'Delete',
    );
  });

  it('keeps the rows of the same bucket while another of its folders loads', async () => {
    state.list.mockImplementation(never);
    await act(async () => {
      [...container.querySelectorAll('tr')]
        .find(item => item.textContent?.includes('docs/'))
        ?.click();
    });
    await until('docs/ asked for', () => state.list.mock.lastCall?.[1]?.prefix === 'docs/');
    expect(state.list.mock.lastCall?.[0]).toBe('files');
    expect(container.textContent).toContain('logo.png');
  });
});

describe('an open dialog when the selected bucket changes', () => {
  it('Delete names and uses the bucket the row came from', async () => {
    await click('Delete');
    await selectAssets();
    expect(dialog().textContent).toContain('logo.png from files');
    await click('Delete', dialog());
    await until('a delete', () => state.remove.mock.calls.length > 0);
    expect(state.remove.mock.calls).toEqual([['files', 'logo.png', 'v-logo.png']]);
  });

  it('Rename uses the bucket the row came from', async () => {
    await click('Edit');
    await selectAssets();
    await rename('logo.png', 'mark.png');
    await until('a rename', () => state.rename.mock.calls.length > 0);
    expect(state.rename.mock.calls).toEqual([['files', 'logo.png', 'mark.png']]);
  });

  it('Replace uses the bucket the row came from', async () => {
    await click('Edit');
    await selectAssets();
    const file = new File(['x'], 'new.png', { type: 'image/png' });
    await choose(file);
    await click('Replace', dialog());
    await until('an upload', () => state.upload.mock.calls.length > 0);
    expect(state.upload.mock.calls).toEqual([
      ['files', file, 'logo.png', { overwrite: true, expectedVersion: 'v-logo.png' }],
    ]);
  });

  it('Upload uses the bucket and folder it was opened in', async () => {
    await act(async () => {
      [...container.querySelectorAll('tr')]
        .find(item => item.textContent?.includes('docs/'))
        ?.click();
    });
    await until('docs/ asked for', () => state.list.mock.lastCall?.[1]?.prefix === 'docs/');
    await click('Upload', container);
    // A link to a file of another bucket and folder
    await act(async () => go('/storage?bucket=assets&open=img/a.png'));
    await until('img/ asked for', () => state.list.mock.lastCall?.[1]?.prefix === 'img/');
    expect(state.list.mock.lastCall?.[0]).toBe('assets');
    expect(dialog().textContent).toContain('Upload a file to files');
    const file = new File(['x'], 'new.png', { type: 'image/png' });
    await choose(file);
    await click('Upload', dialog());
    await until('an upload', () => state.upload.mock.calls.length > 0);
    expect(state.upload.mock.calls).toEqual([
      ['files', file, 'docs/new.png', { overwrite: false }],
    ]);
  });

  it('the actions follow the access of the bucket the row came from', async () => {
    state.assetsAccess = 'read-only';
    await act(async () => queryClient.refetchQueries({ queryKey: ['storage', 'buckets'] }));
    await click('Edit');
    await selectAssets();
    // The page is on the read-only bucket; the file of `files` can still be renamed
    await until('read-only shown', () => container.textContent.includes('Read-only'));
    expect(dialog().textContent).toContain('Rename');
  });

  it('a file of a read-only bucket keeps offering no change', async () => {
    state.assetsAccess = 'read-only';
    await act(async () => queryClient.refetchQueries({ queryKey: ['storage', 'buckets'] }));
    state.list.mockResolvedValue(listing('brand.png'));
    await click('Choose assets');
    await until('the assets listing', () => container.textContent.includes('brand.png'));
    // No address serves such a bucket, so there is no cache to purge either
    expect(container.textContent).not.toContain('Purge Cache');
    await click('Edit');
    await act(async () => go('/storage?bucket=files'));
    await until('files selected', () => !container.textContent.includes('Read-only'));
    expect(container.textContent).toContain('Purge Cache');
    expect(dialog().textContent).toContain('brand.png in assets');
    expect(dialog().textContent).not.toContain('Rename');
    expect(dialog().textContent).not.toContain('Purge Cache');
  });
});

describe('an answer that arrives after another dialog was opened', () => {
  it.each([
    ['answer', null],
    [
      'refusal',
      new ApiError(409, 'logo.png was changed', undefined, { code: 'STORE_OBJECT_CHANGED' }),
    ],
  ])('the %s to a delete leaves the dialog of the other file open', async (_what, refusal) => {
    const held = heldAnswer(refusal);
    state.remove.mockReturnValue(held.answer);
    await click('Delete');
    await click('Delete', dialog());
    await until('a delete', () => state.remove.mock.calls.length > 0);
    await until('its dialog closed', () => !document.body.querySelector('[role$="dialog"]'));
    await click('Delete', container, 1);
    await act(async () => held.give());
    const told = refusal ? state.toast.error : state.toast.success;
    await until('the answer shown', () => told.mock.calls.length > 0);
    expect(dialog().textContent).toContain('photo.png');
  });

  it('a rename leaves the dialog of the other file open', async () => {
    const held = heldAnswer();
    state.rename.mockReturnValue(held.answer);
    await click('Edit');
    await rename('logo.png', 'mark.png');
    await until('a rename', () => state.rename.mock.calls.length > 0);
    await openSecond('Edit');
    await act(async () => held.give());
    await until('the answer shown', () => state.toast.success.mock.calls.length > 0);
    expect(dialog().textContent).toContain('photo.png');
  });
});

describe('a new name with a hidden character', () => {
  const HIDDEN = 'report\u202efdp.exe';
  const REFUSAL = 'must not contain control or text-direction characters';

  it('is refused in the upload form as it was picked, not cleaned without a word', async () => {
    await click('Upload', container);
    await choose(new File(['x'], HIDDEN));
    expect(dialog().textContent).toContain(REFUSAL);
    await click('Upload', dialog());
    expect(state.upload).not.toHaveBeenCalled();
    // Another file takes its place
    await choose(new File(['x'], 'Fine Name.txt'));
    expect(dialog().textContent).not.toContain(REFUSAL);
    await click('Upload', dialog());
    await until('an upload', () => state.upload.mock.calls.length > 0);
    expect(state.upload.mock.calls[0]?.[2]).toBe('fine-name.txt');
  });

  it('is refused by a rename', async () => {
    await click('Edit');
    await rename('logo.png', HIDDEN);
    expect(dialog().textContent).toContain(REFUSAL);
    expect(state.rename).not.toHaveBeenCalled();
  });
});

describe('a bucket never read, offline', () => {
  it('says so instead of showing an empty folder', async () => {
    await act(async () => onlineManager.setOnline(false));
    await click('Choose assets');
    await until('the reason', () => container.textContent.includes('You are offline.'));
    expect(container.textContent).not.toContain('0 items');
    expect(container.textContent).not.toContain('No objects in this location');
    expect(state.list.mock.lastCall?.[0]).toBe('files');
  });
});
