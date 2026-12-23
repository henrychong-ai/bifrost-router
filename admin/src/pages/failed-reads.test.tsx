// @vitest-environment happy-dom

/**
 * A page that could not read something says so and offers to ask again; it
 * never shows "nothing there". The real pages and hooks, over a stubbed fetch.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://bifrost.example.com' } }));
vi.mock('sonner', () => ({
  toast: { success: vi.fn<() => void>(), error: vi.fn<() => void>() },
}));

import { BackupHealthWidget } from '@/components/backup-health-widget';
import { FeedbackDetailDialog } from '@/components/feedback-detail-dialog';
import { FilterProvider } from '@/context/filter-context';
import { AuditPage } from './audit';
import { FeedbackPage } from './feedback';
import { StoragePage } from './storage';

type Answer = { status?: number; body: unknown };
let answers: Record<string, Answer | (() => Answer)>;
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  answers = {};
  vi.stubGlobal(
    'fetch',
    vi.fn<(url: string) => Promise<Response>>(async url => {
      const { pathname } = new URL(url);
      const key = Object.keys(answers)
        .filter(prefix => pathname.startsWith(prefix))
        .toSorted((a, b) => b.length - a.length)[0];
      const found = key === undefined ? undefined : answers[key];
      const answer = typeof found === 'function' ? found() : found;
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
  vi.unstubAllGlobals();
});

async function show(page: ReactElement, path = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
const shows = (part: string) => vi.waitFor(() => act(async () => expect(text()).toContain(part)));
const button = (label: string) => {
  const found = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};

const UNREADABLE: Answer = {
  status: 503,
  body: { success: false, error: 'FEEDBACK_UNREADABLE', message: 'The database is away.' },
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
async function open(what: 'edit' | 'delete', answer: Answer) {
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
    await shows('1 route uses this file: links.example.com/report');
    expect(text()).toContain(
      '1 stored route could not be read, so it may use this file too. The Routes page flags it.',
    );
  });

  it('Delete says when the list could not be read at all', async () => {
    await open('delete', { status: 500, body: { error: 'Internal Server Error' } });
    await shows('could not be read');
    expect(text()).toContain('so it is not known whether any does.');
  });
});

describe('the backup card', () => {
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
});
