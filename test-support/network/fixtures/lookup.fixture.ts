import dns, { lookup } from 'node:dns';
import { lookup as lookupPromise } from 'node:dns/promises';
import { expect, it } from 'vitest';

it('swallows the refusal of a name looked up through a named import', async () => {
  // Without the guard these would ask the system resolver
  expect(lookup).toBe(dns.lookup);
  const error = await new Promise(resolve => {
    lookup('live.invalid', found => resolve(found));
  });
  expect(String(error)).toContain('[network-guard] dns');
  await expect(lookupPromise('live.invalid')).rejects.toThrow('[network-guard] dns');
});
