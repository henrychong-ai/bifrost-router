import { MAX_JSON_ANSWER_BYTES } from '@bifrost/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env', () => ({
  env: { API_ORIGIN: 'https://api.example.test' },
}));

import { backupApi, routesApi } from './api-client';
import { AnswerTooLargeError, isUncertainAnswer } from './api-error';
import { isFinalAnswer } from './query-retry';

const MIB = 1024 * 1024;
const failureOf = (call: Promise<unknown>) => call.catch((error: unknown) => error);
const answerWith = (body: BodyInit) =>
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => new Response(body)),
  );

/** An answer that never ends, in chunks of 1 MiB. */
function endless() {
  const state = { sent: 0, cancelled: false };
  const chunk = new Uint8Array(MIB).fill(97);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      state.sent += MIB;
      controller.enqueue(chunk);
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { body, state };
}

describe('an answer over the limit', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each<[string, () => Promise<unknown>]>([
    ['a listing', () => routesApi.list('links.example.com')],
    ['the backup status', () => backupApi.health()],
  ])('is given up while it is read: %s', async (_name, read) => {
    const { body, state } = endless();
    answerWith(body);
    const error = await failureOf(read());
    expect(error).toBeInstanceOf(AnswerTooLargeError);
    expect(error).toMatchObject({ message: 'The answer was over 32 MiB, so it was not read.' });
    expect(state.cancelled).toBe(true);
    expect(state.sent).toBeLessThan(MAX_JSON_ANSWER_BYTES + 4 * MIB);
    // Asked for again it would be as large; after a write nobody knows
    expect(isFinalAnswer(error)).toBe(true);
    expect(isUncertainAnswer(error)).toBe(true);
  });

  it('other answers read as before: not JSON, and one that breaks off', async () => {
    answerWith('<html>');
    expect(await failureOf(backupApi.health())).toBeInstanceOf(SyntaxError);
    answerWith(
      new ReadableStream({ pull: controller => controller.error(new TypeError('reset')) }),
    );
    expect(await failureOf(backupApi.health())).toBeInstanceOf(TypeError);
  });
});
