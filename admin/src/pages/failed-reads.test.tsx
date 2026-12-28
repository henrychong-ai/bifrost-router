// @vitest-environment happy-dom

/**
 * A page that could not read something says so and offers to ask again; it
 * never shows "nothing there". The real pages and hooks, over a stubbed fetch.
 */
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://bifrost.example.com' } }));
const toast = vi.hoisted(() => ({
  success: vi.fn<(message: string) => void>(),
  error: vi.fn<(message: string) => void>(),
  warning: vi.fn<(message: string) => void>(),
}));
vi.mock('sonner', () => ({ toast }));

import { BackupHealthWidget } from '@/components/backup-health-widget';
import { FeedbackDetailDialog } from '@/components/feedback-detail-dialog';
import { FilterProvider } from '@/context/filter-context';
import { OFFLINE_READ } from '@/lib/unanswered';
import { AuditPage } from './audit';
import { ChangelogPage } from './changelog';
import { DashboardPage } from './dashboard';
import { DownloadsPage } from './downloads';
import { FeedbackPage } from './feedback';
import { ProxyPage } from './proxy';
import { QrCodesPage } from './qr-codes';
import { RedirectsPage } from './redirects';
import { RoutesPage } from './routes';
import { StoragePage } from './storage';
import { ViewsPage } from './views';

type Answer = { status?: number; body: unknown };
/** By path, or by method and path; the longest that fits is used. */
let answers: Record<string, Answer | (() => Answer | Promise<Answer>)>;
/** Every request, as `METHOD path`. */
let requests: string[];
let client: QueryClient;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  answers = {};
  requests = [];
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal(
    'fetch',
    vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
      const { pathname } = new URL(url);
      const request = `${init?.method ?? 'GET'} ${pathname}`;
      requests.push(request);
      const key = Object.keys(answers)
        .filter(prefix => pathname.startsWith(prefix) || request.startsWith(prefix))
        .toSorted((a, b) => b.length - a.length)[0];
      const found = key === undefined ? undefined : answers[key];
      const answer = typeof found === 'function' ? await found() : found;
      return Response.json(answer?.body ?? { success: false, error: 'no answer' }, {
        status: answer?.status ?? (answer ? 200 : 404),
      });
    }),
  );
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function show(page: ReactElement, path = '/') {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <FilterProvider>{page}</FilterProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}
const text = () => document.body.textContent ?? '';
const shows = (part: string) =>
  vi.waitFor(async () => {
    // First what is pending, then the check: one that fails inside act skips the update
    await act(async () => {});
    expect(text()).toContain(part);
  });
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};

/** An answer that comes when the test says so. */
function held() {
  const { promise, resolve } = Promise.withResolvers<Answer>();
  return { answer: () => promise, release: (answer: Answer) => act(async () => resolve(answer)) };
}
const refetchAll = () => act(async () => void client.invalidateQueries());

const UNREADABLE: Answer = {
  status: 503,
  body: { success: false, error: 'FEEDBACK_UNREADABLE', message: 'The database is away.' },
};

const ITEM = {
  id: 'item-1',
  shortId: 'F-1',
  type: 'bug',
  priority: 3,
  status: 'new',
  title: 'A broken link',
  description: 'It is broken',
  steps: null,
  expected: null,
  actual: null,
  context: null,
  screenshotKeys: [] as string[],
  captureKey: null,
  labels: null,
  area: null,
  assignee: null,
  triageNotes: null,
  linkedPr: null,
  externalRef: null,
  submitterEmail: null,
  submitterName: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  resolvedAt: null,
};

