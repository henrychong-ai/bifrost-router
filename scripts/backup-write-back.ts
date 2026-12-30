/**
 * Adds links and QR codes of a backup that are missing in the link store. Each step for
 * somebody who never did it: docs/backup-restore.md.
 *
 *   pnpm run backup:restore plan <folder> <development|production> --store <title> --made-by <the same>
 *   pnpm run backup:restore write <plan folder> <development|production> --yes
 *
 * ONE RULE: it only adds what is missing. It never deletes, and it writes nothing where it
 * sees that something is. No option changes that. But who edits meanwhile can lose a record,
 * because KV has no safe write (below). There is no undo: a link that should not have come
 * back is deleted on the dashboard. Nothing but links and QR codes is written.
 *
 * `plan` changes nothing. It checks the backup whole, as the drill does, compares it with
 * the store, and writes `review.txt` for a person to read. `write` adds what the plan holds,
 * once. After a run that broke off, a new plan holds what is still missing.
 *
 * WHAT IS LEFT OF THE RISK: KV cannot write "only if nothing is there". Each address is read
 * directly before its write, but Cloudflare can take 60 seconds or more to show a change,
 * also that something is there now. And a write without an answer can still arrive later. So
 * nobody may make links or QR codes before, during, and for ten minutes after a run.
 *
 * WHICH STORE: its ID comes from wrangler.toml, and a wrong one there would be another store.
 * Everybody names the stores as they like, so no title can be built in: a person says it with
 * `--store`, and Cloudflare has to call the store with that ID by that title.
 *
 * WHOSE BACKUP: its files do not say which environment made them, and development can make
 * one that looks like production's. So a person has to say it, by the bucket it is from.
 *
 * It talks to Cloudflare's KV API itself, because Wrangler would keep every value in its log
 * files. The folder of a plan is PLAINTEXT, Wi-Fi passwords included. The terminal shows
 * counts and the numbers of records in `review.txt`, never a key or a value.
 *
 * Exit codes: 0 all of it is there, 1 a part is not, 2 stopped.
 */
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import {
  galleryRuleError,
  MAX_ROUTE_KEY_BYTES,
  MAX_ROUTE_TARGET_LENGTH,
  NewRoutePathSchema,
  normalizeRoutePath,
  parseStoredQR,
  previewRuleError,
  QR_ID_REGEX,
  type QRVcardPayload,
  sanitizeR2Key,
  serializePayload,
} from '@bifrost/shared';
import { unstable_readConfig as readConfig } from 'wrangler';
import { BackupIntegrityError } from '../src/backup/integrity';
import { KV_BULK_GET_MAX_KEYS } from '../src/backup/kv';
import type { BackupManifest } from '../src/backup/types';
import { redirectTargetError } from '../src/handlers/redirect';
import { isRouteKey, parseRouteKey } from '../src/kv/schema';
import { isStoredRoute } from '../src/kv/stored-route';
import { RESERVED_QR_IDS } from '../src/routes/qr';
import { isValidDomain, isValidR2Bucket } from '../src/types';
import { isRecord } from '../src/utils/boundary';
import { isWorkerAnsweredPath } from '../src/utils/og-own-host';
import { validateProxyTarget } from '../src/utils/url-validation';
import { parseRecords } from './backup-local-restore-check';
import { DRILL_ERRORS, DrillError, readVerifiedBackup } from './backup-restore-drill';
import { startedDirectly } from './started-directly.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url).href);
const API_BASE = 'https://api.cloudflare.com/client/v4';
const SECOND = 1000;
/** The second listing comes at least this long after the first. */
export const LISTING_GAP_MS = 60 * SECOND;
/** Before the records are read back: KV keeps an answer for a minute, also "not there". */
export const SETTLE_MS = 65 * SECOND;
const PASSES = 4;
/** How old the look at an address may be when its write goes out. */
export const LOOK_MAX_AGE_MS = 10 * SECOND;
/** How old a plan may be. After a total loss some hundred records have to be read first. */
export const PLAN_MAX_AGE_MS = 2 * 60 * 60 * SECOND;
const REQUEST_LIMIT_MS = 30 * SECOND;
const TRIES = 4;
/** Cloudflare allows 1,200 requests in 5 minutes, and blocks for 5 minutes after that. */
const REQUEST_GAP_MS = 300;
const RATE_LIMIT_PAUSE_MS = 5 * 60 * SECOND;

/** This tool's own failures: fixed texts, safe to print. */
export class RestoreError extends Error {}
/** Cloudflare refused a request (4xx): asking again would not help. */
class RefusedError extends RestoreError {}
/** Nobody knows whether a request took effect, unless it has a pause (429): then it did not. */
class UnclearError extends Error {
  constructor(readonly pauseMs?: number) {
    super('unclear');
  }
}

/** What the tool needs from outside; the tests give their own. */
export interface Tools {
  request: (url: string, init: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** A clock that nobody sets, in milliseconds; it can stand still while the computer sleeps. */
  elapsed: () => number;
  /** Where the folders of the plans are. */
  home: string;
  print: (line: string) => void;
}
type Environment = 'development' | 'production';
export interface Target {
  name: Environment;
  account: string;
  namespace: string;
}

/** An account, or a KV store: an ID of the template, such as `your-kv-namespace-id`, is none. */
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);

/** The settings of one environment, as Wrangler reads them; '' for the top level. */
function settingsOf(config: string, env: string) {
  try {
    return readConfig({ config, env }, { hideWarnings: true });
  } catch {
    // Its text quotes the file
    throw new RestoreError(
      'Wrangler cannot read wrangler.toml of this checkout: `pnpm exec wrangler deploy --dry-run` says why',
    );
  }
}

/**
 * The link store of an environment in wrangler.toml, in `account`. Production is the top
 * level of the file and development is `[env.dev]`, as in this template, and the settings of
 * each have to say its name. A file that is not filled in is refused with what is missing. It
 * need not name an account; one that it names has to be this. An environment that a copy calls
 * something else is not noticed: the title of the store has to tell it (`prove`).
 */
