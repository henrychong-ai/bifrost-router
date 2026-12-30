import type { EdgeRouterClient, QRCode } from '@bifrost/shared';
import { describe, expect, it, vi } from 'vitest';
import { createQr, deleteQr, getQr, getRouteQr, listQrs, updateQr } from './qr.js';

const sampleQr: QRCode = {
  id: 'office-wifi',
  domain: 'links.example.com',
  type: 'wifi',
  description: 'Office wifi',
  tags: ['office'],
  payload: { ssid: 'Office', auth: 'WPA', password: 'secret123', hidden: false },
  design: { fg: '#000000', bg: '#ffffff', size: 512, margin: 4, errorCorrection: 'M' },
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  createdBy: 'api-key',
} as QRCode;

function mockClient(overrides: Partial<Record<string, unknown>> = {}): EdgeRouterClient {
  return {
    listQrs: vi.fn<EdgeRouterClient['listQrs']>().mockResolvedValue({
      items: [sampleQr],
      meta: { total: 1, count: 1, offset: 0, limit: 1, hasMore: false },
    }),
    getQr: vi.fn<EdgeRouterClient['getQr']>().mockResolvedValue(sampleQr),
    createQr: vi.fn<EdgeRouterClient['createQr']>().mockResolvedValue(sampleQr),
    updateQr: vi.fn<EdgeRouterClient['updateQr']>().mockResolvedValue(sampleQr),
    deleteQr: vi
      .fn<EdgeRouterClient['deleteQr']>()
      .mockResolvedValue({ deleted: true, id: 'office-wifi' }),
    getRouteQrSvg: vi.fn<EdgeRouterClient['getRouteQrSvg']>().mockResolvedValue('<svg>qr</svg>'),
    ...overrides,
  } as unknown as EdgeRouterClient;
}

