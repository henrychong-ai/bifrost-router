import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: { API_ORIGIN: 'https://api.example.test' },
}));

import { ERROR_BODY_MAX_BYTES, storageApi } from './api-client';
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

  it('names the version it replaces, and only when there is one', async () => {
    const sent = answer(JSON.stringify({ success: true, data: { key: 'a.jpg' } }));
    const form = () => sent.mock.lastCall?.[1]?.body as FormData;
    await storageApi.uploadObject('assets', file(), 'a.jpg', {
      overwrite: true,
      expectedVersion: 'v1',
    });
    expect([form().get('overwrite'), form().get('expectedVersion')]).toEqual(['true', 'v1']);
    await storageApi.uploadObject('assets', file(), 'a.jpg');
    expect([form().has('overwrite'), form().has('expectedVersion')]).toEqual([false, false]);
  });

  it('a well-formed answer gives the stored key', async () => {
    answer(JSON.stringify({ success: true, data: { key: 'previews/a.jpg', size: 3 } }));
    // And what else it says of the stored object
    await expect(storageApi.uploadObject('assets', file(), 'previews/a.jpg')).resolves.toEqual({
      key: 'previews/a.jpg',
      size: 3,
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

  it('says of which file it is a picture, only when it is one', async () => {
    const fetchMock = answer(JSON.stringify({ success: true, data: { key: 'a.jpg' } }));
    await storageApi.uploadObject('assets', file(), 'a.jpg', { pictureOf: 'docs/a.pdf' });
    await storageApi.uploadObject('assets', file(), 'a.jpg');
    const sent = fetchMock.mock.calls.map(([, init]) =>
      init?.body instanceof FormData ? init.body.get('pictureOf') : 'no form',
    );
    expect(sent).toEqual(['docs/a.pdf', null]);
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
function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}, status = 200) {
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
    vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { headers, status })),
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

  it('a stated length within maxBytes is read, whole, with its type', async () => {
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
    const seen = streamed([new Uint8Array(6)], { 'Content-Type': 'video/mp4' }, 203);
    const check = vi.fn<(headers: Headers, status: number) => boolean>().mockReturnValue(false);
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { check, maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'refused' });
    expect(check.mock.calls[0]?.[0].get('Content-Type')).toBe('video/mp4');
    // The answer's status is handed over too (v1.51.2)
    expect(check.mock.calls[0]?.[1]).toBe(203);
    expect(seen.cancelled).toBe(true);
  });

  // v1.51.2: a stated length no longer lets the body through uncounted
  it('a body longer than its stated length is cancelled as soon as it passes it', async () => {
    const seen = streamed([new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)], {
      'Content-Length': '5',
    });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DownloadStoppedError);
    expect(error).toMatchObject({ reason: 'wrong-length' });
    expect(seen.cancelled).toBe(true);
    expect(seen.pulled).toBeLessThan(4);
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a negative number', -1],
  ])('a limit of %s bounds nothing: the body is cancelled unread', async (_label, maxBytes) => {
    const seen = streamed([new Uint8Array(4), new Uint8Array(4)], { 'Content-Length': '8' });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DownloadStoppedError);
    expect(error).toMatchObject({ reason: 'too-large' });
    expect(seen.cancelled).toBe(true);
    // At most the stream's own first pull, on construction: nothing was read
    expect(seen.pulled).toBeLessThanOrEqual(1);
  });

  it('a stated length too large to hold exactly is past maxBytes: cancelled unread', async () => {
    const seen = streamed([new Uint8Array(6)], { 'Content-Length': '9'.repeat(30) });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'too-large' });
    expect(seen.cancelled).toBe(true);
  });

  it('a body shorter than its stated length is refused', async () => {
    streamed([new Uint8Array(4)], { 'Content-Length': '8' });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'wrong-length' });
  });

  it('a body past maxBytes is stopped there whatever length it states', async () => {
    const seen = streamed([new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)], {
      'Content-Length': '10',
    });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DownloadStoppedError);
    expect(seen.cancelled).toBe(true);
    expect(seen.pulled).toBeLessThan(4);
  });

  it('under a content coding the stated length is the coded one: only maxBytes bounds the body', async () => {
    streamed([new Uint8Array(6), new Uint8Array(3)], {
      'Content-Encoding': 'gzip',
      'Content-Length': '4',
    });
    expect((await storageApi.downloadObject('files', 'a.png', { maxBytes: 10 })).size).toBe(9);

    const seen = streamed([new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)], {
      'Content-Encoding': 'gzip',
      'Content-Length': '4',
    });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: 'too-large' });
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

