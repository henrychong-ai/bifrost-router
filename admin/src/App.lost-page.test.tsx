// @vitest-environment happy-dom

/**
 * A page whose code is gone, as after a release that came out while the tab was
 * open: the dashboard says so in the page's place, and the menu still works. The
 * real application; only the page's module fails to load.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://bifrost.example.com' } }));
vi.mock('@/pages/changelog', () => {
  throw new TypeError('Failed to fetch dynamically imported module');
});
vi.mock('@/pages/mcp', () => ({ McpPage: () => <p>The MCP page</p> }));

import App from './App';

it('says that the page has to be loaded again, and the menu opens another one', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('__APP_VERSION__', '1.0.0');
  vi.stubGlobal(
    'fetch',
    vi.fn<() => Promise<Response>>(async () => Response.json({ success: false }, { status: 404 })),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  window.history.replaceState(null, '', '/changelog');
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<App />));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector('main [role="alert"]')?.textContent).toContain(
      'This page has to be loaded again',
    );
  });
  await act(async () =>
    container.querySelector<HTMLElement>('a[href="/integrations/mcp"]')?.click(),
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.textContent).toContain('The MCP page');
  });
  expect(container.querySelector('main [role="alert"]')).toBeNull();
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
