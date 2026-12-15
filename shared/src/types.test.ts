import { afterEach, describe, expect, it } from 'vitest';
import {
  CLOUDFLARE_ZONE_IDS,
  getZoneIdForDomain,
  isSupportedDomain,
  ownEntry,
  SUPPORTED_DOMAINS,
} from './types.js';

describe('types', () => {
  describe('SUPPORTED_DOMAINS', () => {
    it('contains expected domains', () => {
      expect(SUPPORTED_DOMAINS).toContain('links.example.com');
      expect(SUPPORTED_DOMAINS).toContain('example.com');
      expect(SUPPORTED_DOMAINS).toContain('secondary.example.net');
      expect(SUPPORTED_DOMAINS.length).toBe(9);
    });
  });

  describe('isSupportedDomain', () => {
    it('returns true for supported domains', () => {
      expect(isSupportedDomain('links.example.com')).toBe(true);
      expect(isSupportedDomain('example.com')).toBe(true);
      expect(isSupportedDomain('secondary.example.net')).toBe(true);
    });

    it('returns false for unsupported domains', () => {
      expect(isSupportedDomain('unsupported.example.org')).toBe(false);
      expect(isSupportedDomain('localhost')).toBe(false);
      expect(isSupportedDomain('')).toBe(false);
    });
  });
});

/** Names every plain object inherits, which a plain `table[name]` reads back. */
const INHERITED_NAMES = ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf'];

describe('ownEntry', () => {
  const table: Readonly<Record<string, string>> = { known: 'value', empty: '' };

  it('reads an own entry, an empty value included', () => {
    expect(ownEntry(table, 'known')).toBe('value');
    expect(ownEntry(table, 'empty')).toBe('');
  });

  it('reads nothing for a name the table does not hold', () => {
    expect(ownEntry(table, 'missing')).toBeUndefined();
    expect(ownEntry(table, '')).toBeUndefined();
  });

  it.each(INHERITED_NAMES)('reads nothing for %s, an inherited object member', name => {
    expect(ownEntry(table, name)).toBeUndefined();
  });

  it('reads an own entry named like an inherited member', () => {
    const own: Record<string, string> = Object.fromEntries([['constructor', 'own']]);
    expect(ownEntry(own, 'constructor')).toBe('own');
  });
});

describe('getZoneIdForDomain reads own entries only', () => {
  afterEach(() => {
    for (const key of Object.keys(CLOUDFLARE_ZONE_IDS))
      Reflect.deleteProperty(CLOUDFLARE_ZONE_IDS, key);
  });

  it('finds a configured zone and its subdomains', () => {
    CLOUDFLARE_ZONE_IDS['example.com'] = 'zone-one';
    expect(getZoneIdForDomain('example.com')).toBe('zone-one');
    expect(getZoneIdForDomain('links.example.com')).toBe('zone-one');
    expect(getZoneIdForDomain('example.net')).toBeUndefined();
  });

  it.each(INHERITED_NAMES)('%s names no zone', name => {
    expect(getZoneIdForDomain(name)).toBeUndefined();
  });
});
