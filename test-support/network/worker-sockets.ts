import { refuse } from '../../admin/test/network-guard.ts';

/**
 * Stands in for the module `cloudflare:sockets` in the root suite
 * (vitest.config.ts). A raw TCP connection does not pass the Worker's outbound
 * service, so it has to be refused where it is made.
 */
export function connect(): never {
  throw refuse('socket', 'out of the Worker');
}