/** An error answer of `chunks`, recording how much of it was pulled and whether it was cancelled. */
function failedWith(chunks: Uint8Array[], status = 500, headers: Record<string, string> = {}) {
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
    vi.fn<typeof fetch>().mockImplementation(async () => new Response(body, { status, headers })),
  );
  return seen;
}

const text = (value: string) => new TextEncoder().encode(value);

// v1.51.2: an error answer's body is read up to a fixed size, counted as it streams
describe('error bodies are bounded', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a huge error body is read only up to 64 KiB, the rest cancelled unread', async () => {
    expect(ERROR_BODY_MAX_BYTES).toBe(64 * 1024);
    // 1 MiB of text in 16 KiB chunks
    const chunks = Array.from({ length: 64 }, () => text('x'.repeat(16 * 1024)));
    const seen = failedWith(chunks, 502, { 'Content-Type': 'text/plain' });
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png', { maxBytes: 10 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 502 });
    expect(seen.cancelled).toBe(true);
    // Four chunks fill the limit; the stream may have pulled one ahead
    expect(seen.pulled).toBeLessThanOrEqual(6);
  });

  it('an error body that never ends does not hold the request', async () => {
    let pulled = 0;
    let cancelled = false;
    // Endless to the client, but with a hard end of its own (a fixed number of
    // reads, 512 KiB, then an error): a client that does not cap the body fails
    // this test quickly instead of buffering without bound
    const READS_BEFORE_ERROR = 64;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > READS_BEFORE_ERROR) {
          controller.error(new TypeError('the test stream has a hard end'));
          return;
        }
        controller.enqueue(text('y'.repeat(8 * 1024)));
      },
      cancel() {
        cancelled = true;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(endless, { status: 500 })),
    );
    await expect(storageApi.getObjectMeta('files', 'a.png')).rejects.toBeInstanceOf(ApiError);
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(20);
  });

  it('an envelope cut at the limit is not read as JSON: its code is never trusted', async () => {
    const envelope = JSON.stringify({
      success: false,
      error: 'STORE_OBJECT_EXISTS',
      message: 'exists',
      pad: 'z'.repeat(70 * 1024),
    });
    failedWith([text(envelope)], 409, { 'Content-Type': 'application/json' });
    const error: unknown = await storageApi
      .uploadObject('assets', file(), 'a.jpg')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, code: undefined, message: 'HTTP 409' });
  });

  it('a plain text body cut at the limit is still shown, cut to its usual length', async () => {
    failedWith([text('Bad gateway '.repeat(10_000))], 502);
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message.startsWith('Bad gateway')).toBe(true);
    expect((error as ApiError).message.length).toBeLessThan(1000);
  });

  it('an envelope within the limit keeps its code and message', async () => {
    failedWith(
      [text('{"success":false,"error":"STORE_OBJECT_EXISTS",'), text('"message":"exists"}')],
      409,
    );
    const error: unknown = await storageApi
      .uploadObject('assets', file(), 'a.jpg')
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 409, code: 'STORE_OBJECT_EXISTS' });
  });

  it('a body that breaks off part-way is a cut body', async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(text('{"success":false,"error":"QR_NOT_FOUND"'));
        controller.error(new TypeError('network'));
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async () => new Response(broken, { status: 404 })),
    );
    const error: unknown = await storageApi
      .downloadObject('files', 'a.png')
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ status: 404, code: undefined, message: 'HTTP 404' });
  });
});
