import { expect, it } from 'vitest';

it('swallows the refusal of a live request', async () => {
  const answer = await fetch('http://live.invalid/path').catch(() => 'swallowed');
  expect(answer).toBe('swallowed');
});
