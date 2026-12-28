// @vitest-environment happy-dom

/** The Storage page says when no automatic cache purge can work, and only then. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://api.example.test' } }));

import { PurgeKeyWarning } from './purge-key-warning';

const answer = vi.fn<typeof fetch>();
let root: Root;
let container: HTMLDivElement;

async function shown(): Promise<string | null> {
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PurgeKeyWarning />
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
const says = (data: object) =>
  answer.mockImplementation(async () => Response.json({ success: true, data }));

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

describe('the warning about the purge key', () => {
  it('names the zones that refuse, and what to do', async () => {
    says({ status: 'refused', zones: ['example.com', 'example.net'] });
    const text = await shown();
    expect(text).toContain('Cloudflare refuses to clear its cache for example.com, example.net.');
    expect(text).toContain("Set the Worker's secret CLOUDFLARE_API_TOKEN again");
    expect(String(answer.mock.lastCall?.[0])).toBe(
      'https://api.example.test/api/storage/purge-check',
    );
  });

  it('says that there is no key', async () => {
    says({ status: 'missing' });
    expect(await shown()).toContain("The Worker has no key to clear Cloudflare's cache.");
  });

  it.each(['ok', 'off', 'unknown'])('says nothing for %s', async status => {
    says({ status, zones: ['example.com'] });
    expect(await shown()).toBeNull();
  });

  it('says nothing when the check itself fails, as with an older Worker, and asks once', async () => {
    answer.mockImplementation(async () => Response.json({ success: false }, { status: 404 }));
    expect(await shown()).toBeNull();
    expect(answer).toHaveBeenCalledOnce();
  });
});
