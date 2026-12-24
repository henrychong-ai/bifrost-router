/** Reading an answer no further than a limit: for the API client and the dashboard's own. */

/**
 * The most of one JSON answer either client reads: one generous limit for every
 * endpoint, far above a normal listing, so an answer that never ends cannot fill the
 * memory. It counts the decoded bytes. The text answers (QR images, the changelog)
 * and a file download are not JSON and not counted.
 */
export const MAX_JSON_ANSWER_BYTES = 32 * 1024 * 1024;

/**
 * Hand each chunk of `body` to `take` as it arrives. False once more than `limit` bytes
 * came: reading stops there, and the rest is given up.
 */
export async function readUpTo(
  body: ReadableStream<Uint8Array<ArrayBuffer>> | null,
  limit: number,
  take: (chunk: Uint8Array<ArrayBuffer>) => void,
): Promise<boolean> {
  if (body === null) return true;
  const reader = body.getReader();
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return true;
    received += value.byteLength;
    if (received > limit) {
      // Not awaited: a cancel that fails or hangs must not hide the verdict
      void reader.cancel().catch(() => {});
      return false;
    }
    take(value);
  }
}