export function targetOf(config: string, name: Environment, account: string): Target {
  if (!isId(account)) throw new RestoreError('CLOUDFLARE_ACCOUNT_ID is not the ID of an account');
  const top = settingsOf(config, '');
  if (name === 'production' && top.definedEnvironments?.includes('production'))
    throw new RestoreError(
      'wrangler.toml has an [env.production]: this tool takes the top level for production, and cannot tell which of the two is yours',
    );
  const dev = top.definedEnvironments?.includes('dev') ? settingsOf(config, 'dev') : null;
  const settings = name === 'production' ? top : dev;
  if (!settings)
    throw new RestoreError('wrangler.toml has no [env.dev], which development would be');
  if (settings.vars['ENVIRONMENT'] !== name)
    throw new RestoreError(
      `wrangler.toml does not say ENVIRONMENT = "${name}" ${name === 'production' ? 'in [vars]' : 'in [env.dev.vars]'}`,
    );
  const storesOf = ({ kv_namespaces: stores }: typeof top) =>
    stores.filter(({ binding }) => binding === 'ROUTES').map(({ id }) => id);
  const [namespace, ...more] = storesOf(settings);
  if (more.length > 0 || !isId(namespace))
    throw new RestoreError(
      `wrangler.toml has no ID of a KV store for the binding ROUTES of ${name}: it is missing, or still the text of the template`,
    );
  // For development, every other environment too: whatever a copy calls it, it can be the
  // production of somebody. What only those share must not stop a restore of production
  const others =
    name === 'production' ? [] : (top.definedEnvironments ?? []).filter(env => env !== 'dev');
  const elsewhere = [top, ...others.map(env => settingsOf(config, env))].flatMap(storesOf);
  if (dev && storesOf(dev).some(id => isId(id) && elsewhere.includes(id)))
    throw new RestoreError(
      'wrangler.toml gives development the link store of another environment too',
    );
  const named = [settings.account_id, settings.vars['CF_ACCOUNT_ID']].filter(isId);
  if (named.some(id => id !== account))
    throw new RestoreError('CLOUDFLARE_ACCOUNT_ID is not the account that wrangler.toml names');
  return { name, account, namespace };
}

const INCOMPLETE = 'The list of the store does not prove to be complete';

const isKeyOfList = (one: unknown) => isRecord(one) && typeof one['name'] === 'string';

/** Counters that live for a minute and hold visitors' addresses. */
const isCounter = (key: string) => key.startsWith('ratelimit:');

const notYet = () => Infinity;

/**
 * Tells how long ago something was that happens now, or did `since` ago: the longer time of
 * two clocks, since one can be set back and the other can stand still. Infinity when it would
 * lie ahead.
 */
function startClock({ now, elapsed }: Tools, since = 0): () => number {
  const [at, atElapsed] = [now() - since, elapsed() - since];
  return () => (now() < at ? Infinity : Math.max(now() - at, elapsed() - atElapsed));
}

