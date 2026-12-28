// @vitest-environment happy-dom

/**
 * The Storage page after an upload or a Replace whose 2xx answer could not
 * be read: the file may have been stored, so the page says
 * to check the list before uploading again, and the real upload hook reloads
 * the Storage lists. The other data hooks are stubbed; the upload hook and
 * the page are real.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as UseStorageModule from '@/hooks/use-storage';
import type * as ApiClientModule from '@/lib/api-client';

const state = vi.hoisted(() => ({
  upload: vi.fn<(bucket: string, file: File, key: string, options?: unknown) => Promise<unknown>>(),
  toastError: vi.fn<(message: string) => unknown>(),
  /** A mutation hook's result: never called by these tests. */
  mutation: () => ({
    mutateAsync: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    mutate: vi.fn<(...args: unknown[]) => void>(),
    isPending: false,
  }),
  listing: {
    objects: [
      {
        key: 'docs/report.pdf',
        size: 10,
        etag: 'e1',
        version: 'v1',
        uploaded: '2026-11-28T00:00:00.000Z',
        httpMetadata: { contentType: 'application/pdf' },
      },
    ],
    delimitedPrefixes: [] as string[],
    truncated: false,
    meta: { total: 1, count: 1, offset: 0, limit: 25, hasMore: false, totalIsExact: true },
  },
}));

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://api.example.test' } }));
vi.mock('@/lib/api-client', async importOriginal => {
  const actual = await importOriginal<typeof ApiClientModule>();
  return {
    ...actual,
    api: { ...actual.api, storage: { uploadObject: state.upload } },
    // What a Replace without a definite answer reads next
    storageApi: { ...actual.storageApi, getObjectMeta: async () => state.listing.objects[0] },
  };
});

vi.mock('@/hooks', async () => {
  const storage = await vi.importActual<typeof UseStorageModule>('@/hooks/use-storage');
  return {
    storageKeys: storage.storageKeys,
    useStorageBuckets: () => ({
      data: [{ name: 'files', access: 'read-write' }],
      isLoading: false,
    }),
    useStorageObjects: () => ({ data: state.listing, isLoading: false, error: null }),
    useDeleteObject: state.mutation,
    useMoveObject: state.mutation,
    usePurgeCache: state.mutation,
    useRenameObject: state.mutation,
    useSetObjectComment: state.mutation,
    useUpdateObjectMetadata: state.mutation,
    // The real hook: its reload after an unreadable answer is what is checked
    useUploadObject: storage.useUploadObject,
    useRoutesByTarget: () => ({ data: [], isLoading: false }),
    usedAsPreviewImage: () => false,
  };
});
vi.mock('@/components/pictures-left-warning', () => ({ PicturesLeftWarning: () => null }));
vi.mock('@/components/purge-key-warning', () => ({ PurgeKeyWarning: () => null }));
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn<(...args: unknown[]) => unknown>(),
    error: state.toastError,
    warning: vi.fn<(...args: unknown[]) => unknown>(),
    info: vi.fn<(...args: unknown[]) => unknown>(),
  },
}));

import { UPLOAD_ANSWER_UNREADABLE } from '@/hooks/use-storage';
import { ApiError, MalformedAnswerError } from '@/lib/api-error';
import { StoragePage } from './storage';

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  state.upload.mockReset();
  state.toastError.mockReset();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/storage']}>
          <StoragePage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

const buttonByText = (text: string) => {
  const found = [...document.body.querySelectorAll('button')].find(
    candidate => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`No button ${text}`);
  return found;
};

/** Picks `file` in `input`, as the browser does. */
async function choose(input: HTMLInputElement, file: File) {
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

/** Real task turns until `done()` holds. */
async function until(done: () => boolean) {
  for (let count = 0; count < 50 && !done(); count += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 0));
    });
  }
}

const card = () => new File(['x'], 'card.png', { type: 'image/png' });

async function uploadThroughDialog() {
  await render();
  await act(async () => buttonByText('Upload').click());
  const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input[type="file"]');
  if (!input) throw new Error('No file input in the upload dialog');
  await choose(input, card());
  // The dialog's own Upload button, not the page's
  const submit = [...document.body.querySelectorAll('[role="dialog"] button')].find(
    candidate => candidate.textContent?.trim() === 'Upload',
  );
  if (!(submit instanceof HTMLButtonElement)) throw new Error('No Upload button in the dialog');
  await act(async () => submit.click());
}

async function replaceThroughDetails() {
  await render();
  const row = [...container.querySelectorAll('tr')].find(candidate =>
    candidate.textContent?.includes('report.pdf'),
  );
  await act(async () => row?.click());
  const inputs = [
    ...document.body.querySelectorAll<HTMLInputElement>('[role="dialog"] input[type="file"]'),
  ];
  const input = inputs.at(-1);
  if (!input) throw new Error('No Replace file input');
  await choose(input, card());
  await act(async () => buttonByText('Replace').click());
}

describe('Storage: an upload answer that cannot be read', () => {
  it.each([
    ['Upload', uploadThroughDialog],
    ['Replace', replaceThroughDetails],
  ])('%s says to check the list and reloads it', async (_label, act_) => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    state.upload.mockRejectedValue(new MalformedAnswerError());
    await act_();
    await until(() => state.toastError.mock.calls.length > 0);
    expect(state.upload).toHaveBeenCalledTimes(1);
    expect(state.toastError).toHaveBeenCalledWith(UPLOAD_ANSWER_UNREADABLE);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['storage'] });
  });

  it.each([
    ['Upload', uploadThroughDialog, 'Upload failed: Bucket is read-only: files'],
    ['Replace', replaceThroughDetails, 'Replace failed: Bucket is read-only: files'],
  ])('%s refused by the server keeps its own text and reloads nothing', async (_l, act_, text) => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    state.upload.mockRejectedValue(new ApiError(403, 'Bucket is read-only: files'));
    await act_();
    await until(() => state.toastError.mock.calls.length > 0);
    expect(state.toastError).toHaveBeenCalledWith(text);
    expect(invalidate).not.toHaveBeenCalled();
  });

  // A 5xx can follow a stored upload
  it.each([
    ['Upload', uploadThroughDialog],
    ['Replace', replaceThroughDetails],
  ])('%s without a definite answer says so and reloads the list', async (action, act_) => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    state.upload.mockRejectedValue(new ApiError(500, 'Server error'));
    await act_();
    await until(() => state.toastError.mock.calls.length > 0);
    expect(state.toastError).toHaveBeenCalledWith(
      `${action} could not be confirmed: it may have gone through. The list is reloading; check it before you try again.`,
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['storage'] });
  });
});
