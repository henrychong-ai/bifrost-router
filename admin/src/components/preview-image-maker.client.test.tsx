// @vitest-environment happy-dom

/**
 * The maker with the real storage client: the other maker
 * tests stub the client, so they never pass through its metadata schema.
 * Here a stored content type that is not text, or a missing size, comes
 * back from the API as it would, and the test reads the text the operator
 * actually sees.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: { API_ORIGIN: 'https://api.example.test' },
}));

import { usePreviewBuckets } from '@/lib/preview-buckets.fixture';
import { PREVIEW_MAKER_TEXT } from '@/lib/preview-image';
import { PreviewImageMaker } from './preview-image-maker';

usePreviewBuckets();

let root: Root | undefined;
let container: HTMLDivElement | undefined;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = undefined;
  container = undefined;
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

/** The meta endpoint's answer for `data`. */
const metaAnswer = (data: Record<string, unknown>) =>
  new Response(JSON.stringify({ success: true, data }), {
    headers: { 'content-type': 'application/json' },
  });

const realSetTimeout = globalThis.setTimeout;
const turn = () => new Promise(resolve => realSetTimeout(resolve, 0));
const alertText = () => document.querySelector('[role="alert"]')?.textContent ?? null;

async function createFromFile() {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <PreviewImageMaker
          file={{ bucket: 'assets', key: 'cards/annual-report.png' }}
          routePath="/annual-report"
          host="example.com"
          onCreated={() => {}}
        />
      </QueryClientProvider>,
    );
  });
  const button = [...document.body.querySelectorAll('button')].find(b =>
    b.textContent?.includes('Create image from file'),
  );
  await act(async () => {
    button?.click();
    await turn();
  });
  // The client's schema runs on a later task: wait for what the operator sees
  for (let count = 0; count < 50 && alertText() === null; count += 1) {
    await act(async () => {
      await turn();
    });
  }
}

describe('the maker reads stored metadata through the real client', () => {
  it.each([
    [
      'a stored content type that is not text',
      {
        key: 'cards/annual-report.png',
        size: 10,
        etag: 'e1',
        uploaded: '2026-11-28T00:00:00Z',
        httpMetadata: { contentType: 42 },
      },
    ],
    [
      'no size',
      {
        key: 'cards/annual-report.png',
        etag: 'e1',
        uploaded: '2026-11-28T00:00:00Z',
        httpMetadata: { contentType: 'image/png' },
      },
    ],
  ])('%s shows the fixed failure text and downloads nothing', async (_label, data) => {
    fetchMock.mockImplementation(async () => metaAnswer(data));
    await createFromFile();
    expect(alertText()).toBe(PREVIEW_MAKER_TEXT.failed);
    // Only the details were asked for: nothing was downloaded
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes('/meta/'))).toBe(true);
  });
});