describe('QR MCP tool handlers', () => {
  it('listQrs formats the summary rows and meta', async () => {
    const client = mockClient();
    const result = await listQrs(client, { tag: 'office', domain: 'links.example.com' });

    expect(client.listQrs).toHaveBeenCalledWith(
      expect.objectContaining({ tag: 'office', domain: 'links.example.com' }),
    );
    expect(result).toContain('1 QR code(s)');
    expect(result).toContain('office-wifi (wifi) — Office wifi');
  });

  it('listQrs marks a record that cannot be read, with the one thing to do', async () => {
    const client = mockClient({
      listQrs: vi.fn<EdgeRouterClient['listQrs']>().mockResolvedValue({
        items: [sampleQr, { domain: 'links.example.com', id: 'broken-code', invalid: true }],
        meta: { total: 2, count: 2, offset: 0, limit: 2, hasMore: false },
      }),
    });
    const result = await listQrs(client, { domain: 'links.example.com' });
    expect(result).toContain('office-wifi (wifi)');
    expect(result).toContain(
      '- broken-code — UNREADABLE RECORD: stored in a shape that cannot be read. Delete it and create it again.',
    );
  });

  it('listQrs reports an empty catalogue plainly', async () => {
    const client = mockClient({
      listQrs: vi.fn<EdgeRouterClient['listQrs']>().mockResolvedValue({
        items: [],
        meta: { total: 0, count: 0, offset: 0, limit: 0, hasMore: false },
      }),
    });
    expect(await listQrs(client, { domain: 'links.example.com' })).toBe('No QR codes found.');
  });

  it('getQr formats the full record including the payload', async () => {
    const result = await getQr(mockClient(), { id: 'office-wifi', domain: 'links.example.com' });
    expect(result).toContain('QR: office-wifi (wifi)');
    expect(result).toContain('"ssid":"Office"');
  });

  it('createQr strips domain from the body and passes it as the domain arg', async () => {
    const client = mockClient();
    await createQr(client, {
      domain: 'secondary.example.net',
      type: 'url',
      payload: { url: 'https://target.example.com' },
    });
    expect(client.createQr).toHaveBeenCalledWith(
      { type: 'url', payload: { url: 'https://target.example.com' } },
      'secondary.example.net',
    );
  });

  it('updateQr maps clearLinkedRoute to an explicit null link', async () => {
    const client = mockClient();
    await updateQr(client, {
      id: 'office-wifi',
      domain: 'links.example.com',
      clearLinkedRoute: true,
      description: 'New',
    });
    expect(client.updateQr).toHaveBeenCalledWith(
      'office-wifi',
      { description: 'New', linkedRoute: null },
      'links.example.com',
    );
  });

  // A time that cannot be printed made a change that was applied a failure
  it('answers every change of a code whose times cannot be read as done', async () => {
    const qr = { ...sampleQr, createdAt: Number.MAX_VALUE, updatedAt: undefined };
    const client = mockClient({
      getQr: vi.fn<EdgeRouterClient['getQr']>().mockResolvedValue(qr as never),
      createQr: vi.fn<EdgeRouterClient['createQr']>().mockResolvedValue(qr as never),
      updateQr: vi.fn<EdgeRouterClient['updateQr']>().mockResolvedValue(qr as never),
      deleteQr: vi
        .fn<EdgeRouterClient['deleteQr']>()
        .mockResolvedValue({ deleted: true, id: 'office-wifi', createdAt: Number.MAX_VALUE }),
    });
    const which = { id: 'office-wifi', domain: 'links.example.com' };
    for (const text of [
      await getQr(client, which),
      await createQr(client, { ...which, type: 'wifi', payload: {} }),
      await updateQr(client, { ...which, description: 'New' }),
    ]) {
      expect(text).not.toMatch(/^Error/);
      expect(text).toContain('\nCreated: Unknown by api-key\nUpdated: Unknown');
    }
    const deleted = await deleteQr(client, which);
    expect(deleted).toContain('QR code deleted: office-wifi');
    expect(deleted).toContain(' Created Unknown.');
  });

  it('prints each time of a code beside its own name', async () => {
    const qr = { ...sampleQr, createdAt: Number.MAX_VALUE, updatedAt: Date.UTC(2026, 0, 2) };
    const client = mockClient({
      getQr: vi.fn<EdgeRouterClient['getQr']>().mockResolvedValue(qr),
    });
    expect(await getQr(client, { id: 'office-wifi', domain: 'links.example.com' })).toContain(
      '\nCreated: Unknown by api-key\nUpdated: 2026-01-02T00:00:00.000Z',
    );
  });

  it('deleteQr reports the hard delete, and what the audit log gets of the code', async () => {
    const result = await deleteQr(mockClient(), {
      id: 'office-wifi',
      domain: 'links.example.com',
    });
    expect(result).toContain('QR code deleted: office-wifi');
    // Neither answer promises more than the audit log is given
    expect(result).toContain(
      'Its stored record could not be read, so at most its address goes to the audit log.',
    );
    const client = mockClient({
      deleteQr: vi
        .fn<EdgeRouterClient['deleteQr']>()
        .mockResolvedValue({ deleted: true, id: 'office-wifi', createdAt: 1_700_000_000_000 }),
    });
    expect(await deleteQr(client, { id: 'office-wifi', domain: 'links.example.com' })).toContain(
      'Created 2023-11-14T22:13:20.000Z. A copy goes to the audit log if it can be written there, without the password and user names of a Wi-Fi code.',
    );
  });

  it('getRouteQr returns the SVG source with the ephemeral note', async () => {
    const client = mockClient();
    const result = await getRouteQr(client, {
      path: '/linkedin',
      domain: 'links.example.com',
      fg: '#112233',
    });
    expect(client.getRouteQrSvg).toHaveBeenCalledWith('/linkedin', {
      domain: 'links.example.com',
      fg: '#112233',
      bg: undefined,
      size: undefined,
    });
    expect(result).toContain('ephemeral');
    expect(result).toContain('<svg>qr</svg>');
  });

  it('surfaces API errors verbatim instead of throwing', async () => {
    const client = mockClient({
      getQr: vi
        .fn<EdgeRouterClient['getQr']>()
        .mockRejectedValue(new Error('QR code not found: nope')),
    });
    expect(await getQr(client, { id: 'nope', domain: 'links.example.com' })).toBe(
      'Error: QR code not found: nope',
    );
  });
});
