/**
 * The one Slack sender. The token is in a header and never
 * in the address, which Cloudflare's traces record; the sender reports a fixed
 * word, never throws, never logs, and is the only place that posts to Slack.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { postSlackMessage, slackTarget } from '../../src/utils/slack-message';
import { SLACK_API, SLACK_CHANNEL, SLACK_TOKEN, slackOk, slackRefused } from '../slack-fixture';

const TARGET = { token: SLACK_TOKEN, channel: SLACK_CHANNEL };
const mockFetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

const sources = import.meta.glob<string>(['../../src/**/*.ts', '!../../src/generated/**'], {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('slackTarget', () => {
  it.each([undefined, null, '', '   ', 42, {}, ['C0FIXTURE01']])(
    'is off, whatever the token, while the channel is %j',
    channel => {
      expect(slackTarget({ SLACK_BOT_TOKEN: SLACK_TOKEN }, channel)).toBeNull();
      expect(slackTarget({}, channel)).toBeNull();
    },
  );

  it('takes a channel id and a bot token, with the blanks around them removed', () => {
    expect(slackTarget({ SLACK_BOT_TOKEN: ` ${SLACK_TOKEN}\n` }, ` ${SLACK_CHANNEL} `)).toEqual(
      TARGET,
    );
    expect(slackTarget({ SLACK_BOT_TOKEN: SLACK_TOKEN }, 'G0FIXTURE01')).toMatchObject({
      channel: 'G0FIXTURE01',
    });
  });

  it.each([
    '#example-alerts',
    'example-alerts',
    // A person, a direct message, a lower-case id, one that is too short
    'U0FIXTURE01',
    'D0FIXTURE01',
    'c0fixture01',
    'C01',
    'https://hooks.slack.com/services/T000/B000/secretpart',
  ])('refuses the channel %s', channel => {
    expect(slackTarget({ SLACK_BOT_TOKEN: SLACK_TOKEN }, channel)).toBe('invalid');
  });

  it.each([
    undefined,
    '',
    42,
    'xoxb-',
    // A user token, and a bot token that expires (token rotation)
    'xoxp-fixture-secretpart',
    'xoxe.xoxb-fixture-secretpart',
    'https://hooks.slack.com/services/T000/B000/secretpart',
    // Nothing that could end the header or start another
    `${SLACK_TOKEN}\r\nX-Other: 1`,
    `${SLACK_TOKEN} ${SLACK_TOKEN}`,
  ])('refuses the token %j', token => {
    expect(slackTarget({ SLACK_BOT_TOKEN: token as string }, SLACK_CHANNEL)).toBe('invalid');
  });
});

const post = (message: object = {}, timeoutMs = 1000) =>
  postSlackMessage(TARGET, message, { timeoutMs });

/** Rejects or ends as the runtime does when the request's signal fires. */
const whenAborted = (init: RequestInit, end: (reason: Error) => void) =>
  init.signal?.addEventListener('abort', () => {
    const reason: unknown = init.signal?.reason;
    end(reason instanceof Error ? reason : new Error('abort reason is not an Error'));
  });

