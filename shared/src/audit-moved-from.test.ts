/**
 * v1.51.0: where a moved route came from, read from an audit entry's
 * untrusted `details` at the client boundary: the `oldPath` of a `migrate`
 * entry and the `fromDomain` of a `transfer` entry, and nothing else;
 * anything unexpected fails soft to no value, never to an invalid page.
 */
import { describe, expect, it, vi } from 'vitest';
import { EdgeRouterClient } from './client.js';
import {
  AUDIT_DETAILS_PARSE_MAX_LENGTH,
  AUDIT_MOVED_FROM_KEPT_LENGTH,
  AuditLogAttributionSchema,
  auditMovedFrom,
} from './schemas.js';

const migrateDetails = (oldPath: unknown, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ oldPath, newPath: '/new', ...extra });

const spaces = (count: number) => ' '.repeat(count);

/** A fetch whose responses are stand-ins carrying only the fields the client reads. */
type StubFetch = (...args: Parameters<typeof fetch>) => Promise<unknown>;

describe('auditMovedFrom', () => {
  it('reads oldPath on a migrate entry and fromDomain on a transfer entry', () => {
    expect(auditMovedFrom('migrate', migrateDetails('/old'))).toBe('/old');
    expect(
      auditMovedFrom(
        'transfer',
        JSON.stringify({
          fromDomain: 'links.example.com',
          toDomain: 'secondary.example.net',
          path: '/p',
        }),
      ),
    ).toBe('links.example.com');
  });

  it('reads the old bucket and key of a renamed or moved file', () => {
    const rename = { bucket: 'files', oldKey: 'q1/a.pdf', newKey: 'q2/a.pdf' };
    expect(auditMovedFrom('r2_rename', JSON.stringify(rename))).toBe('files/q1/a.pdf');
    const move = { sourceBucket: 'files', key: 'a.pdf', destinationBucket: 'assets' };
    expect(auditMovedFrom('r2_move', JSON.stringify(move))).toBe('files/a.pdf');
    // One of the two alone names no file
    expect(auditMovedFrom('r2_rename', JSON.stringify({ oldKey: 'a.pdf' }))).toBeUndefined();
    expect(
      auditMovedFrom('r2_move', JSON.stringify({ sourceBucket: 7, key: 'a.pdf' })),
    ).toBeUndefined();
    expect(auditMovedFrom('r2_delete', JSON.stringify(rename))).toBeUndefined();
  });

  it('reads only its one key: a transfer entry is not read for oldPath, nor a migrate entry for fromDomain', () => {
    expect(auditMovedFrom('transfer', migrateDetails('/old'))).toBeUndefined();
    expect(auditMovedFrom('migrate', JSON.stringify({ fromDomain: 'x' }))).toBeUndefined();
  });

  it.each(['create', 'update', 'delete', 'r2_move', 'r2_rename', 'qr_update'])(
    'reads nothing on a %s entry, whatever its details hold',
    action => {
      expect(
        auditMovedFrom(
          action,
          JSON.stringify({ oldPath: '/old', fromDomain: 'links.example.com' }),
        ),
      ).toBeUndefined();
    },
  );

  // The action table is looked up by OWN property: without that guard, an
  // action named after an Object.prototype member reads the inherited
  // function, which as a key coerces to its source text. Details holding
  // exactly that text as an own key would then be read.
  it.each([
    ['toString', Object.prototype.toString],
    ['constructor', Object.prototype.constructor],
    ['hasOwnProperty', Object.prototype.hasOwnProperty],
  ])(
    'an action named %s reads nothing, even when details hold its inherited key',
    (action, inherited) => {
      const details = JSON.stringify({ [String(inherited)]: '/smuggled', oldPath: '/old' });
      expect(auditMovedFrom(action, details)).toBeUndefined();
    },
  );

  it('never reads before, route, edited or credentialTargetAcknowledged', () => {
    const details = JSON.stringify({
      before: { oldPath: '/inside-before' },
      route: { oldPath: '/inside-route' },
      edited: { oldPath: '/inside-edited' },
      credentialTargetAcknowledged: ['token'],
    });
    expect(auditMovedFrom('migrate', details)).toBeUndefined();
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
    ['an object (not text)', { oldPath: '/old' }],
    ['malformed JSON', '{"oldPath": "/old"'],
    ['text that is not JSON', 'oldPath=/old'],
    ['a JSON array', '["/old"]'],
    ['JSON null', 'null'],
    ['a JSON string', '"/old"'],
    ['an empty value', migrateDetails('')],
    ['a whitespace value', migrateDetails('  ')],
    ['a number value', migrateDetails(7)],
    ['an array value', migrateDetails(['/old'])],
    ['an object value', migrateDetails({ path: '/old' })],
    ['a null value', migrateDetails(null)],
    ['no key', JSON.stringify({ newPath: '/new' })],
  ])('%s: no value', (_label, details) => {
    expect(auditMovedFrom('migrate', details)).toBeUndefined();
  });

  it('the value must be an own property: an inherited oldPath is not read', () => {
    // oxlint-disable-next-line no-extend-native -- the test plants an inherited key on purpose and removes it in finally
    Object.defineProperty(Object.prototype, 'oldPath', {
      value: '/inherited',
      configurable: true,
      writable: true,
    });
    try {
      expect(auditMovedFrom('migrate', '{"newPath":"/n"}')).toBeUndefined();
    } finally {
      delete (Object.prototype as Record<string, unknown>).oldPath;
    }
    expect(Object.hasOwn(Object.prototype, 'oldPath')).toBe(false);
  });

  // Documents JSON.parse, not the own-property guard: JSON.parse makes
  // "__proto__" an ordinary own data property, so no prototype is set
  it('JSON.parse keeps a "__proto__" key as plain data: a nested oldPath is not read', () => {
    expect(auditMovedFrom('migrate', '{"__proto__": {"oldPath": "/inherited"}}')).toBeUndefined();
  });

  it('presence is decided on the kept prefix: a prefix of spaces is nothing', () => {
    expect(
      auditMovedFrom('migrate', migrateDetails(`${spaces(AUDIT_MOVED_FROM_KEPT_LENGTH)}/old`)),
    ).toBeUndefined();
    const kept = auditMovedFrom(
      'migrate',
      migrateDetails(`${spaces(AUDIT_MOVED_FROM_KEPT_LENGTH - 1)}/old`),
    );
    expect(Array.from(kept ?? '')).toHaveLength(AUDIT_MOVED_FROM_KEPT_LENGTH);
    expect(kept?.endsWith(' /')).toBe(true);
  });

  it('a long value is kept as a bounded prefix, cut on a code-point boundary', () => {
    const atLimit = `/${'p'.repeat(AUDIT_MOVED_FROM_KEPT_LENGTH - 1)}`;
    expect(auditMovedFrom('migrate', migrateDetails(atLimit))).toBe(atLimit);
    expect(auditMovedFrom('migrate', migrateDetails(`${atLimit}pq`))).toBe(atLimit);
    // Counted by code point: 4,097 emoji (8,194 UTF-16 units) keep exactly
    // 4,096 whole emoji, never half a surrogate pair
    const emoji = '\u{1f600}';
    const kept = auditMovedFrom(
      'migrate',
      migrateDetails(emoji.repeat(AUDIT_MOVED_FROM_KEPT_LENGTH + 1)),
    );
    expect(kept).toBe(emoji.repeat(AUDIT_MOVED_FROM_KEPT_LENGTH));
    expect(kept).toHaveLength(AUDIT_MOVED_FROM_KEPT_LENGTH * 2);
    expect(Array.from(kept ?? '')).toHaveLength(AUDIT_MOVED_FROM_KEPT_LENGTH);
  });

  it('details over the parse ceiling are not parsed; at the ceiling they are', () => {
    const base = migrateDetails('/old', { pad: '' });
    const pad = (length: number) =>
      migrateDetails('/old', { pad: 'x'.repeat(length - base.length) });
    expect(pad(AUDIT_DETAILS_PARSE_MAX_LENGTH)).toHaveLength(AUDIT_DETAILS_PARSE_MAX_LENGTH);
    expect(auditMovedFrom('migrate', pad(AUDIT_DETAILS_PARSE_MAX_LENGTH))).toBe('/old');
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect(auditMovedFrom('migrate', pad(AUDIT_DETAILS_PARSE_MAX_LENGTH + 1))).toBeUndefined();
      expect(parse).not.toHaveBeenCalled();
    } finally {
      parse.mockRestore();
    }
  });

  it('the ceiling covers the largest move entry the Worker writes: two 64 KiB route records', () => {
    const record = { target: 'x'.repeat(64 * 1024 - 100) };
    const details = migrateDetails('/old', { route: record, before: record, edited: {} });
    expect(details.length).toBeLessThan(AUDIT_DETAILS_PARSE_MAX_LENGTH);
    expect(auditMovedFrom('migrate', details)).toBe('/old');
  });
});

