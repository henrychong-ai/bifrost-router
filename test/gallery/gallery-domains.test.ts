/** Which domains can have a gallery here, and the migration file. */
import { env } from 'cloudflare:test';
import { GALLERY_SITES, gallerySite, gallerySiteProblem, isGalleryDomain } from '@bifrost/shared';
import { and, asc, desc, eq, getTableColumns } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDb, galleryLinks, gallerySettings } from '../../src/db';
import { servedDomains, servedSite } from '../../src/gallery/domains';
import { DOMAIN_SERVICE_FALLBACK } from '../../src/types';
import wranglerToml from '../../wrangler.toml?raw';
import { ADMIN_HOST, DOMAIN, freshGalleryTables, GALLERIES, migrationStatements } from './helpers';

/** The configuration as shipped, or as an operator changed it: read before the tests add theirs. */
const configured = Object.entries({ ...GALLERY_SITES });
const adminHosts = [...(wranglerToml as string).matchAll(/^ADMIN_API_DOMAIN = "([^"]+)"/gm)].map(
  match => match[1],
);

describe('the configured gallery domains', () => {
  it('have no website behind them, and are not the host of the Admin API', () => {
    expect(adminHosts.length).toBeGreaterThan(0);
    for (const [domain, site] of configured) {
      expect({ domain, problem: gallerySiteProblem(domain, site) }).toEqual({
        domain,
        problem: null,
      });
      expect(Object.keys(DOMAIN_SERVICE_FALLBACK)).not.toContain(domain);
      expect(adminHosts).not.toContain(domain);
    }
  });
});

describe('a domain that something else answers', () => {
  const sites = GALLERY_SITES as Record<string, unknown>;
  const website = Object.keys(DOMAIN_SERVICE_FALLBACK)[0] ?? '';

  it('has no gallery, even when somebody names it', () => {
    sites[website] = sites[DOMAIN];
    sites[ADMIN_HOST] = sites[DOMAIN];
    try {
      const here = { ADMIN_API_DOMAIN: ADMIN_HOST };
      expect(servedSite(here, website)).toBeNull();
      expect(servedSite(here, ADMIN_HOST)).toBeNull();
      expect(servedDomains(here)).toEqual(GALLERIES);
      // Without the Worker's own knowledge the admin host looks like any other
      expect(isGalleryDomain(ADMIN_HOST)).toBe(true);
    } finally {
      delete sites[website];
      delete sites[ADMIN_HOST];
    }
  });

  it('a name from the object prototype is no domain', () => {
    for (const name of ['constructor', '__proto__', 'toString']) {
      expect(gallerySite(name)).toBeNull();
    }
  });
});

describe('migration 0014', () => {
  it('only creates its two tables and one index', () => {
    expect(migrationStatements).toHaveLength(3);
    for (const statement of migrationStatements) {
      expect(statement).toMatch(
        /^CREATE (TABLE IF NOT EXISTS gallery_(links|settings) \(|INDEX IF NOT EXISTS idx_gallery_links_listed ON gallery_links\()/,
      );
    }
  });

  it('creates the columns the Worker declares, and a second run changes nothing', async () => {
    await freshGalleryTables();
    await env.DB.prepare(
      "INSERT INTO gallery_links (domain, path, version) VALUES ('x', '/a', 1)",
    ).run();
    for (const statement of migrationStatements) await env.DB.prepare(statement).run();
    const kept = await env.DB.prepare('SELECT count(*) AS n FROM gallery_links').first('n');
    expect(kept).toBe(1);
    for (const [name, table] of [
      ['gallery_links', galleryLinks],
      ['gallery_settings', gallerySettings],
    ] as const) {
      const { results } = await env.DB.prepare(`PRAGMA table_info(${name})`).all<{
        name: string;
      }>();
      expect(results.map(column => column.name).toSorted()).toEqual(
        Object.values(getTableColumns(table))
          .map(column => column.name)
          .toSorted(),
      );
    }
  });

  it('a new row is not listed, a new switch is off, and neither is anything but 0 or 1', async () => {
    await freshGalleryTables();
    await env.DB.prepare(
      "INSERT INTO gallery_links (domain, path, version) VALUES ('x', '/a', 1)",
    ).run();
    await env.DB.prepare("INSERT INTO gallery_settings (domain, updated_at) VALUES ('x', 1)").run();
    expect(await env.DB.prepare('SELECT listed, waiting FROM gallery_links').first()).toEqual({
      listed: 0,
      waiting: 0,
    });
    expect(await env.DB.prepare('SELECT enabled, indexable FROM gallery_settings').first()).toEqual(
      { enabled: 0, indexable: 0 },
    );
    await expect(env.DB.prepare('UPDATE gallery_settings SET enabled = 2').run()).rejects.toThrow(
      /CHECK/,
    );
  });

  it('gives a page its listed rows from the index, in order, without the rest', async () => {
    await freshGalleryTables();
    const { sql } = createDb(env.DB)
      .select()
      .from(galleryLinks)
      .where(and(eq(galleryLinks.domain, 'x'), eq(galleryLinks.listed, true)))
      .orderBy(desc(galleryLinks.featured), asc(galleryLinks.path))
      .limit(500)
      .toSQL();
    const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind('x', 1, 500)
      .all<{ detail: string }>();
    expect(plan.results.map(({ detail }) => detail)).toEqual([
      'SEARCH gallery_links USING INDEX idx_gallery_links_listed (domain=? AND listed=?)',
    ]);
  });
});
