// @vitest-environment happy-dom

/** A picture of a file that is gone, and still public, is said in the dashboard */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://api.example.test' } }));

import { useAutomaticPictures, usePreviewBuckets } from '@/lib/preview-buckets.fixture';
import { PicturesLeftWarning } from './pictures-left-warning';

usePreviewBuckets();
const allowPictures = useAutomaticPictures();

const answer = vi.fn<typeof fetch>();
let root: Root;
let container: HTMLDivElement;

async function shown(): Promise<string | null> {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PicturesLeftWarning />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(async () => {
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    expect(answer).toHaveBeenCalled();
  });
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
  return container.textContent || null;
}
const KEY = 'previews/auto/v2-0123456789abcdef-fafafa-0123456789abcdef.jpg';
const says = (...pictures: object[]) =>
  answer.mockImplementation(async () => Response.json({ success: true, data: { pictures } }));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', answer);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  answer.mockReset();
  vi.unstubAllGlobals();
});

describe('the warning about pictures that are left', () => {
  it('names each, with the way to delete it', async () => {
    says({ bucket: 'files', key: KEY, left: 'stored' });
    const text = await shown();
    expect(text).toContain('A picture of a file may still be public.');
    expect(text).toContain('Delete each: open it in Storage');
    expect(text).not.toContain('a copy may be shown');
    expect(container.querySelector('[role="alert"] a')?.getAttribute('href')).toBe(
      `/storage?bucket=files&open=${encodeURIComponent(KEY)}`,
    );
    expect(String(answer.mock.lastCall?.[0])).toBe(
      'https://api.example.test/api/storage/pictures-left',
    );
  });

  it('a deleted one whose address was not cleared: that address', async () => {
    says({ bucket: 'files', key: KEY, left: 'cached-copy' });
    const text = await shown();
    expect(text).toContain(`https://files.example.com/${KEY}`);
    expect(text).not.toContain('Delete each');
  });

  it('says nothing when none is left', async () => {
    says();
    expect(await shown()).toBeNull();
  });

  it('says that it could not be checked, which is not "none"; an older Worker has no list', async () => {
    allowPictures('example.com');
    answer.mockImplementation(async () => Response.json({ success: false }, { status: 404 }));
    expect(await shown()).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(container);
    answer.mockReset();
    answer.mockImplementation(async () => Response.json({ success: false }, { status: 503 }));
    await shown();
    await vi.waitFor(() => expect(container.textContent).toContain('could not be checked'), {
      timeout: 5000,
      interval: 100,
    });
  });

  it('with pictures off, one that is left is still named, and a failed check is not', async () => {
    says({ bucket: 'files', key: KEY, left: 'stored' });
    expect(await shown()).toContain('A picture of a file may still be public.');
    await act(async () => root.unmount());
    root = createRoot(container);
    answer.mockReset();
    answer.mockImplementation(async () => Response.json({ success: false }, { status: 503 }));
    await shown();
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(2), {
      timeout: 5000,
      interval: 100,
    });
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
    expect(container.textContent).toBe('');
  });
});