describe('feedback', () => {
  it('the list says that it could not be read, and reads it again on request', async () => {
    answers['/api/feedback'] = UNREADABLE;
    await show(<FeedbackPage />);
    await shows('The feedback could not be read.');
    expect(text()).toContain('The database is away.');
    expect(text()).not.toContain('No feedback matches');

    answers['/api/feedback'] = { body: { success: true, data: { feedback: [], total: 0 } } };
    await act(async () => button('Try again').click());
    await shows('No feedback matches these filters.');
    expect(text()).not.toContain('could not be read');
  });

  it('an item says so instead of loading for ever', async () => {
    answers['/api/feedback/item-1'] = UNREADABLE;
    await show(<FeedbackDetailDialog id="item-1" open onOpenChange={() => {}} />);
    await shows('This item could not be read.');
    expect(text()).toContain('Not loaded');
    expect(document.querySelector('.animate-spin')).toBeNull();
  });

  it('stays on the page, with the focus, while it tries again', async () => {
    answers['/api/feedback'] = UNREADABLE;
    await show(<FeedbackPage />);
    await shows('The feedback could not be read.');
    const second = held();
    answers['/api/feedback'] = second.answer;
    button('Try again').focus();
    await act(async () => button('Try again').click());
    await shows('Trying...');
    const trying = button('Trying...');
    expect(document.activeElement).toBe(trying);
    expect(trying.getAttribute('aria-disabled')).toBe('true');
    expect(text()).toContain('The feedback could not be read.');
    // A click meanwhile asks nothing more
    await act(async () => trying.click());
    expect(requests).toHaveLength(2);
    await second.release(UNREADABLE);
    await shows('Try again');
    expect(document.activeElement).toBe(button('Try again'));
  });

  it('says so above a list read before, and never "none" under it', async () => {
    const item = { ...ITEM, shortId: 'F-7' };
    answers['/api/feedback'] = { body: { success: true, data: { feedback: [item], total: 1 } } };
    await show(<FeedbackPage />);
    await shows('F-7');
    answers['/api/feedback'] = UNREADABLE;
    await refetchAll();
    await shows('The feedback could not be read.');
    expect(text()).toContain('F-7');
    // Over older data a second click would cancel the request and send another
    const again = held();
    answers['/api/feedback'] = again.answer;
    const sent = requests.length;
    await act(async () => button('Try again').click());
    await shows('Trying...');
    await act(async () => button('Trying...').click());
    await again.release(UNREADABLE);
    await shows('Try again');
    expect(requests).toHaveLength(sent + 1);

    answers['/api/feedback'] = { body: { success: true, data: { feedback: [], total: 0 } } };
    await refetchAll();
    await shows('No feedback matches');
    expect(text()).not.toContain('could not be read');
    answers['/api/feedback'] = UNREADABLE;
    await refetchAll();
    await shows('The feedback could not be read.');
    expect(text()).not.toContain('No feedback matches');
  });

  /** The dialog of `item`, open until it closes itself. */
  function OpenItem() {
    const [isOpen, setIsOpen] = useState(true);
    return <FeedbackDetailDialog id={ITEM.id} open={isOpen} onOpenChange={setIsOpen} />;
  }
  const found: Answer = { body: { success: true, data: ITEM } };
  const missing: Answer = { status: 404, body: { success: false, error: 'Feedback not found' } };
  const itemReads = () => requests.filter(r => r === `GET /api/feedback/${ITEM.id}`);

  it('an item that is gone is said to be gone, also over an earlier copy', async () => {
    answers['/api/feedback/item-1'] = missing;
    await show(<OpenItem />);
    await shows('This item no longer exists.');
    expect(text()).not.toContain('could not be read');
    expect(text()).not.toContain('Try again');

    client.clear();
    act(() => root.unmount());
    root = createRoot(container);
    answers['/api/feedback/item-1'] = found;
    await show(<OpenItem />);
    await shows('A broken link');
    answers['/api/feedback/item-1'] = missing;
    await refetchAll();
    await shows('This item no longer exists.');
    expect(text()).not.toContain('A broken link');
    expect(button('Save').disabled).toBe(true);
  });

  it('a change that was saved but not read back is shown as saved, and read again', async () => {
    answers['/api/feedback/item-1'] = found;
    answers['PATCH /api/feedback/item-1'] = {
      status: 503,
      body: {
        success: false,
        error: 'FEEDBACK_SAVED_UNREAD',
        message: 'The change was saved, but the item could not be read back.',
      },
    };
    await show(<OpenItem />);
    await shows('A broken link');
    await act(async () => button('Save').click());
    await vi.waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'The change was saved, but the item could not be read back.',
      ),
    );
    expect(toast.error).not.toHaveBeenCalled();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await vi.waitFor(() => expect(itemReads()).toHaveLength(2));
  });

  it('a change that failed is still an error', async () => {
    answers['/api/feedback/item-1'] = found;
    answers['PATCH /api/feedback/item-1'] = { status: 500, body: { error: 'Internal Error' } };
    await show(<OpenItem />);
    await shows('A broken link');
    await act(async () => button('Save').click());
    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Update failed: Internal Error'),
    );
    expect(toast.warning).not.toHaveBeenCalled();
    // It may have been stored all the same, so it is read again
    await vi.waitFor(() => expect(itemReads()).toHaveLength(2));
  });

  it('a deleted item is dropped and not asked for again; the lists are', async () => {
    answers['/api/feedback'] = { body: { success: true, data: { feedback: [ITEM], total: 1 } } };
    answers['/api/feedback/item-1'] = found;
    answers['DELETE /api/feedback/item-1'] = () => {
      answers['/api/feedback'] = { body: { success: true, data: { feedback: [], total: 0 } } };
      answers['/api/feedback/item-1'] = missing;
      return { body: { success: true, data: { id: ITEM.id } } };
    };
    vi.stubGlobal('confirm', () => true);
    await show(<FeedbackPage />);
    await shows('F-1');
    await act(async () => button('F-1, open feedback item').click());
    await vi.waitFor(() => expect(itemReads()).toHaveLength(1));
    await shows('Submitted by');
    await act(async () => button('Delete').click());
    await shows('No feedback matches');
    expect(itemReads()).toHaveLength(1);
    expect(client.getQueryState(['feedback', 'detail', ITEM.id])).toBeUndefined();
    expect(text()).not.toContain('no longer exists');
  });

  it('says how many screenshots, and that the capture, could not be loaded', async () => {
    answers['/api/feedback/item-1'] = {
      body: {
        success: true,
        data: { ...ITEM, screenshotKeys: ['a.png', 'b.png'], captureKey: 'capture.json' },
      },
    };
    answers['/api/feedback/item-1/attachment'] = { status: 404, body: { error: 'gone' } };
    await show(<OpenItem />);
    await shows('2 screenshots could not be loaded.');
    await shows('The console and network capture');
    expect(text()).toContain('The console and network capture could not be loaded.');
  });
});

