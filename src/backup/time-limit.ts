/**
 * A limit for calls to R2 and KV: one that never answers must end like one that
 * failed, or it would hold up the run until Cloudflare ends it, and cost the night.
 */

/** How long one storage call, or one piece of a stored file, may take. */
export const STORAGE_LIMIT_MS = 30_000;

export class StorageTimeoutError extends Error {
  constructor() {
    super('Storage did not answer in time');
    this.name = 'StorageTimeoutError';
  }
}

/**
 * Wait for `call`, but not longer than the limit. The call itself goes on: a write can
 * still land later, which is one more reason why nothing here replaces.
 */
export async function inTime<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new StorageTimeoutError()), STORAGE_LIMIT_MS);
  });
  try {
    return await Promise.race([call, tooLate]);
  } finally {
    clearTimeout(timer);
  }
}

/** The calls the backup system makes to `bucket`, each with a limit of its own. */
export function withTimeLimits(bucket: R2Bucket): R2Bucket {
  const limited = {
    head: async (...args: Parameters<R2Bucket['head']>) => inTime(bucket.head(...args)),
    get: async (key: string, options?: R2GetOptions) => inTime(bucket.get(key, options)),
    put: async (...args: Parameters<R2Bucket['put']>) => inTime(bucket.put(...args)),
    list: async (...args: Parameters<R2Bucket['list']>) => inTime(bucket.list(...args)),
  };
  return limited as unknown as R2Bucket;
}
