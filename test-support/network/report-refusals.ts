import { afterAll, afterEach } from 'vitest';
import { blockedRequestsMessage, takeBlockedRequests } from '../../admin/test/network-guard.ts';

function failOnBlockedRequests(): void {
  const requests = takeBlockedRequests();
  if (requests.length > 0) throw new Error(blockedRequestsMessage(requests));
}

/**
 * Turns every recorded refusal into a failure of the test, or of the file, that
 * made it, also when the code under test swallowed it. For a setup file.
 */
export function reportRefusals(): void {
  afterEach(failOnBlockedRequests);
  afterAll(failOnBlockedRequests);
}
