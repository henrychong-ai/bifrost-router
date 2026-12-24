/**
 * The dashboard's own API requests (v1.39.0): the cross-site refusal the dev
 * server applies before its key-adding proxy (admin/dev-api-proxy.ts). nginx
 * applies the same three checks in the containers
 * (scripts/check-dashboard-security.test.mjs, and the container check).
 */
import { describe, expect, it } from 'vitest';
import nginxTemplate from '../../nginx.conf.template?raw';
import {
  API_PATH_ALLOWED_TARGET,
  API_PATH_REFUSED_TARGET,
  apiPathRefused,
  apiRequestRefusal,
  BAD_API_PATH_BODY,
  crossSiteRefusal,
  DASHBOARD_REQUEST_HEADER,
  DASHBOARD_REQUEST_VALUE,
  isMediaAddressLoad,
  MEDIA_ADDRESS_TARGET,
  MEDIA_REQUEST_TARGET,
} from './dashboard-request';

const HOST = 'localhost:3001';
const OWN = { 'x-bifrost-dashboard': '1', host: HOST };

describe('crossSiteRefusal', () => {
  it('passes the dashboard’s own requests', () => {
    expect(DASHBOARD_REQUEST_HEADER).toBe('X-Bifrost-Dashboard');
    expect(DASHBOARD_REQUEST_VALUE).toBe('1');
    // A GET: same-origin fetch metadata, no Origin
    expect(crossSiteRefusal({ ...OWN, 'sec-fetch-site': 'same-origin' })).toBeNull();
    // A POST: the browser adds its own Origin
    expect(
      crossSiteRefusal({ ...OWN, 'sec-fetch-site': 'same-origin', origin: `http://${HOST}` }),
    ).toBeNull();
    // Behind a TLS front door on the default port, any case
    expect(
      crossSiteRefusal({
        'x-bifrost-dashboard': '1',
        host: 'Dashboard.Example.com',
        origin: 'https://dashboard.example.com',
      }),
    ).toBeNull();
    // A browser without fetch metadata, and a non-browser client
    expect(crossSiteRefusal({ ...OWN, origin: `http://${HOST}` })).toBeNull();
    expect(crossSiteRefusal(OWN)).toBeNull();
  });

  it('refuses a request without the dashboard header, whatever else it carries', () => {
    for (const value of [undefined, '', '0', 'true', '1 ', ['1', '1']]) {
      const headers = { host: HOST, 'sec-fetch-site': 'same-origin', 'x-bifrost-dashboard': value };
      expect({ value, refusal: crossSiteRefusal(headers) }).toEqual({ value, refusal: 'header' });
    }
  });

  it('refuses a cross-site or cross-origin fetch, and a navigation', () => {
    for (const site of ['cross-site', 'same-site', 'none']) {
      expect({ site, refusal: crossSiteRefusal({ ...OWN, 'sec-fetch-site': site }) }).toEqual({
        site,
        refusal: 'site',
      });
    }
  });

  it('refuses an Origin that is not this host', () => {
    for (const origin of [
      'https://evil.example',
      `https://${HOST}.evil.example`,
      `https://evil.example/${HOST}`,
      'null',
      `http://${HOST}/`,
      `ftp://${HOST}`,
      `http://user@${HOST}`,
    ]) {
      expect({ origin, refusal: crossSiteRefusal({ ...OWN, origin }) }).toEqual({
        origin,
        refusal: 'origin',
      });
    }
    // No Host to compare with
    expect(crossSiteRefusal({ 'x-bifrost-dashboard': '1', origin: `http://${HOST}` })).toBe(
      'origin',
    );
  });
});

/** A map's one regex key from the nginx template, as nginx compiles it. */
function nginxMapRegex(variable: string): { source: string; insensitive: boolean } {
  const start = nginxTemplate.indexOf(`$${variable} {\n`);
  expect(start).toBeGreaterThan(0);
  const block = nginxTemplate.slice(start, nginxTemplate.indexOf('\n}', start));
  const keys = block
    .split('\n')
    .map(line => /^\s*"(~\*?)(.*)"\s+1;$/.exec(line))
    .filter(match => match !== null);
  expect(keys).toHaveLength(1);
  const [, flag = '', source = ''] = keys[0] ?? [];
  // Compiled, so its `source` is spelled as JavaScript spells it (`/` as `\/`)
  return { source: new RegExp(source).source, insensitive: flag === '~*' };
}