describe('postSlackMessage', () => {
  const lines: unknown[][] = [];
  beforeEach(() => {
    lines.length = 0;
    mockFetch.mockReset();
    vi.stubGlobal('fetch', mockFetch);
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        lines.push(args);
      });
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    // Whatever happened, the sender itself logged nothing
    if (lines.length > 0) throw new Error('the sender logged something');
  });

  it('posts to one constant address: the token in a header, the channel in the body', async () => {
    mockFetch.mockResolvedValue(slackOk());
    expect(await post({ text: 'x', channel: 'C0ELSEWHERE' })).toEqual({ ok: true });
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    // A trace records the whole address, so nothing in it may be secret
    expect(url).toBe(SLACK_API);
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${SLACK_TOKEN}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
    });
    // The checked channel wins over one in the message
    expect(JSON.parse(String(init.body))).toEqual({ text: 'x', channel: SLACK_CHANNEL });
    expect(String(init.body)).not.toContain(SLACK_TOKEN);
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('gives the status of a refusal or a redirect, never the text', async () => {
    mockFetch.mockResolvedValueOnce(new Response(SLACK_TOKEN, { status: 429 }));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 302 }));
    expect(await post()).toEqual({ ok: false, reason: 'http_status', status: 429 });
    expect(await post()).toEqual({ ok: false, reason: 'http_status', status: 302 });
  });

  it('releases the body of a refusal unread, also when that fails', async () => {
    const cancel = vi.fn<() => void>(() => {
      throw new Error(SLACK_TOKEN);
    });
    mockFetch.mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 500 }));
    expect(await post()).toEqual({ ok: false, reason: 'http_status', status: 500 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    'account_inactive',
    'channel_not_found',
    'invalid_auth',
    'is_archived',
    'missing_scope',
    'not_in_channel',
    'token_revoked',
  ])('names the refusal %s, which Slack sends with HTTP 200', async error => {
    mockFetch.mockResolvedValue(slackRefused(error));
    expect(await post()).toEqual({ ok: false, reason: error });
  });

  it.each([
    ['an unknown refusal', () => slackRefused(`no ${SLACK_TOKEN}`)],
    ['a refusal without a word', () => slackRefused(undefined)],
    ['a refusal that is no text', () => slackRefused({ token: SLACK_TOKEN })],
    ['an ok that is not true', () => Response.json({ ok: 'true' })],
    ['another shape', () => Response.json([SLACK_TOKEN])],
    ['no JSON', () => new Response(`ok ${SLACK_TOKEN}`)],
  ])('is not a delivery, and repeats nothing: %s', async (_label, answer) => {
    mockFetch.mockResolvedValue(answer());
    expect(await post()).toEqual({ ok: false, reason: 'refused' });
  });

  it('tells a timeout from another failure, and repeats neither message', async () => {
    mockFetch.mockRejectedValueOnce(new DOMException(SLACK_TOKEN, 'TimeoutError'));
    mockFetch.mockRejectedValueOnce(new TypeError(`fetch failed for ${SLACK_TOKEN}`));
    mockFetch.mockRejectedValueOnce('not an error');
    expect([await post(), await post(), await post()]).toEqual([
      { ok: false, reason: 'timeout' },
      { ok: false, reason: 'network' },
      { ok: false, reason: 'network' },
    ]);
  });

  it('gives up after the caller’s timeout, before the answer or in the middle of it', async () => {
    mockFetch.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          whenAborted(init, reject);
        }),
    );
    expect(await post({}, 20)).toEqual({ ok: false, reason: 'timeout' });
    mockFetch.mockImplementationOnce((_url: string, init: RequestInit) => {
      const answer = slackOk();
      vi.spyOn(answer, 'json').mockReturnValue(
        new Promise((_resolve, reject) => {
          whenAborted(init, reject);
        }),
      );
      return Promise.resolve(answer);
    });
    expect(await post({}, 20)).toEqual({ ok: false, reason: 'timeout' });
  });
});

/** Source with its comments removed (a `//` in a URL follows `:` and stays). */
const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/** The files whose code, without comments, matches. */
const filesWith = (pattern: RegExp) =>
  Object.entries(sources)
    .filter(([, source]) => pattern.test(withoutComments(source)))
    .map(([path]) => path.replace('../../', ''))
    .toSorted();

describe('the sources of the Worker', () => {
  it('hold no webhook address and read no webhook secret', () => {
    expect(Object.keys(sources)).toContain('../../src/backup/notifications.ts');
    expect(withoutComments('a; // hooks.slack.com\nb("https://a.example")')).toBe(
      'a; \nb("https://a.example")',
    );
    expect(filesWith(/hooks\.slack\.com|slack_?webhook/i)).toEqual([]);
  });

  it('name Slack’s API and read the token in the sender only', () => {
    expect(filesWith(/slack\.com\/api/)).toEqual(['src/utils/slack-message.ts']);
    expect(filesWith(/\.SLACK_BOT_TOKEN|\bSLACK_BOT_TOKEN\s*[},]/)).toEqual([
      'src/utils/slack-message.ts',
    ]);
    expect(filesWith(/\bpostSlackMessage\(/)).toEqual([
      'src/backup/notifications.ts',
      'src/utils/feedback-slack-notice.ts',
      'src/utils/slack-message.ts',
    ]);
  });
});
