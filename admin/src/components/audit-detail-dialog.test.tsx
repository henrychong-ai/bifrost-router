// @vitest-environment happy-dom

/** The link of an audit row opens the address that `linkAddress` gives (v1.63.1). */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as ContextModule from '@/context';
import type { AuditLog } from '@/lib/schemas';
import { AuditDetailDialog } from './audit-detail-dialog';

vi.mock('@/context', async importOriginal => ({
  ...(await importOriginal<typeof ContextModule>()),
  useRoutesFilters: () => ({ filters: {}, setFilters: () => {} }),
}));

const row = (overrides: Partial<AuditLog>): AuditLog => ({
  id: 1,
  domain: 'links.example.com',
  action: 'update',
  actorLogin: 'someone@example.com',
  actorName: null,
  path: '/talk',
  details: null,
  ipAddress: null,
  source: 'bifrost',
  createdAt: 1,
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Where the "open" link of the dialog leads, or null when it has none. */
async function linkOf(log: AuditLog): Promise<string | null> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <MemoryRouter>
        <AuditDetailDialog log={log} onClose={() => {}} />
      </MemoryRouter>,
    ),
  );
  expect(document.body.textContent).toContain('Audit record');
  const href = document.querySelector('a[target="_blank"]')?.getAttribute('href') ?? null;
  await act(async () => root.unmount());
  container.remove();
  return href;
}

describe('AuditDetailDialog', () => {
  it.each([
    ['/talk', 'https://links.example.com/talk'],
    ['/talk\\new', 'https://links.example.com/talk%5Cnew'],
    ['/a/../b', 'https://links.example.com/a%2F../b'],
    // A row can hold the path as it was sent, not as the link is stored
    ['/Summer%20Sale/', 'https://links.example.com/summer sale'],
    ['/a/%2E%2E/b', 'https://links.example.com/a%2F../b'],
  ])('links %s to %s', async (path, href) => {
    expect(await linkOf(row({ path }))).toBe(href);
  });

  it('links nothing on a domain that is not one of Bifrost', async () => {
    expect(await linkOf(row({ domain: 'storage' }))).toBeNull();
    expect(await linkOf(row({ domain: 'evil.example' }))).toBeNull();
  });
});
