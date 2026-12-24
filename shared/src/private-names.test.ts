import { describe, expect, it } from 'vitest';
import { isPrivateNetworkName } from './private-names.js';

describe('isPrivateNetworkName', () => {
  it.each([
    'printer',
    'localhost',
    'dash.your-tailnet.ts.net',
    'NAS.LAN.',
    'router.home.arpa',
    'x.corp',
    'x.home',
    'x.intranet',
    'x.private',
    'x.localdomain',
  ])('%s is a private name', host => expect(isPrivateNetworkName(host)).toBe(true));

  // Addresses are the outbound host policy's work
  it.each(['example.com', 'ts.net.example.com', 'home.co', '[::1]', '10.0.0.1'])(
    '%s is not',
    host => expect(isPrivateNetworkName(host)).toBe(false),
  );
});
