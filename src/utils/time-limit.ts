/**
 * Run work with a time limit that covers all of it, also of calls that
 * take no signal, such as KV and D1. At the limit `signal` aborts and the result is a rejection with a `TimeoutError`, whether or
 * not the work reacts to the signal.
 */
export async function withinTime<T>(
  limitMs: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    const error = new DOMException('Time limit reached', 'TimeoutError');
    late.reject(error);
    controller.abort(error);
  }, limitMs);
  try {
    return await Promise.race([work(controller.signal), late.promise]);
  } finally {
    clearTimeout(timer);
  }
}