/** The link store of `target`, through Cloudflare's KV API. It has no way to delete. */
function openStore(
  { account, namespace }: Target,
  /** What Cloudflare has to call it, as a person said. */
  title: string,
  token: string,
  tools: Tools,
  /** How old the plan is: no pause goes beyond its end. */
  ageOfPlan: () => number,
) {
  const base = `${API_BASE}/accounts/${account}/storage/kv/namespaces/${namespace}`;
  let last = -Infinity;
  let ageOfLast = notYet;

  /**
   * One request: its answer, an {@link UnclearError}, or a {@link RefusedError}. `mayGo` is
   * asked after the pause, as the last thing before it goes out: without a yes nothing is
   * sent, and the answer is null.
   */
  const once = async (
    method: string,
    path: string,
    body?: BodyInit,
    type?: string,
    mayGo: () => boolean = () => true,
  ) => {
    // Never longer, also when the clock was set back
    const wait = Math.min(last + REQUEST_GAP_MS - tools.now(), REQUEST_GAP_MS);
    if (wait > 0) await tools.sleep(wait);
    if (!mayGo()) return null;
    last = tools.now();
    ageOfLast = startClock(tools);
    let response: Response;
    try {
      response = await tools.request(`${base}${path}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
        headers: { Authorization: `Bearer ${token}`, ...(type && { 'Content-Type': type }) },
        ...(body !== undefined && { body }),
      });
    } catch {
      // The error can quote the request, token and key included
      throw new UnclearError();
    }
    // Before the body, which need not be JSON when something is wrong
    const { status, headers } = response;
    const after = headers.get('retry-after') ?? '';
    if (status === 429)
      throw new UnclearError(
        /^\d+$/.test(after) ? (Number(after) + 1) * SECOND : RATE_LIMIT_PAUSE_MS,
      );
    if (status >= 400 && status < 500)
      throw new RefusedError(`Cloudflare refused a request (HTTP ${status})`);
    const answer: unknown = await response.json().catch(() => undefined);
    if (status !== 200 || !isRecord(answer) || answer['success'] !== true) throw new UnclearError();
    return answer;
  };

  /** `act` until it has an answer, a few times. */
  const repeat = async <T>(act: () => Promise<T>): Promise<T> => {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await act();
      } catch (error) {
        if (!(error instanceof UnclearError)) throw error;
        if (attempt === TRIES)
          throw new RestoreError(`Cloudflare gave no usable answer ${TRIES} times`);
        if (error.pauseMs && ageOfPlan() + error.pauseMs > PLAN_MAX_AGE_MS)
          throw new RestoreError(
            `Cloudflare takes no request for ${Math.ceil(error.pauseMs / (60 * SECOND))} minutes, and the plan ends before that: wait, then make a new one`,
          );
        await tools.sleep(error.pauseMs ?? 2 ** attempt * SECOND);
      }
    }
  };

  const ask = async (...request: Parameters<typeof once>) =>
    (await repeat(() => once(...request))) ?? {};

  return {
    repeat,
    /** Tells how long ago the request went out that is the last one now. */
    clockOfLast: () => ageOfLast,

    /**
     * That the answer is about this store, that Cloudflare calls it by the title that a
     * person gave, and that it takes a key in the form that `put` sends. Otherwise a write would go
     * to another key than the one looked at.
     */
    async prove(): Promise<void> {
      const { result } = await ask('GET', '');
      if (!isRecord(result) || !title || result['title'] !== title)
        throw new RestoreError(
          'The store with the ID in wrangler.toml has another title at Cloudflare than the one given with --store',
        );
      if (result['id'] !== namespace)
        throw new RestoreError('Cloudflare answered about another store than the one asked for');
      if (result['supports_url_encoding'] !== true)
        throw new RestoreError('Cloudflare does not say that this store takes encoded keys');
    },

    /**
     * Every key with its end, but for the counters. Only a list whose last page says that it
     * is the last counts: an empty `cursor`. A page without that field says nothing.
     */
    async list(): Promise<Map<string, unknown>> {
      const keys = new Map<string, unknown>();
      const cursors = new Set<unknown>();
      let cursor = '';
      let total = 0;
      do {
        const query = new URLSearchParams({ limit: '1000', ...(cursor && { cursor }) });
        const { result, result_info: info } = await ask('GET', `/keys?${query}`);
        const names: unknown[] = Array.isArray(result) ? result : [undefined];
        if (!names.every(isKeyOfList)) throw new RestoreError(INCOMPLETE);
        for (const one of names.filter(isRecord))
          keys.set(String(one['name']), one['expiration'] ?? null);
        cursors.add(cursor);
        total += names.length;
        if (
          !isRecord(info) ||
          info['count'] !== names.length ||
          typeof info['cursor'] !== 'string' ||
          // A name twice, or a page twice
          keys.size !== total ||
          (info['cursor'] !== '' && cursors.has(info['cursor']))
        )
          throw new RestoreError(INCOMPLETE);
        cursor = info['cursor'];
      } while (cursor);
      for (const key of keys.keys()) if (isCounter(key)) keys.delete(key);
      return keys;
    },

    /** The texts under `keys`; null where nothing is. */
    async read(keys: readonly string[]): Promise<Map<string, string | null>> {
      const found = new Map<string, string | null>();
      for (let start = 0; start < keys.length; start += KV_BULK_GET_MAX_KEYS) {
        const chunk = keys.slice(start, start + KV_BULK_GET_MAX_KEYS);
        const body = JSON.stringify({ keys: chunk, type: 'text' });
        const { result } = await ask('POST', '/bulk/get', body, 'application/json');
        const values = new Map(Object.entries((isRecord(result) && result['values']) || {}));
        for (const key of chunk) {
          const text: unknown = values.get(key);
          if (typeof text !== 'string' && text !== null)
            throw new RestoreError('Cloudflare did not say what is under each key');
          found.set(key, text);
        }
      }
      return found;
    },

    /** One write, tried once. False when `mayGo` said no, so that nothing was sent. */
    async put(key: string, text: string, mayGo: () => boolean): Promise<boolean> {
      const path = `/values/${encodeURIComponent(key)}`;
      const type = 'application/octet-stream';
      return (await once('PUT', path, new Blob([text]), type, mayGo)) !== null;
    },
  };
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
/** Whether two texts are the same record to the Worker, which parses them. One is always JSON. */
const isSameRecord = (a: string, b: string): boolean =>
  a === b || isDeepStrictEqual(parsed(a), parsed(b));

/**
 * Text from a record on one line of `review.txt`, between quotation marks. A character that
 * would not be seen, would sit on another one, or would move or turn what is beside it, is
 * written out as `\\u{...}`, and so is each of several spaces. Everything from a backup or the
 * store goes through here.
 */
export const shown = (text: unknown): string =>
  `"${String(text).replace(
    /[\p{C}\p{DI}\p{M}\p{Zl}\p{Zp}\u2800\\"]|(?! )\p{Zs}|(?<= ) | (?= )/gu,
    character => `\\u{${character.codePointAt(0)?.toString(16)}}`,
  )}"`;

/** Deeper than any record of Bifrost, and far from where the functions below run out of stack. */
const MAX_DEPTH = 100;
const TOO_DEEP = `it is nested more than ${MAX_DEPTH} levels deep, which no link and no QR code of Bifrost is: not compared, and not written`;
/** It goes level by level and does not call itself, which would run out of stack. */
function isTooDeep(value: unknown): boolean {
  let level = [value];
  for (let depth = 0; depth <= MAX_DEPTH; depth += 1) {
    level = level.flatMap(one =>
      typeof one === 'object' && one !== null ? Object.values(one) : [],
    );
    if (level.length === 0) return false;
  }
  return true;
}

/** Stand for `[]` and `{}`, which have no value of their own. */
const [NO_ITEMS, NO_FIELDS] = [Symbol('an empty list'), Symbol('an empty object')];

/**
 * Every single value of a record with its name, such as `payload.ssid`. A dot that is part of
 * a field's own name has a backslash before it, so no two values have one name.
 */
const fieldsOf = (value: unknown, name?: string): [string, unknown][] => {
  if (typeof value !== 'object' || value === null) return [[name ?? '', value]];
  const fields = Object.entries(value);
  if (fields.length === 0) return [[name ?? '', Array.isArray(value) ? NO_ITEMS : NO_FIELDS]];
  return fields.flatMap(([field, one]) => {
    const own = field.replace(/[\\.]/g, '\\$&');
    return fieldsOf(one, name === undefined ? own : `${name}.${own}`);
  });
};

/** A name as it is shown: in quotation marks when it could look like something else. */
const nameOf = (name: string): string =>
  /^[\w.\\]+$/.test(name) ? shown(name).slice(1, -1) : shown(name);

/** Wi-Fi settings hold the password. A web address with `wifi:` in it is none. */
const isWifi = (text: string): boolean => /^\s*wifi:/i.test(text);
/** As long as the longest target, so that no field that decides something is cut. */
const SHOWN_LENGTH = MAX_ROUTE_TARGET_LENGTH;
const SECRET_FIELDS = /(^|\.)(password|identity|anonymousIdentity)$/i;
const ADDRESS_FIELDS = /^linkedRoute\./;
/** A value as a person may see it: never a Wi-Fi password, which only a QR code can have. */
function valueOf(name: string, value: unknown, isLink: boolean): string {
  if (typeof value === 'symbol') return String(value.description);
  const text = String(value);
  if (SECRET_FIELDS.test(name) || (!isLink && isWifi(text) && !ADDRESS_FIELDS.test(name)))
    return 'not shown, a Wi-Fi secret';
  if (typeof value !== 'string') return text;
  if (text.length <= SHOWN_LENGTH) return shown(text);
  return `${shown(text.slice(0, SHOWN_LENGTH))} and ${text.length - SHOWN_LENGTH} more characters`;
}

/** The website in a vCard, as the picture of the code has it. Only CRLF ends a line there. */
const websiteOf = (card: string): string | undefined =>
  card
    .split('\r\n')
    .find(line => line.startsWith('URL:'))
    ?.slice('URL:'.length);

/** Where an address leads, its real host first. `opened` is what a phone gets of it. */
function leadsTo(target: unknown, opened = target): string {
  const [text, address] = [String(target), String(opened)];
  const host = URL.canParse(address) && new URL(address).hostname;
  return `${host ? `host ${shown(host)}, ` : ''}in full: ${shown(text)}`;
}

/** Every field that is set and not `told`, so that nothing that decides something is left unsaid. */
function also(value: unknown, told: readonly string[], isLink: boolean): string {
  const rest = fieldsOf(value).filter(([name, one]) => one !== null && !told.includes(name));
  return `also: ${rest.map(([name, one]) => `${nameOf(name)} ${valueOf(name, one, isLink)}`).join('; ')}`;
}

/**
 * A link or a QR code as a person has to see it. Null for one that Bifrost cannot read, and
 * for a QR code whose record names another address than its key. A link like that works:
 * Bifrost goes by the key alone (`atKeyPath`, src/kv/lookup.ts).
 */
function describe(key: string, value: unknown): { domain: string; says: string[] } | null {
  if (isRouteKey(key) && isStoredRoute(value)) {
    const [domain, path] = parseRouteKey(key);
    const { type, target, enabled } = value;
    const inner: unknown = isRecord(value) ? value['domain'] : undefined;
    // Bifrost searches in it as a text
    if ((inner ?? '') !== '' && typeof inner !== 'string') return null;
    const isElsewhere = value.path !== path || (inner ?? domain) !== domain;
    // As the Worker does, also for a stored null
    const bucket = value.bucket ?? 'files';
    const says = [
      type === 'r2'
        ? `file ${shown(target)}, bucket ${shown(bucket)}`
        : `${type}, ${leadsTo(target)}`,
      ...(enabled === false ? ['SWITCHED OFF'] : []),
      ...(isElsewhere
        ? ['ATTENTION: its record names another address. Bifrost goes by the one above']
        : []),
      also(
        value,
        [
          'type',
          'target',
          ...(type === 'r2' ? ['bucket'] : []),
          ...(isElsewhere ? [] : ['path', 'domain']),
        ],
        true,
      ),
    ];
    return { domain, says };
  }
  const [, domain, id] = key.match(/^qr:([^:]+):(.+)$/s) ?? [];
  const code = id === undefined ? null : parseStoredQR(value);
  if (!code || code.domain !== domain || code.id !== id) return null;
  const { url, text, ssid }: Record<string, unknown> = { ...code.payload };
  // The website of a contact card can be stored without `https://`
  const card =
    code.type === 'vcard' ? serializePayload(code.type, code.payload as QRVcardPayload) : '';
  const website = websiteOf(card);
  const [held, holds] = url === undefined ? ['text', text] : ['url', url];
  let content = code.type === 'wifi' ? `network ${shown(ssid)}` : 'a contact card';
  if (holds) content = leadsTo(holds, website ?? holds);
  if (holds && isWifi(String(holds))) content = 'Wi-Fi settings, not shown: they hold the password';
  const told = code.type === 'wifi' ? ['payload.ssid'] : holds ? [`payload.${held}`] : [];
  const { linkedRoute: link } = code;
  const says = [
    `QR code (${code.type}), ${content}`,
    // `resolveQrContent` in src/routes/qr.ts
    ...(link
      ? [
          `while its link is there, the picture leads to ${shown(`https://${link.domain}${normalizeRoutePath(link.path)}`)} instead`,
        ]
      : []),
    also(value, ['id', 'domain', 'type', ...told], false),
  ];
  return { domain, says };
}

const isLater = (one: unknown, other: unknown) =>
  typeof one === 'string' &&
  typeof other === 'string' &&
  one.slice(0, SHOWN_LENGTH) === other.slice(0, SHOWN_LENGTH);

/** What `review.txt` says of a record that is not the same in both: each field with both values. */
function difference(key: string, there: string, value: unknown): string[] {
  const stored = parsed(there);
  if (stored === undefined) return ['what is in the store is not JSON: Bifrost cannot read it'];
  if (isTooDeep(stored) || isTooDeep(value)) return [TOO_DEEP];
  const say = (from: Map<string, unknown>, name: string) =>
    from.has(name) ? valueOf(name, from.get(name), isRouteKey(key)) : 'nothing';
  const [a, b] = [new Map(fieldsOf(stored)), new Map(fieldsOf(value))];
  const names = [...new Set([...a.keys(), ...b.keys()])].filter(
    name => a.get(name) !== b.get(name),
  );
  if (names.length === 0) return ['only in the form of the record'];
  return names.map(
    name =>
      `${nameOf(name)}: in the store ${say(a, name)}, in the backup ${say(b, name)}${
        isLater(a.get(name), b.get(name)) ? ` (they differ after character ${SHOWN_LENGTH})` : ''
      }`,
  );
}

/** The counts of a manifest that say what its archive left out. */
type LeftOut = Pick<
  BackupManifest['kv'],
  'skippedNotJson' | 'skippedOverLineLimit' | 'skippedLargeNumber'
>;

/** What the archive left out that night, as its manifest says. Nothing when it was nothing. */
function leftOutOf(kv: LeftOut): string[] {
  const kinds = [
    [kv.skippedNotJson, 'not JSON'],
    [kv.skippedOverLineLimit, 'longer than 1 MiB'],
    [kv.skippedLargeNumber, 'with a number too large to keep'],
  ] as const;
  const some = kinds.flatMap(([count, what]) => (count ? [`${count} ${what}`] : []));
  const isStated = kinds.every(([count]) => count !== undefined);
  return [
    ...(some.length > 0
      ? [
          `Left out of the archive that night, and not brought back by this tool: ${some.join(', ')}`,
        ]
      : []),
    ...(isStated
      ? []
      : ['Left out of the archive that night: its manifest does not say whether there was any']),
  ];
}

/** Goes up with each change of what a plan holds, so that no version uses another one's. */
const FORMAT = 1;
interface Plan {
  format: number;
  createdAt: number;
  target: Target;
  /** What Cloudflare has to call the store. */
  title: string;
  night: string;
  reviewSha256: string;
  /** The counts that `leftOutOf` turns into words, for the end of `write`. */
  leftOut: LeftOut;
  entries: { key: string; text: string }[];
}
const [PLAN, HASH, REVIEW, USED] = ['plan.json', 'plan.sha256', 'review.txt', 'used'];
const NOTE = 'A character that cannot be seen, or could mislead, is written as \\u{...}.';
const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');
/** A new file. Fails when there is one. */
const writeNew = (folder: string, name: string, text: string): Promise<void> =>
  writeFile(join(folder, name), text, { flag: 'wx', mode: 0o600 });

/** Its own folder, that only the user can read, and never in the repository. */
async function newFolder({ home, now }: Tools, name: string): Promise<string> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  const parent = await realpath(home);
  const way = relative(await realpath(ROOT), parent);
  // A folder in it can have a name that begins with two dots
  if (way !== '..' && !way.startsWith(`..${sep}`))
    throw new RestoreError('The plan would be in the repository');
  const time = new Date(now()).toISOString().replace(/[-:]|\.\d+/g, '');
  return mkdtemp(join(parent, `${time}-${name}-`));
}

interface Stored {
  text: string;
  /** When Cloudflare removes it, in seconds; null for never. */
  end: unknown;
}

/**
 * What is in the store, from a list that proves to be complete. The second list shows a key
 * that came, went, or got another end meanwhile, but not a value that was changed.
 */
async function readStore(
  store: ReturnType<typeof openStore>,
  tools: Tools,
): Promise<Map<string, Stored>> {
  const changed = 'The store changed while it was read. Nobody may edit now: plan again';
  const keys = await store.list();
  // Not the time of day, which can be set
  const listedAt = tools.elapsed();
  const found = new Map<string, Stored>();
  for (const [key, text] of await store.read([...keys.keys()])) {
    if (text === null) throw new RestoreError(changed);
    found.set(key, { text, end: keys.get(key) });
  }
  tools.print(`Read ${found.size} records. The list is read again after a minute.`);
  await tools.sleep(Math.max(0, listedAt + LISTING_GAP_MS - tools.elapsed()));
  if (!isDeepStrictEqual(await store.list(), keys)) throw new RestoreError(changed);
  return found;
}

/** The run that the backup of the rehearsal names. One of Bifrost's own is a UUID. */
const REHEARSAL = 'rehearsal';

/** Stops unless a person says that the backup is the target's: its files cannot say it. */
function checkMaker(madeBy: string | undefined, name: Environment): void {
  if (madeBy === undefined)
    throw new RestoreError(
      'Whose backup is it? Its files do not say it. Add --made-by production when they are from the backup bucket of production, or --made-by development when they are from that of development',
    );
  if (madeBy !== name)
    throw new RestoreError(`The backup was made by ${madeBy}, as you say, and is not for ${name}`);
}

/**
 * Whether the address is one that Bifrost would store today. The dashboard brings every
 * address into that form first: it could not delete another one, and would delete its twin
 * instead.
 */
const isTodaysAddress = (key: string): boolean => {
  // All after the second colon: an id can have none itself
  if (!isRouteKey(key)) return QR_ID_REGEX.test(key.split(':').slice(2).join(':'));
  const [, path] = parseRouteKey(key);
  return normalizeRoutePath(path) === path && NewRoutePathSchema.safeParse(path).success;
};

/** What `review.txt` says of a link or a QR code that ends by itself: Bifrost makes none. */
function endOf(key: string, end: unknown): string[] {
  if ((end ?? null) === null || !(isRouteKey(key) || key.startsWith('qr:'))) return [];
  const at = new Date(Number(end) * SECOND);
  const when = Number.isNaN(at.getTime()) ? shown(end) : at.toISOString();
  return [`ENDS BY ITSELF at ${when}: Cloudflare then removes it. Bifrost gives nothing an end`];
}

/** The words of a rule, which can quote the record. */
const quote = (rule: string): string => shown(rule).slice(1, -1);

/**
 * What the rules say by which the API takes a new link or QR code today. `refusal`: the record
 * would open nothing, or Bifrost has never taken one like it. `doubts`: rules that came later
 * than some records which work all the same, so they must not keep one from coming back.
 */
function askRules(key: string, value: unknown, domain: string) {
  if (isRouteKey(key) && isStoredRoute(value)) {
    const [, path] = parseRouteKey(key);
    const proxied = value.type === 'proxy' ? validateProxyTarget(value.target) : { valid: true };
    const isServed = value.type !== 'r2' || isValidR2Bucket(value.bucket ?? 'files');
    // As `validateR2Key` does before a file is served
    const isNamed =
      value.type !== 'r2' ||
      (value.target.trim() !== '' && sanitizeR2Key(value.target) === value.target);
    return {
      refusal:
        redirectTargetError(value) ??
        (proxied.valid ? null : (proxied.error ?? 'The proxy target is not allowed.')) ??
        (isServed ? null : 'Bifrost serves no files from this bucket') ??
        (isNamed ? null : 'Bifrost serves no file with a name like this'),
      doubts: [previewRuleError({ ...value, path }), galleryRuleError(domain, path, value)],
    };
  }
  const { id = '', linkedRoute } = parseStoredQR(value) ?? {};
  return {
    refusal: null,
    doubts: [
      RESERVED_QR_IDS.has(id) ? `QR id is reserved: ${id}` : null,
      linkedRoute && linkedRoute.domain !== domain
        ? `linkedRoute.domain must match the QR domain (${domain})`
        : null,
    ],
  };
}

/**
 * How a person reads a record, or why it is never written: one rule for a plan that is made
 * and for one that is used.
 */
function judge(key: string, value: unknown): string | { domain: string; says: string[] } {
  if (isTooDeep(value)) return TOO_DEEP;
  const read = describe(key, value);
  if (!read)
    return 'Bifrost cannot read it, or it is a QR code whose record names another address than its key';
  if (Buffer.byteLength(key) > MAX_ROUTE_KEY_BYTES) return 'its address is too long';
  if (!isValidDomain(read.domain)) return 'its domain is not in SUPPORTED_DOMAINS of this checkout';
  if (!isTodaysAddress(key))
    return 'Bifrost stores no address in this form today: the dashboard may not be able to delete it';
  const { refusal, doubts } = askRules(key, value, read.domain);
  if (refusal !== null) return quote(refusal);
  const notes = doubts.flatMap(rule =>
    rule ? [`ATTENTION: Bifrost would not take this as a new one today: ${quote(rule)}`] : [],
  );
  // An emoji can hold some, so the API takes them
  if (shown(key) !== `"${key}"`)
    notes.push(
      'ATTENTION: its address has characters that cannot be seen, or could mislead, written out above',
    );
  if (
    isRouteKey(key) &&
    isWorkerAnsweredPath(parseRouteKey(key)[1], '', '', { ADMIN_API_DOMAIN: '' })
  )
    notes.push(
      'ATTENTION: Bifrost answers this exact address itself: the link opens only under another spelling, if at all',
    );
  return { ...read, says: [...read.says, ...notes] };
}

/** What to add, and each record that is not the same in both, for `review.txt`. */
function compare(backup: Map<string, unknown>, now: Map<string, Stored>) {
  const entries: Plan['entries'] = [];
  const [add, differs, never, only]: string[][] = [[], [], [], []];
  let same = 0;
  for (const [key, value] of backup) {
    const there = now.get(key)?.text;
    // Writing a deep one as text could run out of stack
    const text = isTooDeep(value) ? null : JSON.stringify(value);
    const ends = endOf(key, now.get(key)?.end);
    const isSame = there !== undefined && text !== null && isSameRecord(there, text);
    const read = judge(key, value);
    const item = (...lines: string[]) => [shown(key), ...lines].join('\n     ');
    if (isSame && ends.length === 0) same += 1;
    else if (isCounter(key)) never.push('a counter of the rate limit');
    else if (there !== undefined)
      differs.push(item(...(isSame ? [] : difference(key, there, value)), ...ends));
    else if (typeof read === 'string' || text === null) never.push(item(String(read)));
    else {
      entries.push({ key, text });
      add.push(item(...read.says));
    }
  }
  for (const [key, { end }] of now)
    if (!backup.has(key)) only.push([shown(key), ...endOf(key, end)].join('\n     '));
  return { entries, add, differs, never, only, same };
}

/** What a person has to say of a backup and of the store that it is for. */
interface Said {
  title: string;
  madeBy: string | undefined;
  withoutChecksum: boolean;
}

/** Why a backup cannot be used, for a fault of its files that has no fixed text yet. */
function explain(error: unknown): never {
  const code = isRecord(error) ? error['code'] : undefined;
  if (code === 'ENOENT' && isRecord(error))
    throw new RestoreError(`The backup folder has no file ${basename(String(error['path']))}`);
  if (error instanceof DrillError && error.message === DRILL_ERRORS.mismatch)
    throw new RestoreError(
      'The two files do not belong together: one of them was not stored by the same run',
    );
  if (code !== undefined || error instanceof DrillError || error instanceof BackupIntegrityError)
    throw error;
  // JSON, or the schema: the text can quote the file
  throw new RestoreError('manifest.json is not a manifest of a Bifrost backup');
}

async function makePlan(
  source: string,
  { title, madeBy, withoutChecksum }: Said,
  target: Target,
  token: string,
  tools: Tools,
) {
  checkMaker(madeBy, target.name);
  const backup = await readVerifiedBackup({ directory: source }).catch(explain);
  // Without a count of its own the drill takes none without a manifest either
  if (!backup.manifest) return explain(backup.fault);
  const { date, kv } = backup.manifest;
  const doubts = kv.sha256 === undefined ? 'its manifest has no checksum' : '';
  if (doubts && !withoutChecksum)
    throw new RestoreError(
      `NOT CHECKED: ${doubts}. Only if you know where the file comes from: --without-checksum`,
    );
  // Development can have the domains of production, and a copy only one domain, so no address
  // tells the two apart. The run that a manifest names does
  if (target.name === 'production' && kv.runId === REHEARSAL)
    throw new RestoreError('This is the backup of the rehearsal: production takes none of it');
  if (target.name === 'development' && kv.runId !== REHEARSAL)
    throw new RestoreError(
      'Development takes only the backup of the rehearsal: this one can have Wi-Fi passwords and links of production in it',
    );
  if (backup.records === 0) throw new RestoreError('The backup holds no records');
  const records = parseRecords(gunzipSync(backup.bytes).toString('utf8'));

  const { skippedNotJson, skippedOverLineLimit, skippedLargeNumber } = kv;
  const leftOut = { skippedNotJson, skippedOverLineLimit, skippedLargeNumber };
  const createdAt = tools.now();
  const folder = await newFolder(tools, target.name);
  try {
    const store = openStore(target, title, token, tools, startClock(tools));
    await store.prove();
    const now = await readStore(store, tools);
    const { entries, same, ...lists } = compare(records, now);
    const head = [
      `Backup of ${date}: ${records.size} records, ${doubts ? `NOT CHECKED: ${doubts}` : 'as its manifest says'}`,
      ...leftOutOf(leftOut),
      `Made by: ${madeBy}, as you say`,
      `SHA-256 of the archive: ${backup.sha256}`,
      `Store of ${target.name}, called ${shown(title)}: ${now.size} records now`,
      `To add: ${lists.add.length}`,
      `The same in both: ${same}`,
      `Different, left as they are: ${lists.differs.length}`,
      `In the backup and never written: ${lists.never.length}`,
      `Only in the store, left as they are: ${lists.only.length}`,
    ];
    const parts = [
      ['TO ADD: missing now, also when somebody deleted it on purpose', lists.add],
      ['DIFFERENT, left as they are', lists.differs],
      ['IN THE BACKUP AND NEVER WRITTEN', lists.never],
      ['ONLY IN THE STORE, left as they are', lists.only],
    ] as const;
    const text = parts.map(([heading, items]) =>
      ['', '', heading, ...items.map((item, at) => `\n${at + 1}. ${item}`)].join('\n'),
    );
    const review = `${[...head, NOTE, ...text].join('\n')}\n`;
    const reviewSha256 = hashOf(review);
    const plan: Plan = {
      format: FORMAT,
      createdAt,
      target,
      title,
      night: date,
      reviewSha256,
      leftOut,
      entries,
    };
    await writeNew(folder, REVIEW, review);
    await writeNew(folder, PLAN, JSON.stringify(plan));
    // Last: without it the folder is no plan
    await writeNew(folder, HASH, hashOf(JSON.stringify(plan)));
    for (const line of head) tools.print(line);
    tools.print(`Nothing is written yet. Read this first: ${join(folder, REVIEW)}`);
    return 0;
  } catch (error) {
    // It holds plain text and is of no use
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
}

/** What a plan may hold: only what one that is made now could. */
const isWritable = (one: unknown) =>
  isRecord(one) &&
  typeof one['key'] === 'string' &&
  typeof one['text'] === 'string' &&
  typeof judge(one['key'], parsed(one['text'])) !== 'string';

/** Whether what `write` prints of a plan can only be digits: the terminal obeys other signs. */
const isPrintable = ({ night, leftOut }: Record<keyof Plan, unknown>) =>
  typeof night === 'string' &&
  /^\d{8}$/.test(night) &&
  isRecord(leftOut) &&
  Object.values(leftOut).every(Number.isSafeInteger);

/**
 * The plan in `folder`. Its checksum lies beside it, so it guards against accidents and
 * nothing else: never run a folder that somebody else gave you. What it holds has to be what
 * a plan can hold all the same.
 */
async function readPlan(folder: string, target: Target, now: number): Promise<Plan> {
  const read = (name: string) => readFile(join(folder, name), 'utf8').catch(() => null);
  const [text, hash, review] = [await read(PLAN), await read(HASH), await read(REVIEW)];
  if (text === null || hash === null || review === null)
    throw new RestoreError('This is not the folder of a finished plan');
  const plan = (hash === hashOf(text) ? JSON.parse(text) : null) as Plan | null;
  if (plan?.reviewSha256 !== hashOf(review))
    throw new RestoreError('The plan or its review.txt was changed: make a new one');
  if (plan.format !== FORMAT)
    throw new RestoreError('The plan was made by another version of this tool: make a new one');
  if (!isDeepStrictEqual(plan.target, target))
    throw new RestoreError('The plan is for another store or another account');
  if ((await read(USED)) !== null)
    throw new RestoreError('This plan was used already: make a new one for what is still missing');
  if (!Array.isArray(plan.entries) || !plan.entries.every(isWritable) || !isPrintable(plan))
    throw new RestoreError('The plan has something in it that may not be written: make a new one');
  if (!Number.isFinite(plan.createdAt) || plan.createdAt > now)
    throw new RestoreError('The plan has no time, or one that has yet to come: make a new one');
  return plan;
}

/** How many records, and which. */
const named = (list: readonly number[]) =>
  list.length === 0
    ? '0'
    : `${list.length} (in ${REVIEW}: ${list.toSorted((a, b) => a - b).join(', ')})`;

/** How many parts a wildcard link has before its `*`; more than any for another record. */
const depthOf = (key: string): number =>
  isRouteKey(key) && key.endsWith('/*') ? key.split('/').length : Number.MAX_SAFE_INTEGER;

/** Add what the plan holds, but for the numbers in `except`; gives the exit code. */
async function writePlan(
  folder: string,
  except: readonly number[],
  target: Target,
  token: string,
  tools: Tools,
) {
  const { entries, title, night, createdAt, leftOut } = await readPlan(folder, target, tools.now());
  // Before each record: a computer can sleep in the middle, and a link go on purpose meanwhile.
  // When the computer's clock was set back since the plan was made, it seems younger than it is
  const ageOfPlan = startClock(tools, tools.now() - createdAt);
  const refuseOld = () => {
    if (ageOfPlan() > PLAN_MAX_AGE_MS)
      throw new RestoreError('The plan is older than 2 hours: make a new one');
  };
  refuseOld();
  if (new Set(except).size < except.length || except.some(number => number > entries.length))
    throw new RestoreError(USAGE);
  const planned = entries
    .map((entry, at) => ({ ...entry, number: at + 1 }))
    .filter(({ number }) => !except.includes(number))
    // A wildcard answers for each address below it that is not there, so it comes after them
    .toSorted((a, b) => depthOf(b.key) - depthOf(a.key));
  if (except.length > 0) tools.print(`Left out on request: ${except.length}`);
  if (except.length > 0 && planned.length === 0) {
    tools.print('Nothing to do: every record of the plan is left out');
    return 0;
  }
  const store = openStore(target, title, token, tools, ageOfPlan);
  await store.prove();
  await writeNew(folder, USED, '').catch((error: unknown) => {
    if (!isRecord(error) || error['code'] !== 'EEXIST') throw error;
    throw new RestoreError('This plan is in use by another run: this one wrote nothing');
  });
  tools.print(`Store of ${target.name}, backup of ${night}: ${planned.length} records to add`);
  /** What became of each record, by its number; nothing for one that was not reached. */
  const became = new Map<
    number,
    'answered' | 'there' | 'left alone' | 'no answer' | 'refused' | 'put off'
  >();
  const numbered = (what: string) =>
    named([...became].filter(([, one]) => one === what).map(([number]) => number));
  const add = async ({ key, text, number }: (typeof planned)[number]): Promise<void> => {
    for (let look = 1; look <= TRIES; look += 1) {
      const before = became.get(number);
      const there = (await store.read([key])).get(key) ?? null;
      const ageOfLook = store.clockOfLast();
      if (there !== null) {
        if (isSameRecord(there, text)) became.set(number, 'there');
        // What was sent without an answer can still arrive, over this one
        else if (before !== 'no answer') became.set(number, 'left alone');
        return;
      }
      // The computer can sleep in the pause before a request: then what was seen is old
      const mayGo = () => {
        refuseOld();
        if (ageOfLook() > LOOK_MAX_AGE_MS) return false;
        became.set(number, 'no answer');
        return true;
      };
      try {
        if (!(await store.put(key, text, mayGo))) continue;
        became.set(number, 'answered');
        return;
      } catch (error) {
        const isRefused = error instanceof RefusedError;
        const isNotDone = isRefused || (error instanceof UnclearError && error.pauseMs);
        // One before it, without an answer, can still have been done
        if (isNotDone && before !== 'no answer')
          became.set(number, isRefused ? 'refused' : 'put off');
        throw error;
      }
    }
    throw new RestoreError('The look at an address was too old each time before its write');
  };

  let [expected, wrong]: (typeof planned)[] = [[], []];
  let position = '';
  try {
    for (const record of planned) {
      position = `at record ${record.number} of ${REVIEW}`;
      // Without an answer the address is looked at again, and then the same is sent again
      await store.repeat(() => add(record));
    }
    position = 'while the records were read back';
    expected = planned.filter(({ number }) => became.get(number) !== 'left alone');
    wrong = expected;
    for (let pass = 1; wrong.length > 0 && pass <= PASSES; pass += 1) {
      tools.print(
        `Waiting ${SETTLE_MS / SECOND} seconds, then all ${expected.length} are read back`,
      );
      await tools.sleep(SETTLE_MS);
      // All of them each time: they have to be right together
      const now = await store.read(expected.map(({ key }) => key));
      wrong = expected.filter(({ key, text }) => !isSameRecord(now.get(key) ?? '', text));
    }
  } catch (error) {
    throw new RestoreError(
      [
        `${restoreFailureMessage(error)}, ${position}`,
        `Sent and answered: ${numbered('answered')}`,
        `There already, the same: ${numbered('there')}`,
        `Left alone, because something else is there: ${numbered('left alone')}`,
        `Sent without an answer, so nobody knows: ${numbered('no answer')}`,
        `Refused by Cloudflare: ${numbered('refused')}`,
        `Tried, and put off by Cloudflare: ${numbered('put off')}`,
        `Not reached: ${planned.length - became.size}`,
        'NOT complete, and none of them is confirmed. Wait ten minutes, then make a new plan',
      ].join('\n'),
    );
  }
  const isComplete = expected.length === planned.length && wrong.length === 0;
  const unconfirmed = wrong.map(({ number }) => number);
  const unanswered = unconfirmed.filter(number => became.get(number) === 'no answer');
  tools.print(`There now, as in the backup: ${expected.length - wrong.length}`);
  tools.print(`Left alone, because something else is there now: ${numbered('left alone')}`);
  tools.print(`Not confirmed, because it is not there or was changed: ${named(unconfirmed)}`);
  if (unanswered.length > 0) tools.print(`Of these, sent without an answer: ${named(unanswered)}`);
  const but = except.length > 0 ? `, but for the ${except.length} left out on request` : '';
  for (const line of leftOutOf(leftOut)) tools.print(line);
  tools.print(
    `${isComplete ? 'Complete for this plan' : 'NOT complete'}${but}. Nobody may edit for ten more minutes`,
  );
  return isComplete ? 0 : 1;
}

const USAGE = `Usage:
  pnpm run backup:restore plan <backup folder> <development|production> --store <title of the KV store> --made-by <development|production> [--without-checksum]
  pnpm run backup:restore write <plan folder> <development|production> [--except 3,7] --yes
With BIFROST_RESTORE_TOKEN and CLOUDFLARE_ACCOUNT_ID set for this command only (docs/backup-restore.md)`;

/** Runs one command and gives its exit code. */
export async function run(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  /** The path of wrangler.toml. */
  config: string,
  tools: Tools,
): Promise<number> {
  const flag = { type: 'boolean', default: false } as const;
  const options = {
    yes: flag,
    'without-checksum': flag,
    // A second one must not take the place of the first unseen
    store: { type: 'string', multiple: true, default: [] as string[] },
    'made-by': { type: 'string', multiple: true, default: [] as string[] },
    except: { type: 'string', multiple: true, default: [] as string[] },
  } as const;
  let given;
  try {
    given = parseArgs({ args: [...args], allowPositionals: true, options });
  } catch {
    // Its text quotes the arguments
    throw new RestoreError(USAGE);
  }
  const {
    yes,
    except,
    store: titles,
    'without-checksum': withoutChecksum,
    'made-by': makers,
  } = given.values;
  const [command, folder, name, ...rest] = given.positionals;
  const isPlan = command === 'plan' && !yes && except.length === 0 && titles.length === 1;
  const isWrite =
    command === 'write' && yes && titles.length === 0 && makers.length === 0 && !withoutChecksum;
  const [token, account] = [env['BIFROST_RESTORE_TOKEN'], env['CLOUDFLARE_ACCOUNT_ID']];
  if (
    !(isPlan || isWrite) ||
    !folder ||
    !(name === 'development' || name === 'production') ||
    rest.length > 0 ||
    [except, makers].some(list => list.length > 1) ||
    titles.includes('') ||
    !except.every(list => /^[1-9]\d*(,[1-9]\d*)*$/.test(list)) ||
    !makers.every(maker => maker === 'development' || maker === 'production') ||
    !token ||
    !account
  )
    throw new RestoreError(USAGE);
  const target = targetOf(config, name, account);
  const numbers = except.flatMap(list => list.split(',').map(Number));
  if (isWrite) return writePlan(folder, numbers, target, token, tools);
  const [[title = ''], [madeBy]] = [titles, makers];
  return makePlan(folder, { title, madeBy, withoutChecksum }, target, token, tools).catch(
    (error: unknown) => {
      throw new RestoreError(`${restoreFailureMessage(error)}. Nothing was written`);
    },
  );
}

/** What a failed run prints: fixed texts, never a key or a value. */
export const restoreFailureMessage = (error: unknown): string =>
  error instanceof RestoreError ||
  error instanceof DrillError ||
  error instanceof BackupIntegrityError
    ? error.message
    : 'The restore tool stopped';

if (startedDirectly(import.meta.url)) {
  const tools: Tools = {
    request: (url, init) => fetch(url, init),
    sleep: ms => new Promise(done => setTimeout(done, ms)),
    now: Date.now,
    elapsed: () => performance.now(),
    home: join(homedir(), 'bifrost-restore'),
    print: line => console.log(line),
  };
  run(process.argv.slice(2), process.env, join(ROOT, 'wrangler.toml'), tools)
    .catch((error: unknown) => {
      console.error(restoreFailureMessage(error));
      return 2;
    })
    .then(code => {
      process.exitCode = code;
      return code;
    });
}
