// The guard of the Node tests under scripts/, loaded with `--import` before each
// test file: no test may reach a host other than this machine. Those tests run
// under node:test, so a refusal the code under test swallows fails the file when
// its process ends. A process that a test starts itself is not guarded.
import { blockedRequestsMessage, takeBlockedRequests } from '../../admin/test/network-guard.ts';
import { installTransportGuard } from '../../admin/test/transport-guard.ts';

installTransportGuard();
process.on('exit', () => {
  const requests = takeBlockedRequests();
  if (requests.length === 0) return;
  console.error(blockedRequestsMessage(requests));
  process.exitCode = 1;
});