describe('the attribution entry reads details once and drops it', () => {
  const base = {
    id: 1,
    domain: 'links.example.com',
    path: '/new',
    source: 'bifrost',
    createdAt: 1_765_700_000,
    actorLogin: 'ada@example.com',
    actorName: 'Ada',
    ipAddress: '198.51.100.73',
  };
  const { ipAddress: _ip, ...attribution } = base;

  it('a migrate entry gains movedFrom; details and the IP address are gone', () => {
    const entry = AuditLogAttributionSchema.parse({
      ...base,
      action: 'migrate',
      details: migrateDetails('/old', { before: { target: 'SENTINEL_BEFORE' } }),
    });
    expect(entry).toEqual({ ...attribution, action: 'migrate', movedFrom: '/old' });
    expect(Object.keys(entry)).not.toContain('details');
    expect(Object.keys(entry)).not.toContain('ipAddress');
    expect(JSON.stringify(entry)).not.toContain('SENTINEL_BEFORE');
  });

  it('an entry with no value has no movedFrom key at all', () => {
    const entry = AuditLogAttributionSchema.parse({ ...base, action: 'update', details: '{}' });
    expect(Object.hasOwn(entry, 'movedFrom')).toBe(false);
    const missing = AuditLogAttributionSchema.parse({ ...base, action: 'migrate' });
    expect(Object.hasOwn(missing, 'movedFrom')).toBe(false);
  });

  it('a strange details value never fails the entry', () => {
    for (const details of [
      42,
      true,
      [1],
      { a: 1 },
      null,
      'x'.repeat(AUDIT_DETAILS_PARSE_MAX_LENGTH + 1),
    ]) {
      expect(
        AuditLogAttributionSchema.safeParse({ ...base, action: 'migrate', details }).success,
      ).toBe(true);
    }
  });

  it('a movedFrom key the answer itself carries is never kept', () => {
    const entry = AuditLogAttributionSchema.parse({
      ...base,
      action: 'update',
      movedFrom: '/forged',
      details: '{}',
    });
    expect(Object.hasOwn(entry, 'movedFrom')).toBe(false);
  });
});

