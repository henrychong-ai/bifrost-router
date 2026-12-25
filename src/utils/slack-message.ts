/**
 * The one sender for Slack messages: the backup alert and the notice of a large
 * database (`src/backup/notifications.ts`), and the notice on a new feedback item
 * (`src/utils/feedback-slack-notice.ts`). The caller keeps its channel, message,
 * timeout and log line; the token, the checks and the request live here.
 *
 * ⚠️ Why a bot token and not an incoming webhook: a webhook's secret is the PATH of
 * its address, and Cloudflare's automatic traces record the address of every
 * outgoing `fetch` (`url.full`, `url.path`); `observability.redact_query_string`
 * removes query strings only. Here the address is a constant, the token travels in
 * the `Authorization` header and the channel in the body, and Cloudflare documents
 * neither as recorded. Never post to a `hooks.slack.com` address from the Worker (a
 * source scan in test/utils/slack-message.test.ts refuses it).
 *
 * This module never logs, and never puts the token, the channel, the message or
 * Slack's own text in a result.
 */

import { isRecord } from '@bifrost/shared';
import type { Bindings } from '../types';
import { guard, readResponseJson } from './boundary';
import { errorName } from './error-name';

/** The one address: no part of it is secret or differs between notices. */
const SLACK_POST_MESSAGE_URL = 'https://slack.com/api/chat.postMessage';

/**
 * A bot token that does not expire. An app with token rotation switched on
 * gets one that expires after hours (`xoxe.xoxb-…`), which nothing here renews:
 * refused, like a user token or a webhook address.
 */
const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,250}$/;

/** A channel id (`C…`, or `G…` for an older private channel), never a name or a person. */
const CHANNEL_ID = /^[CG][A-Z0-9]{8,20}$/;

/** Where a notice goes, checked by {@link slackTarget}. */
export interface SlackTarget {
  token: string;
  channel: string;
}

/**
 * The target of one notice. Its channel is its switch: null (off) while the
 * channel is unset, blank or not a string. With a channel, `invalid` unless it
 * is a channel id and `SLACK_BOT_TOKEN` is a bot token. Never throws.
 */
export function slackTarget(
  env: Pick<Bindings, 'SLACK_BOT_TOKEN'>,
  channelBinding: unknown,
): SlackTarget | 'invalid' | null {
  const channel = typeof channelBinding === 'string' ? channelBinding.trim() : '';
  if (!channel) return null;
  const binding: unknown = env.SLACK_BOT_TOKEN;
  const token = typeof binding === 'string' ? binding.trim() : '';
  return BOT_TOKEN.test(token) && CHANNEL_ID.test(channel) ? { token, channel } : 'invalid';
}

/** Slack's refusals that name what to repair; any other is `refused`. */
const KNOWN_REFUSALS = [
  'account_inactive',
  'channel_not_found',
  'invalid_auth',
  'is_archived',
  'missing_scope',
  'not_in_channel',
  'token_revoked',
] as const;

/** A fixed word for why a message was not confirmed. */
export type SlackFailure =
  'http_status' | 'timeout' | 'network' | 'refused' | (typeof KNOWN_REFUSALS)[number];

/** How a delivery ended. A failure is a fixed word, never a message. */
export type SlackDelivery =
  | { ok: true }
  | { ok: false; reason: 'http_status'; status: number }
  | { ok: false; reason: Exclude<SlackFailure, 'http_status'> };

const slackAnswer = guard(isRecord);

/**
 * POST one message to a target {@link slackTarget} has checked. Never throws
 * or rejects. Slack answers a refused message with HTTP 200 and `ok: false`,
 * so only `ok: true` in the body is a delivery. A redirect is not followed (it
 * would carry the message elsewhere) and counts as `http_status`.
 */
export async function postSlackMessage(
  { token, channel }: SlackTarget,
  message: object,
  { timeoutMs }: { timeoutMs: number },
): Promise<SlackDelivery> {
  // Bounds the whole call, the answer's body included
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(SLACK_POST_MESSAGE_URL, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ ...message, channel }),
      signal,
    });
    if (!response.ok) {
      // Released, never read: a body that fails to cancel changes nothing
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, reason: 'http_status', status: response.status };
    }
    const answer = await readResponseJson(response, slackAnswer);
    if (answer.status !== 'ok')
      return { ok: false, reason: signal.aborted ? 'timeout' : 'refused' };
    if (answer.value['ok'] === true) return { ok: true };
    const error = answer.value['error'];
    return { ok: false, reason: KNOWN_REFUSALS.find(known => known === error) ?? 'refused' };
  } catch (error) {
    // The class only: an error's message can repeat the request
    return { ok: false, reason: errorName(error) === 'TimeoutError' ? 'timeout' : 'network' };
  }
}