describe('the media rule (v1.49.0): never wider than the nginx rule', () => {
  const TOKEN = `m1.1764316800.${'Ab0-_'.repeat(4)}.${'A'.repeat(43)}`;
  const FILM = `/api/storage/files/objects/films/a%20b.mp4?media=${TOKEN}`;
  const VIDEO = { host: HOST, 'sec-fetch-dest': 'video', 'sec-fetch-site': 'same-origin' };

  it('uses the very expressions of the nginx maps', () => {
    expect(nginxMapRegex('bifrost_media_request')).toEqual({
      source: MEDIA_REQUEST_TARGET.source,
      insensitive: true,
    });
    expect(MEDIA_REQUEST_TARGET.flags).toBe('i');
    expect(nginxMapRegex('bifrost_media_uri_ok')).toEqual({
      source: MEDIA_ADDRESS_TARGET.source,
      insensitive: false,
    });
    expect(MEDIA_ADDRESS_TARGET.flags).toBe('');
  });

  it('admits the dashboard film load, GET and HEAD, without the dashboard header', () => {
    for (const method of ['GET', 'HEAD']) {
      expect(apiRequestRefusal(method, FILM, VIDEO)).toBeNull();
      expect(isMediaAddressLoad(method, FILM, VIDEO)).toBe(true);
    }
    expect(apiRequestRefusal('GET', FILM, { ...VIDEO, origin: `http://${HOST}` })).toBeNull();
  });

  it('refuses every widening: method, path, query, fetch metadata, Origin', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'get']) {
      expect(apiRequestRefusal(method, FILM, VIDEO)).toBe('media');
    }
    for (const target of [
      `/api/storage/files/meta/films/a.mp4?media=${TOKEN}`,
      `/api/storage/files/objects?media=${TOKEN}`,
      `/api/storage/Files/objects/a.mp4?media=${TOKEN}`,
      `/api/routes?media=${TOKEN}`,
      `/api/storage/files/objects/a.mp4?media=${TOKEN}&x=1`,
      `/api/storage/files/objects/a.mp4?x=1&media=${TOKEN}`,
      `/api/storage/files/objects/a.mp4?media=${TOKEN}&media=${TOKEN}`,
      '/api/storage/files/objects/a.mp4?media=',
      `/api/storage/files/objects/a.mp4?MEDIA=${TOKEN}`,
      `/api/storage/files/objects/a.mp4?media=${'A'.repeat(513)}`,
    ]) {
      expect(apiRequestRefusal('GET', target, VIDEO)).toBe('media');
      // The dashboard header does not admit a request with `media` either
      expect(apiRequestRefusal('GET', target, { ...OWN, 'sec-fetch-site': 'same-origin' })).toBe(
        'media',
      );
    }
    const refusedHeaders: Array<Record<string, string>> = [
      { host: HOST },
      { host: HOST, 'sec-fetch-dest': 'video' },
      { host: HOST, 'sec-fetch-site': 'same-origin' },
      { host: HOST, 'sec-fetch-dest': 'empty', 'sec-fetch-site': 'same-origin' },
      { host: HOST, 'sec-fetch-dest': 'audio', 'sec-fetch-site': 'same-origin' },
      { host: HOST, 'sec-fetch-dest': 'VIDEO', 'sec-fetch-site': 'same-origin' },
      { host: HOST, 'sec-fetch-dest': 'video', 'sec-fetch-site': 'same-site' },
      { host: HOST, 'sec-fetch-dest': 'video', 'sec-fetch-site': 'cross-site' },
      { host: HOST, 'sec-fetch-dest': 'video', 'sec-fetch-site': 'none' },
      { ...VIDEO, origin: 'https://evil.example' },
    ];
    for (const headers of refusedHeaders) {
      expect(apiRequestRefusal('GET', FILM, headers)).toBe('media');
      expect(isMediaAddressLoad('GET', FILM, headers)).toBe(false);
    }
  });

  it('keeps the dashboard-header gate for every request without media', () => {
    for (const target of [
      '/api/routes?domain=example.com',
      '/api/storage/files/objects/films/a.mp4',
      '/api/storage/files/objects/films/a.mp4?mediax=1',
      '/api/storage/files/objects/films/a.mp4?x=media',
    ]) {
      expect(apiRequestRefusal('GET', target, VIDEO)).toBe('header');
      expect(
        apiRequestRefusal('GET', target, { ...OWN, 'sec-fetch-site': 'same-origin' }),
      ).toBeNull();
    }
  });
});