describe('EdgeRouterClient.listAuditLogs reads movedFrom at the boundary (v1.51.0)', () => {
  const META = { total: 3, limit: 50, offset: 0, hasMore: false };
  const ENTRY = {
    domain: 'links.example.com',
    path: '/new',
    source: 'bifrost',
    createdAt: 1_765_700_000,
    ipAddress: '198.51.100.73',
    actorLogin: 'ada@example.com',
    actorName: null,
  };

  it('a page with a valid, a malformed and an over-ceiling move entry is returned whole', async () => {
    const data = [
      { ...ENTRY, id: 1, action: 'migrate', details: migrateDetails('/old') },
      { ...ENTRY, id: 2, action: 'migrate', details: '{"oldPath": "/broken"' },
      {
        ...ENTRY,
        id: 3,
        action: 'transfer',
        details: JSON.stringify({
          fromDomain: 'links.example.com',
          pad: 'x'.repeat(AUDIT_DETAILS_PARSE_MAX_LENGTH),
        }),
      },
    ];
    // The client reads every body as text
    const stub = vi.fn<StubFetch>().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, data, meta: META }),
    });
    const client = new EdgeRouterClient({
      baseUrl: 'https://test.example.com',
      apiKey: 'k',
      fetch: stub as unknown as typeof globalThis.fetch,
    });
    const page = await client.listAuditLogs({ days: 30, limit: 50, offset: 0 });
    expect(page.items.map(entry => [entry.id, entry.movedFrom])).toEqual([
      [1, '/old'],
      [2, undefined],
      [3, undefined],
    ]);
    const serialised = JSON.stringify(page);
    expect(serialised).not.toContain('details');
    expect(serialised).not.toContain('198.51.100.73');
    expect(serialised).not.toContain('/broken');
  });
});
