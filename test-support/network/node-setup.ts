// The setup file of the packages whose tests run in plain Node, shared and mcp:
// no test may reach a host other than this machine. Node's fetch, http and every
// client library open their connections with the method the transport guard
// replaces (admin/test/transport-guard.ts).
import { installTransportGuard } from '../../admin/test/transport-guard.ts';
import { reportRefusals } from './report-refusals.ts';

installTransportGuard();
reportRefusals();