describe('the path hygiene (v1.49.0): nginx order, before any exception', () => {
  const TOKEN = `m1.1764316800.${'Ab0-_'.repeat(4)}.${'A'.repeat(43)}`;
  const VIDEO = { host: HOST, 'sec-fetch-dest': 'video', 'sec-fetch-site': 'same-origin' };

  it("uses the very expressions of nginx's path map, and its refusal body", () => {
    const start = nginxTemplate.indexOf('$bifrost_api_path_refused {\n');
    expect(start).toBeGreaterThan(0);
    const block = nginxTemplate.slice(start, nginxTemplate.indexOf('\n}', start));
    const keys = block
      .split('\n')
      .map(line => /^\s*"(~\*?)(.*)"\s+([01]);$/.exec(line))
      .filter(match => match !== null)
      .map(([, flag = '', source = '', value = '']) => ({
        source: new RegExp(source).source,
        insensitive: flag === '~*',
        value,
      }));
    expect(keys).toEqual([
      { source: API_PATH_REFUSED_TARGET.source, insensitive: true, value: '1' },
      { source: API_PATH_ALLOWED_TARGET.source, insensitive: false, value: '0' },
    ]);
    expect(API_PATH_REFUSED_TARGET.flags).toBe('i');
    expect(API_PATH_ALLOWED_TARGET.flags).toBe('');
    expect(nginxTemplate).toContain(`return 400 '${BAD_API_PATH_BODY}';`);
  });

  it('refuses a dot segment, plain or encoded, and no other dot', () => {
    for (const target of [
      '/api/../x',
      '/api/..',
      '/api/.',
      '/api/./routes',
      '/api/a/../../x',
      '/api/a/..?x=1',
      '/api/%2e%2e/x',
      '/api/.%2E/x',
      `/api/storage/files/objects/../../../x?media=${TOKEN}`,
    ]) {
      expect(apiPathRefused(target)).toBe(true);
      expect(apiRequestRefusal('GET', target, VIDEO)).toBe('path');
      expect(apiRequestRefusal('GET', target, OWN)).toBe('path');
    }
    for (const target of [
      '/api/storage/files/objects/a..b.txt',
      '/api/storage/files/objects/.hidden/x.',
      '/api/storage/files/objects/...',
      '/api/routes?path=/a/../b',
    ]) {
      expect(apiPathRefused(target)).toBe(false);
    }
  });

  it('refuses a raw fragment, backslash, //, an encoded slash, dot or backslash', () => {
    for (const target of [
      `/api/storage/files/objects/x#?media=${TOKEN}`,
      '/api/routes#x',
      '/api/storage/files/objects/a\\b.mp4',
      '/api/storage/files/objects//a.mp4',
      '/api/storage/files/objects/a%2Fb.mp4',
      '/api/storage/files/objects/%2e%2e/b.mp4',
      '/api/storage/files/objects/a%5Cb.mp4',
      '/api/storage/files/objects/a b.mp4',
    ]) {
      expect(apiPathRefused(target)).toBe(true);
      // Before the media exception and the header gate alike
      expect(apiRequestRefusal('GET', target, VIDEO)).toBe('path');
      expect(apiRequestRefusal('GET', target, { ...OWN, 'sec-fetch-site': 'same-origin' })).toBe(
        'path',
      );
    }
    for (const target of [
      `/api/storage/files/objects/films/a%20b.mp4?media=${TOKEN}`,
      '/api/routes?domain=example.com',
      '/api/',
    ]) {
      expect(apiPathRefused(target)).toBe(false);
    }
  });
});
