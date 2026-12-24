// @vitest-environment happy-dom

/**
 * The menu on a phone: choosing a page closes it and gives the page the focus.
 * The real sidebar and router; only the width of the screen is said to be small.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const screen = vi.hoisted(() => ({ mobile: false }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => screen.mobile }));

import { SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar';
import { AppSidebar } from './app-sidebar';
import { PAGE_REGION_ID } from './nav-items';

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('__APP_VERSION__', '1.0.0');
  screen.mobile = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function Probe() {
  const { state } = useSidebar();
  return <output>{`${useLocation().pathname} ${state}`}</output>;
}
const menu = () => document.querySelector('[role="dialog"]');
const page = () => document.getElementById(PAGE_REGION_ID);
const trigger = () => document.querySelector<HTMLElement>('[data-slot="sidebar-trigger"]');
const shown = () => container.querySelector('output')?.textContent;

/** Radix moves the focus a moment after the menu is gone. */
const settle = () => act(async () => void (await new Promise(done => setTimeout(done, 20))));
const render = () =>
  act(async () =>
    root.render(
      <MemoryRouter initialEntries={['/routes']}>
        <SidebarProvider>
          <AppSidebar />
          <SidebarTrigger />
          <main id={PAGE_REGION_ID} tabIndex={-1} />
          <Probe />
        </SidebarProvider>
      </MemoryRouter>,
    ),
  );
async function click(target: string | HTMLElement | null) {
  const element = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : target;
  if (!element) throw new Error(`nothing to click: ${String(target)}`);
  await act(async () => element.click());
  await settle();
}
async function openMenu() {
  trigger()?.focus();
  await click(trigger());
  expect(menu()).not.toBeNull();
}
async function escape() {
  await act(
    async () =>
      void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  await settle();
}

describe('the menu on a phone', () => {
  it.each([
    ['another page', '[role="dialog"] a[href="/storage"]', '/storage'],
    ['the page already open', '[role="dialog"] a[href="/routes"]', '/routes'],
    ['the version at the end', '[data-slot="sidebar-footer"] a[href="/changelog"]', '/changelog'],
  ])('closes when %s is chosen, and the page has the focus', async (_what, link, path) => {
    await render();
    await openMenu();
    await click(link);
    expect(menu()).toBeNull();
    expect(shown()).toContain(`${path} `);
    expect(document.activeElement).toBe(page());
  });

  it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'])(
    'stays for a click with %s, which opens another tab',
    async key => {
      await render();
      await openMenu();
      const link = document.querySelector('[role="dialog"] a[href="/storage"]');
      await act(
        async () =>
          void link?.dispatchEvent(
            new MouseEvent('click', { bubbles: true, cancelable: true, [key]: true }),
          ),
      );
      await settle();
      expect(menu()).not.toBeNull();
    },
  );

  it('gives its button the focus when it is closed with Escape, also after an earlier choice', async () => {
    await render();
    await openMenu();
    await click('[role="dialog"] a[href="/storage"]');
    await openMenu();
    await escape();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('a page chosen on a wide screen does not count later on a narrow one', async () => {
    screen.mobile = false;
    await render();
    await click('a[href="/storage"]');
    screen.mobile = true;
    await render();
    await openMenu();
    await escape();
    expect(document.activeElement).toBe(trigger());
  });
});

it('on a wide screen the sidebar and the focus stay', async () => {
  screen.mobile = false;
  await render();
  const link = container.querySelector<HTMLElement>('a[href="/storage"]');
  link?.focus();
  await click(link);
  expect(shown()).toBe('/storage expanded');
  expect(document.activeElement).toBe(link);
});
