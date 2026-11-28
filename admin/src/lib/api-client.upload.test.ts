import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: { API_ORIGIN: 'https://api.example.test' },
}));

import { storageApi } from './api-client';
import { ApiError, DownloadStoppedError, MalformedAnswerError } from './api-error';

/**
 * The upload's answer is read as untrusted data (v1.49.0): a 2xx must say `success: true` and name the
 * stored key, else it is `MalformedAnswerError`, never a success. Before,
 * the client cast the body and handed back whatever `data` was.
 */
function answer(body: string, status = 201) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () => new Response(body, { status, headers: { 'content-type': 'application/json' } }),
    );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const file = () => new File(['x'], 'card.jpg', { type: 'image/jpeg' });

describe('storageApi.uploadObject', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a well-formed answer gives the stored key', async () => {
    answer(JSON.stringify({ success: true, data: { key: 'previews/a.jpg', size: 3 } }));
    await expect(storageApi.uploadObject('assets', file(), 'previews/a.jpg')).resolves.toEqual({
      key: 'previews/a.jpg',
    });
  });

  it.each([
    ['success false', JSON.stringify({ success: false, data: { key: 'a.jpg' } })],
    ['no data', JSON.stringify({ success: true })],
    ['a number key', JSON.stringify({ success: true, data: { key: 42 } })],
    ['no key', JSON.stringify({ success: true, data: {} })],
    ['null', 'null'],
    ['a list', '[]'],
    ['not JSON', 'stored!'],
  ])('a 2xx answer with %s is MalformedAnswerError, never a success', async (_label, body) => {
    answer(body);
    await expect(storageApi.uploadObject('assets', file(), 'a.jpg')).rejects.toBeInstanceOf(
      MalformedAnswerError,
    );
  });

  it('a refusal is still the API error, with its code', async () => {
    answer(
      JSON.stringify({ success: false, error: 'Object exists', code: 'STORE_OBJECT_EXISTS' }),
      409,
    );
    const error: unknown = await storageApi
      .uploadObject('assets', file(), 'a.jpg')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: 'STORE_OBJECT_EXISTS' });
  });

  it('passes the abort signal to the request', async () => {
    // The stub settles only through the signal it receives: an abort the
    // client did not forward would leave the upload pending
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            );
          }),
      ),
    );
    const controller = new AbortController();
    const aborted = storageApi.uploadObject('assets', file(), 'a.jpg', {
      signal: controller.signal,
    });
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    const fetchMock = answer(JSON.stringify({ success: true, data: { key: 'a.jpg' } }));
    // Without one, no signal is sent
    await storageApi.uploadObject('assets', file(), 'a.jpg');
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('signal');
  });
});

/** A streamed answer of `chunks`, recording whether its body was cancelled. */
function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[seen.pulled];
      seen.pulled += 1;
      if (next) controller.enqueue(next);
      else controller.close();
    },
    cancel() {
      seen.cancelled = true;
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { headers })),
  );
  return seen;
}

describe('storageApi.downloadObject, bounded and checked', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('without options it reads the whole body, as the Storage page does', async () => {
    streamed([new Uint8Array(5), new Uint8Array(5)]);
    expect((await storageApi.downloadObject('files', 'a.png')).size).toBe(10);
  });

  it('a stated length within maxBytes is read by the browser, whole, with its type', async () => {
    const seen = streamed([new Uint8Array(4), new Uint8Array(6)], {
      'Content-Type': 'image/png',
      'Content-Length': '10',
    });
    const blob = await storageApi.downloadObject('files', 'a.png', { maxBytes: 10 });
    expect(blob.size).toBe(10);
    expect(blob.type).toBe('image/png');
    expect(seen.cancelled).toBe(false);
  });

  it('a stated length past maxBytes is cancelled unread', async () => {
    const seen = streamed([new Uint8Array(6)], { 'Content-Length': '11' });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'too-large' });
    expect(seen.cancelled).toBe(true);
    // At most the stream's own first pull, on construction: nothing was read
    expect(seen.pulled).toBeLessThanOrEqual(1);
  });

  it('with no stated length the body is counted: within maxBytes it is returned', async () => {
    streamed([new Uint8Array(4), new Uint8Array(6)], { 'Content-Type': 'image/png' });
    const blob = await storageApi.downloadObject('files', 'a.png', { maxBytes: 10 });
    expect(blob.size).toBe(10);
    expect(blob.type).toBe('image/png');
  });

  it('with no usable stated length, past maxBytes the stream is cancelled', async () => {
    const answers: Record<string, string>[] = [
      {},
      { 'Content-Length': 'x' },
      { 'Content-Length': '-1' },
    ];
    for (const headers of answers) {
      const seen = streamed([new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)], headers);
      const error: unknown = await storageApi
        .downloadObject('files', 'a.png', { maxBytes: 10 })
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(DownloadStoppedError);
      expect(error).toMatchObject({ reason: 'too-large' });
      expect(seen.cancelled).toBe(true);
      expect(seen.pulled).toBeLessThan(4);
      vi.unstubAllGlobals();
    }
  });

  it('an abort ends a counted read part-way', async () => {
    const controller = new AbortController();
    // The stub ends the body only through the signal the request was given,
    // so this fails unless the client forwards it
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (_input, init) => {
        const received = init?.signal;
        const body = new ReadableStream<Uint8Array>({
          start(stream) {
            stream.enqueue(new Uint8Array(2));
            received?.addEventListener('abort', () =>
              stream.error(new DOMException('aborted', 'AbortError')),
            );
          },
        });
        return new Response(body);
      }),
    );
    const pending = storageApi.downloadObject('files', 'a.png', {
      maxBytes: 10,
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a refused check cancels the body unread', async () => {
    const seen = streamed([new Uint8Array(6)], { 'Content-Type': 'video/mp4' });
    const check = vi.fn<(headers: Headers) => boolean>().mockReturnValue(false);
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { check, maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'refused' });
    expect(check.mock.calls[0]?.[0].get('Content-Type')).toBe('video/mp4');
    expect(seen.cancelled).toBe(true);
  });

  it('passes the abort signal to the request', async () => {
    streamed([]);
    const controller = new AbortController();
    await storageApi.downloadObject('files', 'a.png', { signal: controller.signal });
    const fetchMock = vi.mocked(fetch);
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
  });
});