describe('the audit page', () => {
  it('shows an entry whose action and source it does not know, beside the others', async () => {
    const row = {
      id: 1,
      domain: 'links.example.com',
      action: 'create',
      actorLogin: 'api-key',
      actorName: null,
      path: '/known',
      details: null,
      ipAddress: null,
      source: 'bifrost',
      createdAt: 1_760_000_000,
    };
    answers['/api/analytics/audit'] = {
      body: {
        success: true,
        data: [
          row,
          { ...row, id: 2, path: '/newer', action: 'route_archive', source: 'other_feed' },
          // A name every object has, which a plain look-up would find
          { ...row, id: 3, path: '/odd', action: 'constructor', source: 'toString' },
        ],
        meta: { total: 3, count: 3, offset: 0, limit: 50, hasMore: false },
      },
    };
    await show(<AuditPage />);
    await shows('/newer');
    for (const part of ['/known', 'route_archive', 'other_feed', '/odd', 'constructor']) {
      expect(text()).toContain(part);
    }
    // Opened, it offers no link: what the action refers to is not known
    const entry = [...document.querySelectorAll('button')].find(b =>
      b.textContent?.includes('view audit record 2'),
    );
    await act(async () => entry?.click());
    await shows('Audit record');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('route_archive');
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('Open route');
  });
});

const byTarget = (routes: unknown[], unreadable?: number): Answer => ({
  body: { success: true, data: { routes, ...(unreadable !== undefined && { unreadable }) } },
});

/** The Storage page with the file's dialog, or its Delete confirmation, open. */
async function open(what: 'edit' | 'delete', answer: Answer | (() => Promise<Answer>)) {
  answers['/api/routes/by-target'] = answer;
  await show(<StoragePage />, '/storage?bucket=files');
  await shows('report.pdf');
  const row = [...document.querySelectorAll('tr')].find(r => r.textContent?.includes('report.pdf'));
  let target: HTMLElement | null | undefined = row;
  if (what === 'delete') {
    // Delete is in the row's menu, which the keyboard opens
    const menu = row?.querySelector('[aria-haspopup="menu"]');
    await act(async () =>
      menu?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    target = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      item => item.textContent?.trim() === 'Delete',
    );
  }
  if (!target) throw new Error('nothing to click');
  const clicked = target;
  await act(async () => clicked.click());
  await shows(what === 'edit' ? 'Edit Object' : 'Delete Object');
}

