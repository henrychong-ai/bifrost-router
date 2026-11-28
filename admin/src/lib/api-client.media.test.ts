import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: { API_ORIGIN: 'https://api.example.test' },
}));

import { storageApi } from './api-client';
import { ApiError, MalformedAnswerError } from './api-error';
import { DASHBOARD_REQUEST_HEADER } from './dashboard-request';

/**
 * The film's signed address (v1.49.0): asked for with the dashboard header, and the answer read as
 * untrusted data. Only an address of exactly the shape the dashboard gate
 * admits is ever handed to a media element.
 */
const TOKEN = `m1.1764316800.${'Ab0-_'.repeat(4)}.${'A'.repeat(43)}`;
const ADDRESS = `/api/storage/assets/objects/films/a%20b.mp4?media=${TOKEN}`;

function answer(body: string, status = 200) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () => new Response(body, { status, headers: { 'content-type': 'application/json' } }),
    );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('storageApi.mediaAddress', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks with a JSON body and the dashboard header, and gives the address', async () => {
    const fetchMock = answer(
      JSON.stringify({ success: true, data: { url: ADDRESS, expiresAt: '2026-11-28T12:02:00Z' } }),
    );
    const signal = new AbortController().signal;
    await expect(storageApi.mediaAddress('assets', 'films/a b.mp4', signal)).resolves.toBe(ADDRESS);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe('https://api.example.test/api/storage/assets/media-address');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe(JSON.stringify({ key: 'films/a b.mp4' }));
    expect(init?.signal).toBe(signal);
    const headers = new Headers(init?.headers);
    expect(headers.get(DASHBOARD_REQUEST_HEADER)).toBe('1');
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it.each([
    ['another origin', `https://evil.example${ADDRESS}`],
    ['a protocol-relative address', `//evil.example${ADDRESS}`],
    ['another API path', `/api/routes?media=${TOKEN}`],
    ['a second parameter', `${ADDRESS}&x=1`],
    ['no token', '/api/storage/assets/objects/a.mp4'],
    ['a blob address', 'blob:https://dashboard.example.com/x'],
  ])('refuses an answer naming %s', async (_label, url) => {
    answer(JSON.stringify({ success: true, data: { url } }));
    await expect(storageApi.mediaAddress('assets', 'films/a.mp4')).rejects.toBeInstanceOf(
      MalformedAnswerError,
    );
  });

  it.each([
    ['no success flag', JSON.stringify({ data: { url: ADDRESS } })],
    ['a url that is not text', JSON.stringify({ success: true, data: { url: 1 } })],
    ['no data', JSON.stringify({ success: true })],
    ['a body that is not JSON', 'not json'],
  ])('refuses an answer with %s', async (_label, body) => {
    answer(body);
    await expect(storageApi.mediaAddress('assets', 'films/a.mp4')).rejects.toBeInstanceOf(
      MalformedAnswerError,
    );
  });

  it('a refusal is an ApiError with its status and code', async () => {
    answer(
      JSON.stringify({ success: false, error: 'Bad', message: 'Bad', code: 'BAD_REQUEST' }),
      400,
    );
    const error = await storageApi.mediaAddress('assets', 'a.mp4').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(400);
    expect((error as ApiError).code).toBe('BAD_REQUEST');
  });
});
