import { expect, it } from 'vitest';

it('leaves the Worker in a way the guard above does not see', async () => {
  // The runtime's own class, which the guard put another in front of
  const Original = WebSocket.prototype.constructor as typeof WebSocket;
  const outcome = await new Promise(resolve => {
    new Original('ws://below.invalid/path').addEventListener('error', () => resolve('swallowed'));
  });
  expect(outcome).toBe('swallowed');
});
