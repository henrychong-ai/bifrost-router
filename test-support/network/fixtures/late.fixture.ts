import { afterAll, expect, it } from 'vitest';

afterAll(async () => {
  await fetch('http://live.invalid/path').catch(() => 'swallowed');
});

it('is over before the file asks for something', () => {
  expect(true).toBe(true);
});