// Read before, and asked for again now that there is no network
const earlier = async (what: 'edit' | 'delete', routes: unknown[]) => {
  await open('edit', byTarget([], 0));
  await act(async () => button('Close').click());
  client.setQueryData(['routes', 'by-target', 'files', 'report.pdf'], {
    routes,
    unreadable: 0,
  });
  await act(async () => onlineManager.setOnline(false));
  await client.invalidateQueries({ queryKey: ['routes'], refetchType: 'none' });
  requests = [];
  await open(what, byTarget([], 0));
  expect(requests).not.toContain('GET /api/routes/by-target');
};
const dialog = () =>
  document.querySelector('[role="dialog"], [role="alertdialog"]')?.textContent ?? '';

/** Types `name` in the field of the open dialog that shows the file's name. */
const typeName = async (name: string) => {
  const field = [...document.querySelectorAll('[role="dialog"] input')].find(
    input => input instanceof HTMLInputElement && input.value.endsWith('.pdf'),
  );
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    set?.call(field, name);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('the routes that use a file', () => {
  const route = {
    domain: 'links.example.com',
    path: '/report',
    type: 'r2',
    target: 'report.pdf',
    bucket: 'files',
    createdAt: 1,
    updatedAt: 1,
    usage: 'file',
  };
  beforeEach(() => {
    answers['/api/storage/buckets'] = {
      body: { success: true, data: { buckets: [{ name: 'files', access: 'read-write' }] } },
    };
    answers['/api/storage/files/objects'] = {
      body: {
        success: true,
        data: {
          objects: [
            {
              key: 'report.pdf',
              size: 10,
              etag: 'e1',
              version: 'v1',
              uploaded: '2026-01-01T00:00:00.000Z',
              httpMetadata: { contentType: 'application/pdf' },
            },
          ],
          delimitedPrefixes: [],
          truncated: false,
          meta: { total: 1, count: 1, offset: 0, limit: 50, hasMore: false },
        },
      },
    };
  });

  it('the dialog says that stored routes could not be read, and does not say "none"', async () => {
    await open('edit', byTarget([], 2));
    await shows('2 stored routes could not be read, so they may use this file too.');
    expect(text()).toContain('No route that could be read uses this file');
    expect(text()).not.toContain('No routes use this file');
  });

  it.each([
    ['none', byTarget([], 0)],
    ['an older Worker, which does not say', byTarget([])],
  ])('says nothing of them when there are %s', async (_name, answer) => {
    await open('edit', answer);
    await shows('No routes use this file');
    expect(text()).not.toContain('could not be read');
  });

  it('the dialog says that the list could not be read, and reads it again', async () => {
    await open('edit', { status: 500, body: { error: 'Internal Server Error' } });
    await shows('The routes that use this file could not be read.');
    expect(text()).not.toContain('No routes use this file');
    answers['/api/routes/by-target'] = byTarget([route], 0);
    await act(async () => button('Try again').click());
    await shows('/report');
    expect(text()).not.toContain('could not be read');
  });

  it('Delete names the routes, and those that could not be read', async () => {
    await open('delete', byTarget([route], 1));
    await shows(
      '1 route uses this file: links.example.com/report. It loses the file when you delete',
    );
    expect(text()).toContain(
      '1 stored route could not be read, so it may use this file too. The Routes page flags it.',
    );
  });

  it('Rename names the routes once there is a new name, and not before', async () => {
    await open('edit', byTarget([route, { ...route, path: '/copy' }], 1));
    await shows('/copy');
    expect(text()).not.toContain('lose the file');
    // The stored name again, once it is cleaned: nothing would be renamed
    await typeName('Report.pdf');
    expect(text()).not.toContain('lose the file');
    await typeName('other.pdf');
    expect(dialog()).toContain(
      '2 routes use this file: links.example.com/report, links.example.com/copy. They lose the file when you rename it.',
    );
    // Found by the exact target only, so an empty place is not proof of none
    expect(dialog()).toContain('Routes that end in /* are not listed');
  });

  it('Move names the routes, and is not refused for them', async () => {
    answers['/api/storage/buckets'] = {
      body: {
        success: true,
        data: {
          buckets: [
            { name: 'files', access: 'read-write' },
            { name: 'assets', access: 'read-write' },
          ],
        },
      },
    };
    await open('edit', byTarget([route], 0));
    await act(async () => button('Move to another bucket').click());
    await shows('links.example.com/report. It loses the file when you move it.');
    expect(button('Move').disabled).toBe(false);
  });

  it('Delete names five routes at most, and says that there are more', async () => {
    const routes = [1, 2, 3, 4, 5, 6].map(n => ({ ...route, path: `/r${n}` }));
    await open('delete', byTarget(routes, 0));
    await shows('6 routes use this file:');
    expect(text()).toContain('links.example.com/r5, ...');
    expect(text()).not.toContain('/r6');
    await act(async () => button('Cancel').click());

    await open('delete', byTarget(routes.slice(0, 5), 0));
    await shows('5 routes use this file:');
    expect(text()).not.toContain(', ...');
  });

  it.each([
    ['none', [], 'so it is not known whether any does.', 'uses this file'],
    [
      'one',
      [route],
      'When last read: 1 route uses this file: links.example.com/report',
      'any does',
    ],
  ])(
    'Delete says that the list could not be read again, over an earlier answer of %s',
    async (_name, before, says, never) => {
      client.setQueryData(['routes', 'by-target', 'files', 'report.pdf'], {
        routes: before,
        unreadable: 0,
      });
      await client.invalidateQueries();
      const again = held();
      await open('delete', again.answer);
      // Not a word that there is none while it asks
      const status = document.querySelector('[role="alertdialog"] output');
      expect(status?.textContent).toContain('Looking for routes that use it...');
      await again.release({ status: 500, body: { error: 'Internal Server Error' } });
      await shows('could not be read, so it is not known');
      expect(status?.textContent).toContain(says);
      expect(status?.textContent).not.toContain(never);
    },
  );

  it('Delete says so too while the browser is offline and nothing is asked', async () => {
    await open('edit', byTarget([], 0));
    await act(async () => button('Close').click());
    client.removeQueries({ queryKey: ['routes', 'by-target'] });
    onlineManager.setOnline(false);
    await open('delete', byTarget([], 0));
    await shows('could not be read');
    expect(text()).toContain('so it is not known whether any does.');
  });

  describe('offline, over an earlier answer', () => {
    it('Delete does not take an empty one for "none"', async () => {
      await earlier('delete', []);
      await shows('could not be read');
      expect(dialog()).toContain('so it is not known whether any does.');
    });

    it('Delete does not show an old route as a current one', async () => {
      await earlier('delete', [route]);
      await shows('could not be read');
      expect(dialog()).toContain('so it is not known which do now.');
      expect(dialog()).toContain(
        'When last read: 1 route uses this file: links.example.com/report',
      );
    });

    it('the file dialog does not take an empty one for "none"', async () => {
      await earlier('edit', []);
      await shows('You are offline, so it is not known which routes use this file.');
      expect(dialog()).not.toContain('No routes use this file');
    });

    it('the file dialog does not show an old route as a current one', async () => {
      await earlier('edit', [route]);
      await shows('You are offline, so it is not known which routes use this file now.');
      expect(dialog()).toContain('When last read:');
      expect(dialog()).toContain('/report');
    });

    it('both say nothing of it once there is an answer', async () => {
      await earlier('edit', [route]);
      await shows('You are offline');
      await act(async () => onlineManager.setOnline(true));
      await shows('No routes use this file');
      expect(dialog()).not.toContain('offline');
    });
  });

  it('the file dialog does not say "none" under an earlier empty answer either', async () => {
    await open('edit', byTarget([], 0));
    await shows('No routes use this file');
    answers['/api/routes/by-target'] = { status: 500, body: { error: 'Internal Server Error' } };
    await refetchAll();
    await shows('The routes that use this file could not be read.');
    expect(text()).not.toContain('No routes use this file');
  });

  it('Delete says when the list could not be read at all', async () => {
    await open('delete', { status: 500, body: { error: 'Internal Server Error' } });
    await shows('could not be read');
    expect(text()).toContain('so it is not known whether any does.');
  });
});

describe('a list that cannot be refreshed', () => {
  const failed: Answer = { status: 500, body: { error: 'Internal Server Error' } };
  const meta = { total: 1, count: 1, offset: 0, limit: 50, hasMore: false };
  const lists = {
    Routes: {
      page: () => <RoutesPage />,
      at: '/routes',
      path: '/api/routes',
      what: 'The routes',
      row: '/promo',
      none: /No routes|0 of 0/,
      answer: {
        body: {
          success: true,
          data: {
            routes: [
              {
                path: '/promo',
                type: 'redirect',
                target: 'https://example.com/',
                domain: 'links.example.com',
                createdAt: 1,
                updatedAt: 1,
              },
            ],
            meta,
          },
        },
      },
      open: () => button('New Route'),
      field: '#path',
    },
    Storage: {
      page: () => <StoragePage />,
      at: '/storage?bucket=files',
      path: '/api/storage/files/objects',
      what: 'The files',
      row: 'top.pdf',
      none: /0 items|This folder is empty/,
      answer: {
        body: {
          success: true,
          data: {
            objects: [{ key: 'top.pdf', size: 1, etag: 'e', uploaded: '2026-01-01T00:00:00.000Z' }],
            delimitedPrefixes: [],
            truncated: false,
            meta,
          },
        },
      },
      open: () => button('Upload'),
      field: '[role="dialog"] input[type="text"], [role="dialog"] input:not([type])',
    },
  } as const;

  beforeEach(() => {
    answers['/api/storage/buckets'] = {
      body: { success: true, data: { buckets: [{ name: 'files', access: 'read-write' }] } },
    };
  });

  it.each(['Routes', 'Storage'] as const)(
    '%s keeps its rows, an open dialog and what was typed in it',
    async name => {
      const list = lists[name];
      answers[list.path] = list.answer;
      await show(list.page(), list.at);
      await shows(list.row);
      await act(async () => list.open().click());
      const field = document.querySelector<HTMLInputElement>(list.field);
      if (!field) throw new Error('no field in the dialog');
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      await act(async () => {
        setValue?.call(field, '/typed-text');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });

      answers[list.path] = failed;
      await refetchAll();
      await shows(`${list.what} could not be read again, so what is shown may be out of date.`);
      expect(text()).toContain(list.row);
      expect(document.querySelector<HTMLInputElement>(list.field)).toBe(field);
      expect(field.value).toBe('/typed-text');

      answers[list.path] = list.answer;
      await act(async () => button('Try again').click());
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(text()).not.toContain('could not be read');
      });
    },
  );

  it.each(['Routes', 'Storage'] as const)(
    '%s never read says so, not "none", and keeps its filters',
    async name => {
      const list = lists[name];
      answers[list.path] = failed;
      await show(list.page(), list.at);
      await shows(`${list.what} could not be read.`);
      expect(text()).toContain('Not loaded');
      expect(text()).not.toMatch(list.none);
      expect(list.open()).toBeDefined();
      answers[list.path] = list.answer;
      await act(async () => button('Try again').click());
      await shows(list.row);
      expect(text()).not.toContain('could not be read');
    },
  );

  it('Storage keeps the way back from a page that cannot be read', async () => {
    const { path, answer, at } = lists.Storage;
    const page = (key: string, delimitedPrefixes: string[] = []): Answer => ({
      body: {
        success: true,
        data: {
          ...answer.body.data,
          objects: [{ ...answer.body.data.objects[0], key }],
          delimitedPrefixes,
          meta: { total: 120, count: 50, offset: 0, limit: 50, hasMore: true },
        },
      },
    });
    const first = page('first.pdf', ['docs/']);
    answers[path] = first;
    await show(<StoragePage />, at);
    await shows('first.pdf');

    answers[path] = failed;
    await act(async () => button('Next').click());
    await shows('The files could not be read.');
    expect(text()).not.toContain('first.pdf');
    expect(text()).toContain('Page 2 of 3');
    // The page after it may be readable
    expect(button('Next').disabled).toBe(false);
    answers[path] = first;
    await act(async () => button('Previous').click());
    await shows('first.pdf');
    expect(text()).not.toContain('could not be read');

    // The size of this folder says nothing about another one
    answers[path] = failed;
    const folder = [...document.querySelectorAll('td')].find(cell => cell.textContent === 'docs/');
    await act(async () => folder?.click());
    await shows('The files could not be read.');
    expect(text()).not.toContain('Page 1 of 3');
  });

  it('Storage does not say that there are no buckets when their list failed', async () => {
    answers['/api/storage/buckets'] = failed;
    await show(<StoragePage />, '/storage');
    await shows('The list of buckets could not be read.');
    expect(text()).not.toContain('No storage buckets available');
  });
});

