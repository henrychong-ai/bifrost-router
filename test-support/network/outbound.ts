/**
 * The outbound service of the root suite's Workers, on the Node side: everything
 * that leaves a Worker ends here and goes no further. worker-guard.ts catches a
 * call before it gets this far. What still arrives was made in a way that guard
 * does not know, and no test can be named for it, so it fails the whole run when
 * that ends: this file is the suite's `globalSetup` as well. As in the other
 * guards, no address is printed: CI logs are public.
 */

// The config and the global setup are loaded apart from each other, in one process
const COUNT = Symbol.for('bifrost.test.refusedOutbound');
const shared = globalThis as { [COUNT]?: number };

/** Refuses a request that leaves a Worker; for `outboundService` in vitest.config.ts. */
export function refuseOutbound(): never {
  shared[COUNT] = (shared[COUNT] ?? 0) + 1;
  throw new Error('[network-guard] a request out of the Worker is blocked in tests');
}

/** Vitest's global setup: the function it returns runs after the last test. */
export default function reportOutbound() {
  return () => {
    const count = shared[COUNT] ?? 0;
    shared[COUNT] = 0;
    if (count > 0) {
      throw new Error(`[network-guard] ${count} request(s) left a Worker and were blocked`);
    }
  };
}
