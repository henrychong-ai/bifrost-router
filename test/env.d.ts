// Types the `env` that `cloudflare:test` provides (Cloudflare.Env) as the
// Worker's bindings; `wrangler types --include-env=false` leaves it empty.
import type { Bindings } from '../src/types';

/**
 * What vitest.config.ts gives every test Worker. The deployed Worker may lack each of
 * them, so `Bindings` calls them optional; a test need not ask.
 */
type Provided =
  | 'FILES_BUCKET'
  | 'ASSETS_BUCKET'
  | 'BACKUP_BUCKET'
  | 'FEEDBACK_BUCKET'
  | 'ADMIN_API_KEY'
  | 'R2_COPY_SIZE_LIMIT_MB';

declare global {
  namespace Cloudflare {
    interface Env extends Omit<Bindings, Provided>, Required<Pick<Bindings, Provided>> {}
  }
}
