// @vitest-environment happy-dom
/** A page that cannot be loaded or drawn says so, and the rest stays. */
import { act, lazy, type ReactNode, Suspense } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadPageCode, PageCodeError } from '@/lib/page-code';
import { PageBoundary } from './page-boundary';

let container: HTMLDivElement;
let root: Root;
let online = true;
const connection = (now: boolean) =>
  act(async () => {
    online = now;
    window.dispatchEvent(new Event(now ? 'online' : 'offline'));
  });
const reload = vi.fn<() => void>();
const SECRET = "Cannot read properties of undefined (reading 'planted')";

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  online = true;
  vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
  vi.spyOn(window.location, 'reload').mockImplementation(reload.mockClear());
  // React reports what a boundary caught there
  vi.spyOn(console, 'error').mockImplementation(() => {});
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const Lost = () => {
  const Page = lazy(async () => ({
    default: await loadPageCode<() => ReactNode>(() => Promise.reject(new TypeError(SECRET))),
  }));
  return Page;
};
const Broken = () => {
  throw new Error(SECRET);
};
const render = (page: ReactNode, key = '/a', inPlace = true) =>
  act(async () =>
    root.render(
      <>
        <nav>
          <button type="button">Menu</button>
        </nav>
        <Suspense fallback="loading">
          <PageBoundary key={key} inPlace={inPlace}>
            {page}
          </PageBoundary>
        </Suspense>
      </>,
    ),
  );
const alert = () => container.querySelector('[role="alert"]');
const button = () => alert()?.querySelector('button');

describe('PageBoundary', () => {
  it('a page whose code is gone: says so in its place, and reloads only on the button', async () => {
    const Page = Lost();
    await render(<p>Page A</p>);
    const menu = container.querySelector<HTMLElement>('nav button')!;
    menu.focus();
    await render(<Page />, '/b');
    expect(alert()?.textContent).toContain('Most likely a new version of the dashboard is out.');
    expect(container.querySelector('nav')).not.toBeNull();
    expect(document.activeElement).toBe(menu);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => button()!.click());
    expect(reload).toHaveBeenCalledOnce();
    // Another page of the menu starts afresh
    await render(<p>Page C</p>, '/c');
    expect(alert()).toBeNull();
    expect(container.textContent).toContain('Page C');
  });

  it('offline: says that, and offers the reload only when the connection is back', async () => {
    const Page = Lost();
    await connection(false);
    await render(<Page />);
    expect(alert()?.textContent).toContain('You are offline');
    expect(alert()?.textContent).not.toContain('new version');
    expect(button()).toBeNull();
    await connection(true);
    expect(alert()?.textContent).toContain('You were offline when you opened it.');
    expect(alert()?.textContent).not.toContain('new version');
    expect(button()?.textContent).toBe('Reload');
    // The connection may go again before the button is pressed
    await connection(false);
    expect(button()).toBeNull();
  });

  it.each([true, false])(
    'an error while a page is drawn (in place %s): a fixed text, never the error',
    async inPlace => {
      await render(<Broken />, '/a', inPlace);
      expect(alert()?.textContent).toContain('This page cannot be shown');
      expect(alert()?.textContent?.includes('Feedback button')).toBe(inPlace);
      expect(container.textContent).not.toContain('planted');
      expect(button()?.textContent).toBe('Reload');
      await connection(false);
      expect(alert()?.textContent).toContain('Connect, then reload it here.');
      expect(button()).toBeNull();
    },
  );
});

describe('loadPageCode', () => {
  it('gives the page, or one kind of error with the reason kept out of its text', async () => {
    await expect(loadPageCode(async () => 'page')).resolves.toBe('page');
    const failure = await loadPageCode(() => Promise.reject(new Error(SECRET))).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PageCodeError);
    expect(failure).toMatchObject({ offline: false, cause: new Error(SECRET) });
    expect(String(failure)).not.toContain('planted');
  });
});
