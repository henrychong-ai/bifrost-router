/** What the tests of the Slack notices share (src/utils/slack-message.ts). */

/** Written out, not imported: the address must stay this constant. */
export const SLACK_API = 'https://slack.com/api/chat.postMessage';
/** Shaped like a bot token, and not one. No log line may hold `secretpart`. */
export const SLACK_TOKEN = 'xoxb-fixture-secretpart';
export const SLACK_CHANNEL = 'C0FIXTURE01';

/** The bindings that switch the backup alerts on. */
export const BACKUP_SLACK = {
  SLACK_BOT_TOKEN: SLACK_TOKEN,
  BACKUP_ALERT_SLACK_CHANNEL: SLACK_CHANNEL,
};

/** The bindings that switch the notice on a new feedback item on. */
export const FEEDBACK_SLACK = {
  SLACK_BOT_TOKEN: SLACK_TOKEN,
  FEEDBACK_SLACK_CHANNEL: SLACK_CHANNEL,
};

/** Slack's answer to a message it took: a new one each time, as a body is read once. */
export const slackOk = (): Response => Response.json({ ok: true });
/** Slack's answer to a message it refused: HTTP 200 all the same. */
export const slackRefused = (error: unknown): Response => Response.json({ ok: false, error });
