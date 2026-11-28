// @vitest-environment happy-dom

/**
 * An upload whose 2xx answer cannot be read may have stored the file
 * the Storage lists are reloaded then too, and the page
 * says to check the list before uploading again. A definite refusal reloads
 * nothing.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, MalformedAnswerError } from '@/lib/api-error';

const upload = vi.hoisted(() =>
  vi.fn<(bucket: string, file: File, key: string, options?: unknown) => Promise<unknown>>(),
);
vi.mock('@/lib/api-client', () => ({ api: { storage: { uploadObject: upload } } }));

import { UPLOAD_ANSWER_UNREADABLE, useUploadObject } from './use-storage';

let root: Root | undefined;
/** The mounted hook's upload, set by the harness after it renders. */
const handle: { run?: (file: File) => Promise<unknown> } = {};

function Harness() {
  const mutation = useUploadObject();
  useEffect(() => {
    handle.run = file => mutation.mutateAsync({ bucket: 'files', file, key: 'a.png' });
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

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  handle.run = undefined;
  upload.mockReset();
  vi.unstubAllGlobals();
});

const file = () => new File(['x'], 'a.png', { type: 'image/png' });

describe('useUploadObject after an answer it cannot read', () => {
  it('reloads the Storage lists', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    upload.mockRejectedValue(new MalformedAnswerError());
    await mount(client);
    await act(async () => {
      await handle.run?.(file()).catch(() => {});
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['storage'] });
  });

  it('a definite refusal reloads nothing', async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    upload.mockRejectedValue(
      new ApiError(409, 'exists', undefined, { code: 'STORE_OBJECT_EXISTS' }),
    );
    await mount(client);
    await act(async () => {
      await handle.run?.(file()).catch(() => {});
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('the page text tells the operator to check the list', () => {
    expect(UPLOAD_ANSWER_UNREADABLE).toBe(
      "The upload's answer could not be read; check the list before uploading again.",
    );
  });
});