describe('the backup card', () => {
  const lastBackup = {
    date: '20260310',
    timestamp: '2026-03-10T20:00:00.000Z',
    ageHours: 1,
    manifest: null,
    files: [],
    archive: null,
  };

  const report = {
    status: 'healthy',
    timestamp: '2026-03-10T20:01:00.000Z',
    lastBackup: null,
    issues: [],
    checks: {
      backupExists: false,
      backupAge: 'ok',
      manifestValid: false,
      filesComplete: false,
      routeCountOk: false,
    },
  };

  it.each([
    [{ backupInProgress: '20260310' }, 'The backup for 20260310 is being written now.'],
    [{ dailyBackupScheduled: false }, 'No daily backup is scheduled in this environment.'],
  ])('shows %o', async (state, line) => {
    answers['/api/backups/health'] = { body: { ...report, ...state } };
    await show(<BackupHealthWidget />);
    await shows('Backup Status');
    await vi.waitFor(() => expect(text()).toContain(line));
  });

  it('says that it could not be read when it was opened offline', async () => {
    onlineManager.setOnline(false);
    await show(<BackupHealthWidget />);
    await shows('Backup Status');
    expect(text()).toContain('Failed to load backup health status');
  });

  it.each([
    [
      'the listing failed',
      { issues: [{ severity: 'critical', message: 'Backup listing failed' }] },
    ],
    ['the manifest was not read', { lastBackup }],
  ])('does not make up a number or an empty bucket: %s', async (_name, state) => {
    answers['/api/backups/health'] = { body: { ...report, ...state } };
    await show(<BackupHealthWidget />);
    await shows('lastBackup' in state ? 'Number of routes not known' : 'No backup to show');
    expect(text()).not.toMatch(/No backup found|\b0 routes/);
  });
});

