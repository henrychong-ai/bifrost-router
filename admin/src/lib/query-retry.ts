import { z } from 'zod';
import { AnswerTooLargeError, ApiError, MalformedAnswerError } from './api-error';

/** Refusals of the moment, not of the request: asking again can change them. */
const PASSING_REFUSALS = new Set([408, 425, 429]);

/**
 * Whether a failed read is the server's own final answer: a refusal (a 4xx,
 * such as "not found", "not signed in" or "stored in a shape that cannot be
 * read"), or an answer that arrived whole and is not what the dashboard can
 * read. The same request reads the same way, so asking again only delays what
 * the page has to say. A failure without an answer, a 5xx and a rate limit are
 * not final.
 */
export function isFinalAnswer(error: unknown): boolean {
  if (error instanceof AnswerTooLargeError) return true;
  if (error instanceof ApiError) {
    return error.status >= 400 && error.status < 500 && !PASSING_REFUSALS.has(error.status);
  }
  return (
    error instanceof MalformedAnswerError ||
    error instanceof z.ZodError ||
    // `response.json()` of a body that is not JSON; one that breaks off
    // part-way is a TypeError
    error instanceof SyntaxError
  );
}

/** A query's `retry`: at most `times` more requests, none after a final answer. */
export const retryReads =
  (times: number) =>
  (failureCount: number, error: Error): boolean =>
    failureCount < times && !isFinalAnswer(error);
