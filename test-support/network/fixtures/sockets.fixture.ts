import { connect } from 'cloudflare:sockets';
import net from 'node:net';
import tls from 'node:tls';
import { expect, it } from 'vitest';

// scripts/network-guards.test.mjs listens there, and must hear nothing
const port = Number(import.meta.env.VITE_NETWORK_GUARD_PORT);

/** Whether a connection was opened; every error is swallowed. */
async function opens(attempt: () => Promise<unknown>): Promise<boolean> {
  try {
    await attempt();
    return true;
  } catch {
    return false;
  }
}
const connected = (socket: net.Socket) =>
  new Promise((resolve, reject) => {
    socket.on('connect', resolve).on('error', reject);
  });

it('swallows the refusal of raw TCP connections', async () => {
  expect([
    await opens(() => connect({ hostname: '127.0.0.1', port }).opened),
    await opens(async () => {
      const sockets = await import('cloudflare:sockets');
      await sockets.connect(`127.0.0.1:${port}`).opened;
    }),
    await opens(() => connected(net.connect(port, '127.0.0.1'))),
    await opens(() => connected(new net.Socket().connect({ port, host: '127.0.0.1' }))),
    await opens(() => connected(tls.connect({ port, host: '127.0.0.1' }))),
  ]).toEqual([false, false, false, false, false]);
});
