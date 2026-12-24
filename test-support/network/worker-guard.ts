import net from 'node:net';
import { refuse } from '../../admin/test/network-guard.ts';

/**
 * The guard of the root suite, whose tests run in the Workers runtime. A request
 * that leaves a Worker goes through its outbound service, and outbound.ts refuses
 * all of those. This guard is above it, on the calls themselves, so that the test
 * that made one fails with it. A raw TCP connection does not pass that service:
 * `node:net` is refused here, and worker-sockets.ts stands in for
 * `cloudflare:sockets`. No test needs a server, so this machine is refused too.
 */
export function installWorkerGuard(): void {
  globalThis.fetch = async (): Promise<Response> => {
    throw refuse('fetch', 'out of the Worker');
  };
  for (const [api, original] of Object.entries({ WebSocket, EventSource })) {
    const guarded = new Proxy(original, {
      construct() {
        throw refuse(api as 'WebSocket' | 'EventSource', 'out of the Worker');
      },
    });
    Object.assign(globalThis, { [api]: guarded });
  }
  net.Socket.prototype.connect = () => {
    throw refuse('socket', 'out of the Worker');
  };
}