describe('a page opened offline', () => {
  const none = { items: [], total: 0, count: 0, offset: 0, limit: 50, hasMore: false };
  const page = (data: unknown): Answer => ({ body: { success: true, data, meta: none } });

  it.each<[string, () => ReactElement, RegExp, string, Answer]>([
    ['Audit', () => <AuditPage />, /No audit logs|0 of 0/, '/api/analytics/audit', page([])],
    [
      'Routes',
      () => <RoutesPage />,
      /No routes|0 of 0/,
      '/api/routes',
      page({ routes: [], meta: none }),
    ],
    ['QR codes', () => <QrCodesPage />, /No QR codes/, '/api/qr', page([])],
    ['Views', () => <ViewsPage />, /No views|0 of 0/, '/api/analytics/views', page([])],
    [
      'Downloads',
      () => <DownloadsPage />,
      /No downloads|0 of 0/,
      '/api/analytics/downloads',
      page([]),
    ],
    ['Proxy', () => <ProxyPage />, /No proxy|0 of 0/, '/api/analytics/proxy', page([])],
    [
      'Redirects',
      () => <RedirectsPage />,
      /No redirects|0 of 0/,
      '/api/analytics/clicks',
      page([]),
    ],
    [
      'Feedback',
      () => <FeedbackPage />,
      /No feedback/,
      '/api/feedback',
      page({ feedback: [], total: 0 }),
    ],
  ])(
    '%s says that it is offline, never "none"; online, it reads',
    async (_name, view, nothing, path, answer) => {
      answers[path] = answer;
      onlineManager.setOnline(false);
      await show(view());
      await shows(OFFLINE_READ);
      expect(text()).not.toMatch(nothing);
      expect(requests).toEqual([]);

      await act(async () => onlineManager.setOnline(true));
      await vi.waitFor(async () => {
        await act(async () => {});
        expect(text()).toMatch(nothing);
      });
      expect(text()).not.toContain(OFFLINE_READ);
    },
  );

  it('the Changelog does not count no versions', async () => {
    vi.stubGlobal('__APP_VERSION__', '1.0.0');
    onlineManager.setOnline(false);
    await show(<ChangelogPage />);
    await shows(OFFLINE_READ);
    expect(text()).not.toMatch(/0 of 0|No versions/);
  });

  it('the Dashboard shows no zeros, nor when its read failed', async () => {
    onlineManager.setOnline(false);
    await show(<DashboardPage />);
    await shows(OFFLINE_READ);
    expect(text()).toContain('Redirect clicks');
    expect(text()).not.toMatch(/\b0 unique|0 B served|0 5xx/);
    expect(document.querySelector('.tabular-nums')).toBeNull();

    answers['/api/analytics/summary'] = { status: 500, body: { error: 'Internal Error' } };
    await act(async () => onlineManager.setOnline(true));
    await shows('Failed to load analytics: Internal Error');
    expect(document.querySelector('.tabular-nums')).toBeNull();
    expect(text()).not.toMatch(/\b0 unique/);
  });

  it('a feedback item says why it does not load', async () => {
    onlineManager.setOnline(false);
    await show(<FeedbackDetailDialog id="item-1" open onOpenChange={() => {}} />);
    await shows(OFFLINE_READ);
    expect(text()).not.toContain('Loading');
  });

  it('the rows of the filter before do not stand in for those of the new one', async () => {
    answers['/api/feedback'] = {
      body: { success: true, data: { feedback: [{ ...ITEM, shortId: 'F-7' }], total: 1 } },
    };
    await show(<FeedbackPage />);
    await shows('F-7');
    onlineManager.setOnline(false);
    const order = document.querySelector<HTMLElement>('[aria-label="Order"]');
    await act(async () =>
      order?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    const oldest = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      option => option.textContent === 'Oldest first',
    );
    await act(async () =>
      oldest?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })),
    );
    await shows(OFFLINE_READ);
    expect(text()).not.toContain('F-7');
  });

  it('neither do the QR codes of the search before', async () => {
    answers['/api/qr'] = {
      body: {
        success: true,
        data: [{ id: 'old-code', domain: 'links.example.com', invalid: true }],
        meta: { ...none, total: 1, count: 1 },
      },
    };
    await show(<QrCodesPage />);
    await shows('old-code');
    expect(text()).toContain('of 1');
    onlineManager.setOnline(false);
    const search = document.querySelector<HTMLInputElement>('input[placeholder*="earch"]');
    if (!search) throw new Error('no search field');
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setValue?.call(search, 'other');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await shows(OFFLINE_READ);
    expect(text()).not.toContain('old-code');
    expect(text()).not.toContain('of 1');
  });

  it('neither do the files of the folder before', async () => {
    answers['/api/storage/buckets'] = {
      body: { success: true, data: { buckets: [{ name: 'files', access: 'read-write' }] } },
    };
    answers['/api/storage/files/objects'] = page({
      objects: [{ key: 'top.pdf', size: 1, etag: 'e', uploaded: '2026-01-01T00:00:00.000Z' }],
      delimitedPrefixes: ['reports/'],
      truncated: false,
      meta: { ...none, total: 2, count: 2 },
    });
    await show(<StoragePage />, '/storage?bucket=files');
    await shows('top.pdf');
    expect(text()).toContain('of 2');
    onlineManager.setOnline(false);
    const folder = [...document.querySelectorAll('tr')].find(r =>
      r.textContent?.includes('reports'),
    );
    await act(async () => folder?.click());
    await shows(OFFLINE_READ);
    expect(text()).not.toContain('top.pdf');
    expect(text()).not.toContain('of 2');
  });
});
