/**
 * The Worker's name-keyed tables are read by own entries only (`ownEntry`,
 * `@bifrost/shared`). A plain `table[name]` with a name such as
 * `constructor` reads back an inherited member; its text then became an
 * environment key or a list to walk. `scripts/check-name-keyed-reads.mjs`
 * keeps every listed table on the helper.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  type Bindings,
  CLOUDFLARE_ZONE_IDS,
  getR2CustomDomainUrls,
  getServiceFallback,
  R2_BUCKET_CUSTOM_DOMAINS,
} from '../src/types';

/** Inherited members and the text a plain read turned each into. */
const INHERITED: ReadonlyArray<readonly [string, string]> = [
  ['constructor', String(Object)],
  ['__proto__', String(Object.prototype)],
  ['toString', String(Object.prototype.toString)],
  ['hasOwnProperty', String(Object.prototype.hasOwnProperty)],
  ['valueOf', String(Object.prototype.valueOf)],
];

const fetcher = { fetch: async () => new Response('site') } as unknown as Fetcher;

describe('getServiceFallback', () => {
  it('finds the binding configured for a hostname', () => {
    const env = { EXAMPLE_SITE: fetcher } as unknown as Bindings;
    expect(getServiceFallback(env, 'example.com')).toBe(fetcher);
    expect(getServiceFallback(env, 'links.example.com')).toBeUndefined();
  });

  // The environment holds a binding under the member's text, which a plain
  // read of the table would have handed back for a request on that host.
  it.each(INHERITED)('a hostname %s is no configured domain', (name, text) => {
    const env = { EXAMPLE_SITE: fetcher, [text]: fetcher } as unknown as Bindings;
    expect(getServiceFallback(env, name)).toBeUndefined();
  });
});

describe('getR2CustomDomainUrls', () => {
  afterEach(() => {
    for (const table of [R2_BUCKET_CUSTOM_DOMAINS, CLOUDFLARE_ZONE_IDS]) {
      for (const key of Object.keys(table)) Reflect.deleteProperty(table, key);
    }
  });

  it('lists the URL of a configured bucket', () => {
    R2_BUCKET_CUSTOM_DOMAINS['files'] = ['files.example.com'];
    CLOUDFLARE_ZONE_IDS['example.com'] = 'zone-one';
    expect(getR2CustomDomainUrls('files', 'a.png')).toEqual([
      { url: 'https://files.example.com/a.png', zoneId: 'zone-one' },
    ]);
  });

  // A plain read gave back the inherited member, which was then walked as the
  // bucket's list of domains (the `Object` function is not iterable: a throw)
  it.each(INHERITED)('a bucket named %s has no custom domain URLs', name => {
    R2_BUCKET_CUSTOM_DOMAINS['files'] = ['files.example.com'];
    CLOUDFLARE_ZONE_IDS['example.com'] = 'zone-one';
    expect(getR2CustomDomainUrls(name, 'a.png')).toEqual([]);
  });
});
