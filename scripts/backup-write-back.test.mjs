/**
 * `backup:restore` of docs/backup-restore.md: the tool that adds missing links and QR codes
 * from a backup, against a KV of invented records and a wrangler.toml of its own.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import {
  MAX_ROUTE_TARGET_LENGTH,
  PREVIEW_R2_ONLY_ERROR,
  REDIRECT_TARGET_MESSAGE,
  SUPPORTED_DOMAINS,
} from '@bifrost/shared';
import { tsImport } from 'tsx/esm/api';

// TypeScript sources without extensions: Node alone does not resolve them
const load = path => tsImport(path, import.meta.url);
const {
  LISTING_GAP_MS,
  LOOK_MAX_AGE_MS,
  PLAN_MAX_AGE_MS,
  restoreFailureMessage,
  run,
  SETTLE_MS,
  shown,
  targetOf,
} = await load('./backup-write-back.ts');
const { DRILL_ERRORS } = await load('./backup-restore-drill.ts');
const { checkLocalRestore } = await load('./backup-local-restore-check.ts');
const { handleScheduled } = await load('../src/backup/scheduled.ts');

const ROOT = resolve(import.meta.dirname, '..');
const [ACCOUNT, PRODUCTION, DEVELOPMENT] = ['a', 'b', 'c'].map(digit => digit.repeat(32));
/** The settings of a copy that is filled in, whatever this one has. */
const settings = ({
  account = '',
  production = PRODUCTION,
  development = DEVELOPMENT,
  names = ['production', 'development'],
  dev = `[env.dev.vars]
ENVIRONMENT = "${names[1]}"

[[env.dev.kv_namespaces]]
binding = "ROUTES"
id = "${development}"
`,
} = {}) => `name = "bifrost-worker"
main = "src/index.ts"
compatibility_date = "2026-07-22"

[[kv_namespaces]]
binding = "OTHER"
id = "${'d'.repeat(32)}"

[[kv_namespaces]]
binding = "ROUTES"
id = "${production}"            # a comment

[vars]
CF_ACCOUNT_ID = "${account}"
ENVIRONMENT = "${names[0]}"

${dev}`;
/** What the operator of this copy calls the two stores. */
const TITLES = { [PRODUCTION]: 'Links of the shop', [DEVELOPMENT]: 'scratch' };
const STORES = { production: PRODUCTION, development: DEVELOPMENT };
const STORE = name => ['--store', TITLES[STORES[name]]];
const ENV = { BIFROST_RESTORE_TOKEN: 'invented-token', CLOUDFLARE_ACCOUNT_ID: ACCOUNT };
const NIGHT = '20261005';
/** A domain of this copy, whatever a fork calls its own; and one that nobody can have (RFC 2606). */
const [HOST] = SUPPORTED_DOMAINS;
const UNSERVED = 'unserved.invalid';
const START = Date.parse('2026-10-12T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
/** The longest target, which is all that review.txt shows of a text. */
const LIMIT = MAX_ROUTE_TARGET_LENGTH;

const root = await realpath(await mkdtemp(join(tmpdir(), 'backup-write-back-test-')));
after(() => rm(root, { recursive: true, force: true }));
let folders = 0;
const CONFIG = join(root, 'wrangler.toml');
await writeFile(CONFIG, settings());
const newDirectory = async () => {
  folders += 1;
  const directory = join(root, String(folders));
  await mkdir(directory);
  return directory;
};

const SECRET = 'invented-wifi-password';
const link = (path, target = `https://example.com${path}`, rest = {}) => ({
  path,
  type: 'redirect',
  target,
  statusCode: 302,
  enabled: true,
  createdAt: START - 90 * DAY,
  updatedAt: START - 90 * DAY,
  ...rest,
});
const page = (path, rest) =>
  link(path, 'invented/file.html', { type: 'r2', bucket: 'files', ...rest });
const code = (id, type, payload, domain = HOST) => ({
  id,
  domain,
  type,
  payload,
  createdBy: 'test',
  createdAt: START,
  updatedAt: START,
});
// All on one domain, as in a backup that was made by hand
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map(name => `${HOST}:/${name}`);
const QR = `qr:${HOST}:office-wifi`;
const BACKUP = {
  [A]: link('/a'),
  [B]: link('/b'),
  [C]: link('/c'),
  [QR]: code('office-wifi', 'wifi', { ssid: 'Invented network', auth: 'WPA', password: SECRET }),
};
const text = value => JSON.stringify(value);

/** The run of the guide's rehearsal, and one of Bifrost's own. */
const [REHEARSAL, NIGHTLY] = ['rehearsal', 'an-invented-run'];

/** A downloaded backup of `records`, that names `runId` as its run. */
async function download(
  records,
  { cut = 0, edit = manifest => manifest, runId = REHEARSAL, date = NIGHT } = {},
) {
  const directory = join(await newDirectory(), date);
  await mkdir(directory);
  const lines = Object.entries(records).map(([key, value]) =>
    JSON.stringify({ key, value }).replace(`"${DEEP}"`, () => nested(20_000)),
  );
  const archive = gzipSync(lines.join('\n'));
  const manifest = {
    version: '2.0.0',
    timestamp: START - 7 * DAY,
    date,
    kv: {
      domains: [HOST],
      totalRoutes: lines.length,
      runId,
      skippedNotJson: 0,
      skippedOverLineLimit: 0,
      skippedLargeNumber: 0,
      file: `daily/${date}/kv-routes.ndjson.gz`,
      sha256: createHash('sha256').update(archive).digest('hex'),
    },
  };
  await writeFile(
    join(directory, 'kv-routes.ndjson.gz'),
    archive.subarray(0, archive.length - cut),
  );
  await writeFile(join(directory, 'manifest.json'), JSON.stringify(edit(manifest)));
  return directory;
}
/** A backup whose manifest says something else of the archive. */
const changed = change => ({
  edit: manifest => ({ ...manifest, kv: { ...manifest.kv, ...change } }),
});
/** As a Bifrost before v1.62.0 wrote it. */
const withoutChecksum = changed({ sha256: undefined, skippedLargeNumber: undefined });

/** JSON of a list in a list, and so on. */
const nested = levels => '['.repeat(levels) + ']'.repeat(levels);
/** Stands for 20,000 levels in a downloaded backup, which JavaScript could not write itself. */
const DEEP = '@deep';

class Killed extends Error {}

/**
 * Cloudflare's KV API over texts in memory, on a clock that only the tool's waiting and its
 * requests move. When it `isLate`, what was read stays the answer for a minute, "not there"
 * included, and a list shows a change after a minute.
 *
 * The form of its answers is the one that Cloudflare's API was seen to give: the empty
 * `cursor` and the `count` of the last page, `null` for a key that is not there, and what is
 * said about a store. Not seen: a 429, and a list of more than one page.
 */
class FakeKV {
  now = START;
  /** The clock that nobody sets. */
  elapsed = 0;
  requests = [];
  /** Keys that the tool wrote where something was already. */
  overwritten = [];
  isLate = false;
  /** When a key ends by itself, in seconds. */
  ends = {};
  pageSize = 1000;
  /** What happens to a request: see `request`. */
  fault = () => 'none';
  /** Runs before each request is answered: a second writer, for one. */
  before = () => {};
  edit = (_request, body) => body;
  #texts = new Map();
  #seen = new Map();
  #history = [];
  /** Writes that are still on their way. */
  #under = [];
  isDead = false;

  constructor(records = {}) {
    for (const [key, value] of Object.entries(records)) this.set(key, text(value), START - DAY);
  }
  set(key, value, at = this.now) {
    if (value === null) this.#texts.delete(key);
    else this.#texts.set(key, value);
    this.#history.push({ at, keys: [...this.#texts.keys()] });
  }
  /** What is there, whoever has seen it. */
  all() {
    return Object.fromEntries([...this.#texts].toSorted(([a], [b]) => (a < b ? -1 : 1)));
  }
  puts() {
    return this.requests.filter(({ method }) => method === 'PUT');
  }
  #pass(ms) {
    this.now += ms;
    this.elapsed += ms;
    const [due, rest] = [[], []];
    for (const write of this.#under) (write.at <= this.now ? due : rest).push(write);
    this.#under = rest;
    for (const { act } of due) act();
  }
  sleep = async ms => {
    if (this.isDead) throw new Killed();
    this.#pass(ms);
  };

  #look(key) {
    const seen = this.#seen.get(key);
    if (this.isLate && seen && this.now < seen.until) return seen.value;
    const value = this.#texts.get(key) ?? null;
    this.#seen.set(key, { value, until: this.now + 60_000 });
    return value;
  }

  async #answer({ method, url, body, delay }) {
    const store = url.pathname.match(/namespaces\/(\w+)$/)?.[1];
    if (store) return { result: { id: store, title: TITLES[store], supports_url_encoding: true } };
    const path = url.pathname.replace(
      /^\/client\/v4\/accounts\/\w+\/storage\/kv\/namespaces\/\w+/,
      '',
    );
    if (path === '/keys') {
      const upTo = this.isLate ? this.now - 60_000 : this.now;
      const names = (this.#history.findLast(({ at }) => at <= upTo)?.keys ?? []).toSorted();
      const from = Number(url.searchParams.get('cursor') ?? 0);
      const result = names
        .slice(from, from + this.pageSize)
        .map(name => ({ name, ...(this.ends[name] && { expiration: this.ends[name] }) }));
      const next = from + this.pageSize;
      const cursor = next >= names.length ? '' : String(next);
      return { result, result_info: { count: result.length, cursor } };
    }
    if (path === '/bulk/get') {
      const { keys, type } = JSON.parse(body);
      assert.ok(type === 'text' && keys.length <= 100);
      return { result: { values: Object.fromEntries(keys.map(key => [key, this.#look(key)])) } };
    }
    assert.equal(method, 'PUT', 'it has no other way to change something');
    assert.equal(url.search, '');
    const key = decodeURIComponent(path.slice('/values/'.length));
    const value = await body.text();
    const act = () => {
      if (this.#texts.has(key) && this.#texts.get(key) !== value) this.overwritten.push(key);
      this.set(key, value);
    };
    if (delay) this.#under.push({ at: this.now + delay, act });
    else act();
    return { result: {} };
  }

  signals = new Set();
  request = async (address, { method, headers, body, redirect, signal }) => {
    this.signals.add(signal);
    if (this.isDead) throw new Killed();
    assert.equal(headers.Authorization, 'Bearer invented-token');
    assert.equal(redirect, 'error');
    const url = new URL(address);
    assert.ok(url.pathname.includes(ACCOUNT));
    this.#pass(20);
    const request = {
      method,
      path: decodeURIComponent(url.pathname),
      at: this.now,
      number: this.requests.length,
    };
    this.requests.push(request);
    await this.before(request);
    const fault = this.fault(request);
    if (fault === 'killed before') this.isDead = true;
    if (fault === 'killed before' || fault === 'no network') throw new TypeError(address);
    const [, pause] = /^wait (\d+)$/.exec(fault) ?? [];
    if (pause) return new Response(null, { status: 429, headers: { 'Retry-After': pause } });
    if (fault === 'no time') return new Response('slow down', { status: 429 });
    if (fault === 'says no') return Response.json({ success: false, errors: [], result: null });
    if (typeof fault === 'number') {
      // Accepted, and nothing says that it was done
      if (fault === 202) return Response.json({ success: true, result: {} }, { status: 202 });
      // Not JSON, and it quotes the request
      const headersOf = fault === 429 ? { 'Retry-After': '7' } : {};
      return new Response(`<p>${address} ${SECRET}</p>`, { status: fault, headers: headersOf });
    }
    const delay = fault === 'arrives late' ? 40_000 : 0;
    const answer = await this.#answer({ method, url, body, delay });
    if (fault === 'killed after') this.isDead = true;
    if (['killed after', 'answer lost', 'arrives late'].includes(fault))
      throw new TypeError(address);
    return Response.json(
      this.edit(request, { success: true, errors: [], messages: [], ...answer }),
    );
  };
}

const MISFIT = 'The two files do not belong together: one of them was not stored by the same run';
const NOTHING = '. Nothing was written';
const FOR = name => [...STORE(name), '--made-by', name];
const MADE_BY = FOR('development');
const UNSAID = `Whose backup is it? Its files do not say it. Add --made-by production when they are from the backup bucket of production, or --made-by development when they are from that of development${NOTHING}`;
/** Nothing of a record may reach the terminal, whatever happens. */
const NEVER_PRINTED = new RegExp(
  `${HOST.replaceAll('.', '\\.')}|\\.example|example\\.com|qr:|:/[a-z]|backup:verified|${SECRET}|invented`,
  'i',
);

/** A wrangler.toml with this text. */
async function configOf(toml) {
  const config = join(await newDirectory(), 'wrangler.toml');
  await writeFile(config, toml);
  return config;
}

/** One command, as a person starts it: what it printed and its exit code. */
async function command(kv, home, ...args) {
  const lines = [];
  const print = line => lines.push(line);
  const { request, sleep } = kv;
  let exit;
  try {
    const [now, elapsed] = [() => kv.now, () => kv.elapsed];
    exit = await run(args, ENV, CONFIG, { request, sleep, now, elapsed, home, print });
  } catch (error) {
    print(error instanceof Killed ? 'killed' : restoreFailureMessage(error));
    exit = 2;
  }
  const output = lines.join('\n');
  assert.doesNotMatch(output, NEVER_PRINTED);
  assert.deepEqual(
    [...new Set(kv.requests.map(({ method }) => method))]
      .toSorted()
      .filter(m => !['GET', 'POST', 'PUT'].includes(m)),
    [],
  );
  return { exit, output, last: output.split('\n').at(-1) };
}

/** A plan for `records`, and what its `review.txt` says. */
async function planned(kv, records, { target = 'development', options = [], how } = {}) {
  const home = await newDirectory();
  const runId = target === 'production' ? NIGHTLY : REHEARSAL;
  const source = await download(records, { runId, ...how });
  const result = await command(kv, home, 'plan', source, target, ...FOR(target), ...options);
  const review = result.output.match(/Read this first: (.+)$/m)?.[1];
  return {
    ...result,
    home,
    folder: review && dirname(review),
    review: review && (await readFile(review, 'utf8')),
  };
}
const write = (kv, { home, folder }, target = 'development', ...rest) =>
  command(kv, home, 'write', folder, target, '--yes', ...rest);

const NEW_B = link('/b', 'https://example.com/new');
/** A store with A the same, B changed since, C and the QR code missing, and D only there. */
const damaged = () => new FakeKV({ [A]: BACKUP[A], [B]: NEW_B, [D]: link('/d') });
const repaired = {
  [A]: text(BACKUP[A]),
  [B]: text(NEW_B),
  [C]: text(BACKUP[C]),
  [D]: text(link('/d')),
  [QR]: text(BACKUP[QR]),
};

test('the times are those that the guide and the texts name', () => {
  assert.deepEqual(
    [LOOK_MAX_AGE_MS, LISTING_GAP_MS, SETTLE_MS, PLAN_MAX_AGE_MS],
    [10_000, 60_000, 65_000, 2 * 60 * 60_000],
  );
});

/** Changes the answer to a request for the list. */
const onList = change => (path, body) => (path.endsWith('/keys') ? change(body) : body);

/** A plan for a backup that names `runId`. */
const planOf = async (what, target, runId, ...options) => {
  const home = await newDirectory();
  const kv = new FakeKV();
  const source = await download(what, { runId });
  const result = await command(kv, home, 'plan', source, target, ...options);
  const count = result.exit === 0 ? 1 : 0;
  assert.deepEqual([(await readdir(home)).length, kv.requests.length > 0], [count, count === 1]);
  return result;
};

/** Whether a request asks what is said about the store. */
const isStore = path => /namespaces\/\w+$/.test(path);

describe('a plan', () => {
  test('counts, writes nothing, and keeps its files where only the user can read them', async () => {
    const kv = damaged();
    kv.pageSize = 2;
    const before = kv.all();
    const plan = await planned(kv, BACKUP);
    assert.equal(plan.exit, 0, plan.output);
    assert.deepEqual([kv.all(), kv.puts()], [before, []]);
    for (const line of [
      'Backup of 20261005: 4 records, as its manifest says',
      'Made by: development, as you say',
      'Store of development, called "scratch": 3 records now',
      'To add: 2',
      'The same in both: 1',
      'Different, left as they are: 1',
      'In the backup and never written: 0',
      'Only in the store, left as they are: 1',
    ])
      for (const said of [plan.output, plan.review])
        assert.ok(said.split('\n').includes(line), `${line}\n${said}`);
    assert.match(plan.output, /^SHA-256 of the archive: [0-9a-f]{64}$/m);
    assert.equal((await stat(plan.folder)).mode & 0o777, 0o700);
    assert.deepEqual((await readdir(plan.folder)).toSorted(), [
      'plan.json',
      'plan.sha256',
      'review.txt',
    ]);
    for (const name of await readdir(plan.folder))
      assert.equal((await stat(join(plan.folder, name))).mode & 0o777, 0o600, name);
  });

  test('is never in the repository, also through a link', async t => {
    const source = await download(BACKUP);
    const inside = join(await newDirectory(), 'link');
    await symlink(ROOT, inside);
    // One whose name begins like the way out of it
    const dots = await mkdtemp(join(ROOT, '..backup-write-back-test-'));
    t.after(() => rm(dots, { recursive: true, force: true }));
    for (const home of [ROOT, inside, dots]) {
      const result = await command(damaged(), home, 'plan', source, 'development', ...MADE_BY);
      assert.deepEqual(
        [result.exit, result.output],
        [2, `The plan would be in the repository${NOTHING}`],
      );
    }
    assert.deepEqual(await readdir(dots), []);
    // Beside it is outside
    const beside = await newDirectory();
    assert.equal(
      (await command(damaged(), beside, 'plan', source, 'development', ...MADE_BY)).exit,
      0,
    );
  });

  test('refuses a backup that is not whole, before it asks Cloudflare anything', async () => {
    const cases = [
      [{ cut: 9 }, 'Backup content verification failed'],
      [changed({ sha256: 'f'.repeat(64) }), MISFIT],
      [changed({ totalRoutes: 5 }), 'Backup record count does not match'],
    ];
    for (const [how, said] of cases) {
      for (const options of [[], ['--without-checksum']]) {
        const store = damaged();
        const result = await planned(store, BACKUP, { how, options });
        assert.deepEqual([result.exit, result.output], [2, said + NOTHING]);
        assert.deepEqual([store.requests, await readdir(result.home)], [[], []], said);
      }
    }
  });

  test('says which file of the backup is missing or cannot be read', async () => {
    const broken = 'manifest.json is not a manifest of a Bifrost backup';
    for (const [name, change, said] of [
      ['manifest.json', path => rm(path), 'The backup folder has no file manifest.json'],
      [
        'kv-routes.ndjson.gz',
        path => rm(path),
        'The backup folder has no file kv-routes.ndjson.gz',
      ],
      ['manifest.json', path => writeFile(path, `{ ${A}`), broken],
      ['manifest.json', path => writeFile(path, `{ "date": "${A}" }`), broken],
      ['kv-routes.ndjson.gz', async path => (await rm(path), mkdir(path)), DRILL_ERRORS.notFile],
    ]) {
      const source = await download(BACKUP);
      await change(join(source, name));
      const kv = damaged();
      const home = await newDirectory();
      const result = await command(kv, home, 'plan', source, 'development', ...MADE_BY);
      assert.deepEqual([result.exit, result.output], [2, said + NOTHING]);
      assert.deepEqual([kv.requests, await readdir(home)], [[], []]);
    }
    const home = await newDirectory();
    const args = ['plan', join(root, 'x'), 'development', ...MADE_BY];
    assert.equal(
      (await command(damaged(), home, ...args)).output,
      `The backup folder has no file kv-routes.ndjson.gz${NOTHING}`,
    );
    const empty = await planned(damaged(), {});
    assert.deepEqual([empty.exit, empty.output], [2, `The backup holds no records${NOTHING}`]);
  });

  test('takes one that nobody can check only when that is asked for, and says so', async () => {
    const doubt = 'its manifest has no checksum';
    const refused = await planned(damaged(), BACKUP, { how: withoutChecksum });
    assert.equal(refused.exit, 2);
    assert.ok(refused.output.startsWith(`NOT CHECKED: ${doubt}. `), refused.output);
    const options = ['--without-checksum'];
    const taken = await planned(damaged(), BACKUP, { how: withoutChecksum, options });
    assert.equal(taken.exit, 0, taken.output);
    for (const said of [taken.output, taken.review]) {
      assert.ok(said.includes(`4 records, NOT CHECKED: ${doubt}\n`), said);
      assert.doesNotMatch(said, /as its manifest says|verified/);
    }
  });

  test('takes no manifest that Bifrost itself would not take, whatever is asked for', async () => {
    // One that names the records with a large number has to name everything
    for (const field of ['sha256', 'skippedNotJson', 'skippedOverLineLimit', 'runId']) {
      const kv = damaged();
      const how = changed({ [field]: undefined });
      const { exit, output } = await planned(kv, BACKUP, { how, options: ['--without-checksum'] });
      assert.deepEqual([exit, output], [2, MISFIT + NOTHING], field);
      assert.deepEqual(kv.requests, []);
    }
  });

  test('asks whose backup it is, and takes it for no other store', async () => {
    const names = ['production', 'development'];
    for (const target of names) {
      // Also for one that looks like a night of production: development can make such a one
      for (const runId of [NIGHTLY, REHEARSAL]) {
        const unsaid = await planOf(BACKUP, target, runId, ...STORE(target));
        assert.equal(unsaid.output, UNSAID);
        const other = names.find(name => name !== target);
        assert.equal(
          (await planOf(BACKUP, target, runId, ...STORE(target), '--made-by', other)).output,
          `The backup was made by ${other}, as you say, and is not for ${target}${NOTHING}`,
        );
      }
      const own = target === 'production' ? NIGHTLY : REHEARSAL;
      const taken = await planOf(BACKUP, target, own, ...FOR(target));
      assert.match(taken.output, new RegExp(`^Made by: ${target}, as you say$`, 'm'));
    }
  });

  test('takes no backup of a run of Bifrost for development, whatever a person says', async () => {
    const only =
      'Development takes only the backup of the rehearsal: this one can have Wi-Fi passwords and links of production in it';
    const refused = await planOf(BACKUP, 'development', NIGHTLY, ...MADE_BY);
    assert.equal(refused.output, only + NOTHING);
    // From before runs had an id
    const how = changed({ runId: undefined, sha256: undefined, skippedLargeNumber: undefined });
    const old = await planned(new FakeKV(), BACKUP, { how, options: ['--without-checksum'] });
    assert.equal(old.output, only + NOTHING);
  });

  test('takes no backup of the rehearsal for production, whatever a person says', async () => {
    const refused = await planOf(BACKUP, 'production', REHEARSAL, ...FOR('production'));
    assert.equal(
      refused.output,
      `This is the backup of the rehearsal: production takes none of it${NOTHING}`,
    );
  });

  test('leaves the counters out of its lists that Bifrost keeps in the store', async () => {
    const limits = await readFile(join(ROOT, 'src/middleware/rate-limit.ts'), 'utf8');
    assert.deepEqual(limits.match(/\bkeyPrefix: '.*'/g), ["keyPrefix: 'ratelimit:'"]);
  });

  test('stops when Cloudflare calls the store by another title than the one that a person gave', async () => {
    const other =
      'The store with the ID in wrangler.toml has another title at Cloudflare than the one given with --store';
    for (const result of [{ title: TITLES[PRODUCTION] }, { title: 'Scratch' }, {}, null]) {
      const kv = damaged();
      const good = await planned(kv, BACKUP);
      const count = kv.requests.length;
      kv.edit = ({ path }, body) => (isStore(path) ? { ...body, result } : body);
      const plan = await planned(kv, BACKUP);
      assert.deepEqual([plan.exit, plan.output], [2, other + NOTHING]);
      assert.deepEqual(await readdir(plan.home), []);
      // `write` asks for the title that the plan was made with
      assert.equal((await write(kv, good)).output, other);
      assert.equal(kv.requests.length, count + 2);
      kv.edit = (_, body) => body;
      assert.equal((await write(kv, good)).exit, 0, 'the plan is not used up by that');
    }
    // Neither side names one: that is no title that both agree on
    const kv = damaged();
    const untitled = await planned(kv, BACKUP);
    await rewrite(untitled, { title: undefined });
    kv.edit = ({ path }, { result: { title: _, ...result }, ...body }) =>
      isStore(path) ? { ...body, result } : body;
    assert.equal((await write(kv, untitled)).output, other);
  });

  test('stops when the answer is about another store, or this one does not take encoded keys', async () => {
    const encoded = 'Cloudflare does not say that this store takes encoded keys';
    const other = 'Cloudflare answered about another store than the one asked for';
    for (const [change, said] of [
      [{ supports_url_encoding: false }, encoded],
      [{ supports_url_encoding: undefined }, encoded],
      [{ id: PRODUCTION }, other],
      [{ id: undefined }, other],
    ]) {
      const kv = damaged();
      const good = await planned(kv, BACKUP);
      const count = kv.requests.length;
      kv.edit = ({ path }, body) =>
        /namespaces\/\w+$/.test(path) ? { ...body, result: { ...body.result, ...change } } : body;
      assert.equal((await planned(kv, BACKUP)).output, said + NOTHING);
      assert.equal((await write(kv, good)).output, said);
      assert.equal(kv.requests.length, count + 2);
    }
  });

  test('refuses a list or a reading that does not prove to be complete, and leaves no folder', async () => {
    const incomplete = 'The list of the store does not prove to be complete';
    const cases = {
      'no cursor on the last page': onList(({ result, result_info: { count } }) => ({
        success: true,
        result,
        result_info: { count },
      })),
      'no word on the page': onList(({ result }) => ({ success: true, result })),
      'fewer names than it says': onList(body => ({ ...body, result: body.result.slice(1) })),
      'something that is no list': onList(body => ({ ...body, result: { name: A } })),
      'nothing in the list': onList(body => ({
        ...body,
        result: null,
        result_info: { count: 0, cursor: '' },
      })),
      'a name that is no text': onList(body => ({
        ...body,
        result: [{ name: 7 }, ...body.result.slice(1)],
      })),
      'an entry without a name': onList(body => ({
        ...body,
        result: [null, ...body.result.slice(1)],
      })),
      'a name twice': onList(({ result, ...body }) => ({
        ...body,
        result: [...result, result[0]],
        result_info: { count: result.length + 1, cursor: '' },
      })),
      'the same page for ever': onList(body => ({
        ...body,
        result: [],
        result_info: { count: 0, cursor: 'x' },
      })),
      'a key without an answer': (path, body) => {
        if (path.endsWith('/bulk/get')) delete body.result.values[A];
        return body;
      },
    };
    for (const [name, spoil] of Object.entries(cases)) {
      const kv = damaged();
      kv.edit = ({ path }, body) => spoil(path, body);
      const result = await planned(kv, BACKUP);
      const said =
        name === 'a key without an answer'
          ? 'Cloudflare did not say what is under each key'
          : incomplete;
      assert.deepEqual([result.exit, result.last], [2, said + NOTHING], name);
      assert.deepEqual(await readdir(result.home), [], name);
    }
  });

  test('takes the list twice, a minute apart, and refuses a store that changes meanwhile', async () => {
    const kv = damaged();
    await planned(kv, BACKUP);
    const lists = kv.requests.filter(({ path }) => path.endsWith('/keys'));
    assert.equal(lists.length, 2);
    assert.ok(lists[1].at - lists[0].at >= LISTING_GAP_MS);
    for (const [key, value] of [
      [`${HOST}:/new`, '1'],
      [D, null],
    ]) {
      for (const at of [2, 3]) {
        const busy = damaged();
        busy.before = ({ number }) => number === at && busy.set(key, value);
        const result = await planned(busy, BACKUP);
        assert.deepEqual(
          [result.exit, result.last],
          [2, `The store changed while it was read. Nobody may edit now: plan again${NOTHING}`],
        );
        assert.deepEqual(await readdir(result.home), []);
      }
    }
    // One gets another end between the two lists
    const ending = damaged();
    let listed = 0;
    ending.edit = ({ path }, body) => {
      if (path.endsWith('/keys')) body.result[0].expiration = 1_800_000_000 + (listed += 1);
      return body;
    };
    assert.match((await planned(ending, BACKUP)).last, /^The store changed while it was read/);
    // Listed, and gone when it is read
    const torn = damaged();
    torn.edit = ({ path }, body) => {
      if (path.endsWith('/bulk/get')) body.result.values[D] = null;
      return body;
    };
    assert.match((await planned(torn, BACKUP)).last, /^The store changed while it was read/);
    // The counters of the rate limit change with every visitor
    const visited = damaged();
    visited.before = ({ number }) => visited.set(`ratelimit:${number}`, '1');
    const calm = await planned(visited, BACKUP);
    assert.equal(calm.exit, 0, calm.output);
    assert.doesNotMatch(calm.review, /ratelimit/);
  });
});

test('waits for the second list by a clock that nobody sets', async () => {
  for (const jump of [60 * 60_000, -60 * 60_000]) {
    const kv = damaged();
    const lists = [];
    kv.before = ({ path }) => {
      if (path.endsWith('/keys')) lists.push(kv.elapsed);
      if (path.endsWith('/bulk/get')) kv.now += jump;
    };
    const { exit, output } = await planned(kv, BACKUP);
    assert.equal(exit, 0, output);
    const gap = lists[1] - lists[0];
    assert.ok(gap >= LISTING_GAP_MS && gap < LISTING_GAP_MS + 1000, `${gap}`);
  }
});

test('reads more records than Cloudflare gives in one answer, and mixes none up', async () => {
  const records = Object.fromEntries(
    Array.from({ length: 250 }, (_, at) => [`${HOST}:/n${at}`, link(`/n${at}`)]),
  );
  const all = Object.entries(records);
  const kv = new FakeKV(Object.fromEntries(all.slice(0, 230)));
  // One in the second hundred is another one
  kv.set(`${HOST}:/n150`, text(link('/n150', 'https://example.com/changed')));
  const plan = await planned(kv, records);
  assert.match(plan.output, /^To add: 20$/m);
  assert.match(plan.output, /^The same in both: 229$/m);
  assert.match(plan.output, /^Different, left as they are: 1$/m);
  assert.equal(kv.requests.filter(({ path }) => path.endsWith('/bulk/get')).length, 3);
  assert.equal((await write(kv, plan)).exit, 0);
  assert.equal(Object.keys(kv.all()).length, 250);
});

/** The item of `review.txt` that begins with `key`, on one line. */
const item = (review, key) =>
  review
    .split(/\n\n+/)
    .map(one => one.replaceAll(/\s*\n\s*/g, ' | '))
    .find(one => one.includes(`. ${key.startsWith('a ') ? key : `"${key}"`}`));

const inFull = address => `host "evil.example", in full: "${address}"`;

/** A QR code with an address inside its payload, and one in a field with a dot in its name. */
const dotted = (inside, other) => ({
  ...code('url', 'url', { url: inside }),
  'payload.url': other,
  'back\\slash': 1,
});
/** A key of the greatest length, which differs from another one only at its end. */
const longKey = end => `${'k'.repeat(1023)}${end}`;

describe('what a person reads', () => {
  test('is where each leads, its real host first, who may open it, and everything else that is set', async () => {
    const wifi = 'WIFI:T:WPA;S:Invented;P:' + SECRET + ';;';
    const foreign = { words: ['some_word'], mode: 'odd' };
    const secrets = { password: SECRET, identity: `${SECRET}-1`, anonymousIdentity: `${SECRET}-2` };
    const records = {
      // Fields that this Bifrost does not have decide nothing, and are shown
      [A]: page('/a', foreign),
      [B]: page('/b', { bucket: 'bifrost-backups', forceDownload: true }),
      [C]: link('/c', 'https://www.example.org@evil.example/x?y=1', { enabled: false }),
      [D]: link('/d', 'https://example.com', {
        type: 'proxy',
        hostHeader: 'other.example',
        preserveQuery: true,
        preservePath: false,
        previewTitle: 'A  title',
        galleryTitle: 'In the gallery',
        comments: 'x'.repeat(LIMIT + 100),
      }),
      [`${HOST}:/more`]: link('/more', 'https://example.com', {
        bucket: 'for_nothing',
        id: 7,
      }),
      [QR]: code('office-wifi', 'wifi', {
        ssid: 'Invented network',
        auth: 'WPA2-EAP',
        eapMethod: 'PEAP',
        ...secrets,
      }),
      [`qr:${HOST}:url`]: {
        ...code('url', 'url', { url: 'https://example.com/code' }),
        linkedRoute: { domain: HOST, path: '/linked' },
        description: 'For the door',
      },
      [`qr:${HOST}:hidden`]: code('hidden', 'url', { url: wifi }),
      [`qr:${HOST}:words`]: {
        ...code('words', 'text', { text: `  ${wifi.replace('WIFI', 'wiFi')}` }),
        description: ` ${wifi.toLowerCase().replace(SECRET, SECRET)}`,
      },
      [`qr:${HOST}:card`]: code('card', 'vcard', {
        name: 'Invented Person',
        phones: [{ number: '+100', type: 'work' }],
      }),
    };
    const { review, output } = await planned(new FakeKV(), records, {
      target: 'production',
    });
    assert.match(output, /^To add: 9$/m, review);
    const has = (key, ...parts) => {
      const said = item(review, key);
      for (const part of parts) assert.ok(said?.includes(part), `${key}: ${part}\n${said}`);
    };
    has(A, 'file "invented/file.html", bucket "files" |');
    has(A, 'words.0 "some_word"', 'mode "odd"', 'statusCode 302', `createdAt ${START - 90 * DAY}`);
    has(B, 'Bifrost serves no files from this bucket');
    assert.ok(review.split('NEVER WRITTEN')[1].includes(`"${B}"`));
    has(C, 'redirect, host "evil.example", in full: "https://www.example.org@evil.example/x?y=1"');
    has(C, '| SWITCHED OFF |');
    has(D, 'proxy, host "example.com"', 'hostHeader "other.example"', 'preserveQuery true');
    has(
      D,
      'preservePath false',
      'previewTitle "A\\u{20}\\u{20}title"',
      'galleryTitle "In the gallery"',
    );
    has(D, `comments "${'x'.repeat(LIMIT)}" and 100 more characters`);
    has(`${HOST}:/more`, 'id 7');
    has(QR, 'QR code (wifi), network "Invented network"', 'payload.eapMethod "PEAP"');
    has(
      QR,
      'payload.password not shown, a Wi-Fi secret',
      'payload.identity not shown',
      'payload.anonymousIdentity not shown',
    );
    has(`qr:${HOST}:url`, 'QR code (url), host "example.com"', 'description "For the door"');
    has(`qr:${HOST}:url`, `linkedRoute.domain "${HOST}"`, 'linkedRoute.path "/linked"');
    has(`qr:${HOST}:hidden`, 'Wi-Fi settings, not shown');
    has(`qr:${HOST}:words`, 'Wi-Fi settings, not shown', 'description not shown');
    has(
      `qr:${HOST}:card`,
      'a contact card',
      'payload.name "Invented Person"',
      'payload.phones.0.number "+100"',
    );
    assert.doesNotMatch(review, new RegExp(SECRET));
  });

  test('shows every web address, also one with wifi: in it', async () => {
    const [hash, query] = ['https://evil.example/login#wifi:', 'https://evil.example/?next=wifi:x'];
    const records = {
      [A]: link('/a', hash, { type: 'proxy', hostHeader: 'wifi:host', comments: hash }),
      [B]: link('/b', query),
      [`qr:${HOST}:url`]: {
        ...code('url', 'url', { url: hash }),
        linkedRoute: { domain: HOST, path: '/wifi:path' },
      },
      [`qr:${HOST}:spaces`]: code('spaces', 'text', {
        text: `\n wiFi:S:x;P:${SECRET};;`,
      }),
    };
    const { review } = await planned(new FakeKV(), records);
    for (const [key, ...parts] of [
      [A, inFull(hash), 'hostHeader "wifi:host"', `comments "${hash}"`],
      [B, inFull(query)],
      [`qr:${HOST}:url`, inFull(hash), 'linkedRoute.path "/wifi:path"'],
      [`qr:${HOST}:spaces`, 'Wi-Fi settings, not shown'],
    ])
      for (const part of parts) assert.ok(item(review, key).includes(part), `${part}\n${review}`);
    assert.doesNotMatch(review, new RegExp(SECRET));
    // What is in the store can be anything
    const url = records[`qr:${HOST}:url`];
    const odd = { ...url, linkedRoute: { ...url.linkedRoute, path: 'wifi:odd' } };
    const kv = new FakeKV({ [`qr:${HOST}:url`]: odd });
    assert.match(
      (await planned(kv, records)).review,
      /linkedRoute\.path: in the store "wifi:odd", in the backup "\/wifi:path"/,
    );
  });

  test('names both targets of what differs, what only the store has, and what is never written', async () => {
    const long = `${HOST}:/${'é'.repeat(250)}`;
    // The dashboard would delete /offers, /a/b, /a b and /p instead
    const otherForms = ['/Offers', '/offers/', '/a//b', '/a%20b', '/p?x'];
    // Not taken by the API, and a wildcard that no visitor reaches
    otherForms.push('/100%', '/a%zz', '/1/2/3/4/5/6/7/8/9/*');
    const records = {
      ...BACKUP,
      // Neither a link nor a QR code: what something else could keep there, and health
      'other:0123': { id: '0123', domain: HOST },
      'backup:verified-archive': { rules: 2, archives: [] },
      'ratelimit:192.0.2.1': { count: 1 },
      [`${UNSERVED}:/x`]: link('/x'),
      [`${HOST}:/damaged`]: { path: '/damaged' },
      [`qr:${HOST}:one`]: code('two', 'text', { text: 'x' }),
      [`qr:${HOST}:other`]: code('other', 'text', { text: 'x' }, UNSERVED),
      'qr:': 1,
      'qr:nothing': code('nothing', 'text', { text: 'x' }),
      [`${HOST}:/line\nbreak`]: link('/line\nbreak'),
      [`${HOST}:/half\ud800`]: link('/half\ud800'),
      [long]: link(long.split(':')[1]),
      ...Object.fromEntries(otherForms.map(path => [`${HOST}:${path}`, link(path)])),
      [`qr:${HOST}:Door`]: code('Door', 'text', { text: 'x' }),
      [`qr:${HOST}:abc:def`]: code('abc:def', 'text', { text: 'x' }),
      nonsense: 1,
    };
    const kv = new FakeKV({
      [A]: BACKUP[A],
      [B]: { ...NEW_B, comments: 'mine' },
      [D]: link('/d'),
      'backup:other': 1,
    });
    const plan = await planned(kv, records, { target: 'production' });
    const differs = item(plan.review, B);
    assert.ok(
      differs.endsWith(
        '| target: in the store "https://example.com/new", in the backup "https://example.com/b" | comments: in the store "mine", in the backup nothing',
      ),
      differs,
    );
    assert.ok(item(plan.review, D));
    const only = plan.review.split('ONLY IN THE STORE, left as they are\n')[1];
    assert.deepEqual(
      only
        .trim()
        .split(/\n+/)
        .map(line => line.replace(/^\d\. /, ''))
        .toSorted(),
      ['"backup:other"', `"${D}"`].toSorted(),
    );
    assert.match(plan.output, /never written: 23$/m);
    const never = (key, why) =>
      assert.ok(item(plan.review, key)?.includes(why), `${key}\n${plan.review}`);
    never('a counter of the rate limit', '');
    never(`${UNSERVED}:/x`, 'its domain is not in SUPPORTED_DOMAINS of this checkout');
    for (const key of [
      'other:0123',
      'backup:verified-archive',
      `${HOST}:/damaged`,
      `qr:${HOST}:one`,
      `qr:${HOST}:other`,
      'qr:',
      'qr:nothing',
      'nonsense',
    ])
      never(
        key,
        'Bifrost cannot read it, or it is a QR code whose record names another address than its key',
      );
    never(`${HOST}:/line\\u{a}break`, 'Bifrost stores no address in this form today');
    never(`${HOST}:/half\\u{d800}`, 'Bifrost stores no address in this form today');
    never(long, 'too long');
    for (const key of [
      ...otherForms.map(path => `${HOST}:${path}`),
      `qr:${HOST}:Door`,
      `qr:${HOST}:abc:def`,
    ])
      never(key, 'Bifrost stores no address in this form today');
    assert.doesNotMatch(plan.review, /192\.0/);
    assert.equal((await write(kv, plan, 'production')).exit, 0);
    assert.deepEqual(Object.keys(kv.all()), [...Object.keys(repaired), 'backup:other'].toSorted());
  });

  // The numbers of the guide: each record is in one place, whatever it is
  test('counts every record of the backup and of the store once', async () => {
    const both = { [`${HOST}:/both`]: link('/both') };
    const records = {
      ...BACKUP,
      ...both,
      [`${HOST}:/other`]: link('/other'),
      [`${UNSERVED}:/x`]: link('/x'),
      'ratelimit:x': 1,
      nonsense: 1,
    };
    const kv = new FakeKV({
      [A]: BACKUP[A],
      [B]: NEW_B,
      [D]: link('/d'),
      ...both,
      [`${HOST}:/other`]: link('/other', 'https://example.com/changed'),
      nonsense: 2,
    });
    const { output, review } = await planned(kv, records, { target: 'production' });
    const count = name => Number(output.match(new RegExp(`^${name}: (\\d+)$`, 'm'))[1]);
    const [add, same, differs, never, only] = [
      'To add',
      'The same in both',
      'Different, left as they are',
      'In the backup and never written',
      'Only in the store, left as they are',
    ].map(count);
    assert.deepEqual([add, same, differs, never, only], [2, 2, 3, 2, 1], review);
    assert.equal(add + same + differs + never, Object.keys(records).length);
    assert.equal(same + differs + only, Object.keys(kv.all()).length);
  });

  test('shows no Wi-Fi secret and no empty item where two records differ', async () => {
    const wifi = (password, rest) => ({
      ...BACKUP[QR],
      payload: { ssid: 'Invented network', auth: 'WPA', password },
      ...rest,
    });
    const kv = new FakeKV({ [QR]: wifi(`${SECRET}-old`), [A]: { ...link('/a'), tags: [] } });
    const { review } = await planned(kv, { [QR]: wifi(SECRET, { tags: ['x'] }), [A]: link('/a') });
    const secret = 'not shown, a Wi-Fi secret';
    assert.ok(
      item(review, QR).endsWith(
        `payload.password: in the store ${secret}, in the backup ${secret} | tags.0: in the store nothing, in the backup "x"`,
      ),
      review,
    );
    assert.ok(
      item(review, A).endsWith('| tags: in the store an empty list, in the backup nothing'),
      review,
    );
    assert.doesNotMatch(review, new RegExp(SECRET));
  });

  test('says that two records differ only in their form, and tells empty lists and objects apart', async () => {
    const kv = new FakeKV({ [B]: { ...link('/b'), tags: [] } });
    kv.set(A, text(link('/a')).replace('302', '-0'));
    const { review } = await planned(kv, {
      [A]: link('/a', undefined, { statusCode: 0 }),
      [B]: { ...link('/b'), tags: {} },
      [C]: { ...link('/c'), tags: [], more: { inside: {} } },
    });
    assert.ok(item(review, A).endsWith('| only in the form of the record'), review);
    assert.ok(
      item(review, B).endsWith('| tags: in the store an empty list, in the backup an empty object'),
      review,
    );
    assert.ok(
      item(review, C).endsWith('; tags an empty list; more.inside an empty object'),
      review,
    );
  });

  test('names each field that it has not shown already, also one of another kind of record', async () => {
    const { review } = await planned(new FakeKV(), {
      [A]: link('/a', undefined, { bucket: 'files' }),
      [B]: page('/b'),
      [`qr:${HOST}:both`]: code('both', 'url', { url: 'https://example.com/', text: 'Other' }),
      [`qr:${HOST}:text`]: code('text', 'text', { text: 'Shown', ssid: 'Net' }),
      [QR]: { ...BACKUP[QR], payload: { ...BACKUP[QR].payload, url: 'https://example.com/u' } },
    });
    for (const [key, part, isThere] of [
      [A, '; bucket "files"', true],
      [B, '; bucket "files"', false],
      [`qr:${HOST}:both`, 'payload.text "Other"', true],
      [`qr:${HOST}:both`, 'payload.url', false],
      [`qr:${HOST}:text`, 'payload.ssid "Net"', true],
      [`qr:${HOST}:text`, 'payload.text', false],
      [QR, 'payload.url "https://example.com/u"', true],
      [QR, 'payload.ssid', false],
    ])
      assert.equal(item(review, key).includes(part), isThere, `${key} ${part}\n${review}`);
  });

  test('says of two long texts that differ late where they differ, and names what is no JSON', async () => {
    const long = end => link('/a', undefined, { comments: 'x'.repeat(LIMIT) + end });
    const kv = new FakeKV({ [A]: long('1') });
    kv.set(B, '{ broken');
    kv.set(C, JSON.stringify({ ...link('/c'), 'na\u202eme': 'x'.repeat(LIMIT - 1) }));
    const { review } = await planned(kv, {
      [A]: long('2'),
      [B]: link('/b'),
      [C]: { ...link('/c'), 'na\u202eme': `${'x'.repeat(LIMIT - 2)}y` },
    });
    const late = `(they differ after character ${LIMIT})`;
    assert.ok(item(review, A).endsWith(late), review);
    assert.ok(
      item(review, B).endsWith('| what is in the store is not JSON: Bifrost cannot read it'),
    );
    assert.ok(item(review, C).includes('| "na\\u{202e}me": in the store "xx'), review);
    assert.ok(!item(review, C).includes(late));
    assert.doesNotMatch(review, /\u202e/);
  });

  test('tells a field with a dot in its name from one inside another', async () => {
    const [mine, theirs] = ['https://example.com/mine', 'https://example.com/theirs'];
    const key = `qr:${HOST}:url`;
    const { review, output } = await planned(new FakeKV({ [key]: dotted(mine, theirs) }), {
      [key]: dotted(theirs, theirs),
      [A]: { ...link('/a'), 'password.x': 1, 'x.password': SECRET },
    });
    assert.match(output, /^Different, left as they are: 1$/m);
    assert.ok(
      item(review, key).endsWith(
        `| payload.url: in the store "${mine}", in the backup "${theirs}"`,
      ),
      review,
    );
    // The other one of two that have the same dots
    const swapped = await planned(new FakeKV({ [key]: dotted(mine, theirs) }), {
      [key]: dotted(theirs, mine),
      [A]: link('/a'),
    });
    assert.match(
      item(swapped.review, key),
      /\| payload\.url: in the store "[^"]+mine", in the backup "[^"]+theirs" \| payload\\u\{5c\}\.url: in the store "[^"]+theirs", in the backup "[^"]+mine"$/,
    );
    const added = await planned(new FakeKV(), { [key]: dotted(mine, theirs), [A]: link('/a') });
    assert.ok(item(added.review, key).includes(`payload\\u{5c}.url "${theirs}"`), added.review);
    assert.doesNotMatch(review, new RegExp(SECRET));
  });

  test('names a link and a QR code that end by themselves, also when they are the same', async () => {
    const kv = new FakeKV({ [A]: BACKUP[A], [B]: NEW_B, [D]: link('/d'), [QR]: BACKUP[QR] });
    const end = Date.parse('2027-01-01T00:00:00Z') / 1000;
    kv.ends = { [A]: end, [B]: end, [D]: end, [QR]: 'never\u202e' };
    const { output, review } = await planned(kv, BACKUP);
    for (const line of [
      'To add: 1',
      'The same in both: 0',
      'Different, left as they are: 3',
      'Only in the store, left as they are: 1',
    ])
      assert.ok(output.split('\n').includes(line), output);
    const says =
      '| ENDS BY ITSELF at 2027-01-01T00:00:00.000Z: Cloudflare then removes it. Bifrost gives nothing an end';
    assert.ok(item(review, A).endsWith(`"${A}" ${says}`), review);
    assert.ok(item(review, B).includes('| target: in the store "https://example.com/new"'));
    assert.ok(item(review, B).endsWith(says));
    assert.ok(item(review, D).includes(`"${D}" ${says}`), review);
    assert.match(item(review, QR), /\| ENDS BY ITSELF at "never\\u\{202e\}":/);
  });

  test('cuts no field that decides something, and names the bucket that the Worker uses', async () => {
    const { review } = await planned(
      new FakeKV({ [B]: page('/b', { previewImageKey: longKey('1') }) }),
      {
        [A]: page('/a', { bucket: null, previewImageKey: longKey('1') }),
        [B]: page('/b', { previewImageKey: longKey('2') }),
        [C]: link('/c', `https://example.com/${'t'.repeat(LIMIT - 20)}`),
      },
    );
    assert.ok(item(review, A).includes(`previewImageKey "${longKey('1')}"`), review);
    assert.ok(item(review, A).includes('bucket "files"'), review);
    const longest = target => `https://example.com/${target.repeat(LIMIT - 20)}`;
    assert.equal(longest('t').length, LIMIT);
    assert.ok(item(review, C).includes(`in full: "${longest('t')}"`), review);
    const other = await planned(new FakeKV({ [C]: link('/c', longest('u')) }), {
      [C]: link('/c', longest('t')),
    });
    assert.ok(
      item(other.review, C).includes(
        `target: in the store "${longest('u')}", in the backup "${longest('t')}"`,
      ),
    );
    assert.ok(
      item(review, B).endsWith(
        `previewImageKey: in the store "${longKey('1')}", in the backup "${longKey('2')}"`,
      ),
    );
  });

  test('shows no name of a field that could be taken for a line or a field of the tool', async () => {
    const odd = 'x; open to: nobody';
    const { review } = await planned(new FakeKV({ [B]: { ...link('/b'), [odd]: 1, plain_1: 1 } }), {
      [A]: { ...link('/a'), [odd]: 1, '': 2, 'a b': { c: 3 }, plain_1: 4 },
      [B]: link('/b'),
    });
    for (const part of [`; "${odd}" 1`, '; "" 2', '; "a b.c" 3', '; plain_1 4'])
      assert.ok(item(review, A).includes(part), `${part}\n${review}`);
    assert.ok(item(review, B).includes(`| "${odd}": in the store 1, in the backup nothing`));
    assert.ok(item(review, B).includes('| plain_1: in the store 1'));
  });

  test('hides a text that begins with WIFI: only in QR codes', async () => {
    const wifi = `WIFI:S:x;P:${SECRET};;`;
    const texts = { previewTitle: 'WIFI: in the lobby', previewDescription: 'wifi:free' };
    const { review } = await planned(new FakeKV({ [B]: { ...link('/b'), ...texts } }), {
      [A]: { ...page('/a', { target: 'wifi.pdf' }), ...texts },
      [B]: link('/b'),
      [QR]: { ...BACKUP[QR], description: wifi },
    });
    for (const part of ['file "wifi.pdf"', 'previewTitle "WIFI: in the lobby"', '"wifi:free"'])
      assert.ok(item(review, A).includes(part), `${part}\n${review}`);
    assert.ok(item(review, B).includes('previewTitle: in the store "WIFI: in the lobby"'), review);
    assert.ok(item(review, QR).includes('description not shown, a Wi-Fi secret'), review);
    assert.doesNotMatch(review, new RegExp(SECRET));
  });

  test('names a record that is nested too deep, and goes on', async () => {
    const kv = new FakeKV({ [A]: BACKUP[A], [B]: BACKUP[B] });
    kv.set(B, text(BACKUP[B]).replace('{', `{"deep":${nested(20_000)},`));
    const { output, review } = await planned(kv, {
      [A]: { ...BACKUP[A], deep: DEEP },
      [B]: BACKUP[B],
      [C]: { ...BACKUP[C], deep: DEEP },
      [QR]: BACKUP[QR],
    });
    for (const line of [
      'To add: 1',
      'The same in both: 0',
      'Different, left as they are: 2',
      'In the backup and never written: 1',
    ])
      assert.ok(output.split('\n').includes(line), output);
    const why = '| it is nested more than 100 levels deep';
    for (const key of [A, B, C]) assert.ok(item(review, key).includes(why), `${key}\n${review}`);
    assert.ok(review.split('NEVER WRITTEN')[1].includes(`"${C}"`));
  });

  test('says how many records the archive left out, also at the end of a write', async () => {
    const left = /^Left out of the archive that night/m;
    for (const [change, ...lines] of [
      [{ skippedNotJson: 2 }, '2 not JSON'],
      [{ skippedLargeNumber: 1 }, '1 with a number too large to keep'],
      [{ skippedLargeNumber: undefined }, 'its manifest does not say'],
      [{ skippedOverLineLimit: 4 }, '4 longer than 1 MiB'],
      [
        { skippedNotJson: 1, skippedLargeNumber: undefined },
        '1 not JSON',
        'its manifest does not say',
      ],
    ]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP, { how: changed(change) });
      const written = await write(kv, plan);
      assert.equal(written.exit, 0, written.output);
      for (const said of [plan.output, plan.review, written.output]) {
        assert.match(said, left);
        for (const line of lines) assert.ok(said.includes(line), said);
      }
    }
    const kv = damaged();
    const whole = await planned(kv, BACKUP);
    for (const said of [whole.output, whole.review, (await write(kv, whole)).output])
      assert.doesNotMatch(said, left);
  });

  test('names the real host of a website that a contact card has without https://', async () => {
    for (const [url, host] of [
      ['www.example.org@evil.example/x', 'evil.example'],
      ['//evil.example', 'evil.example'],
      ['http://evil.example/', 'evil.example'],
    ]) {
      const card = code('card', 'vcard', { displayName: 'Invented Person', url });
      const { review } = await planned(new FakeKV(), {
        [A]: link('/a'),
        [`qr:${HOST}:card`]: card,
      });
      assert.ok(
        item(review, `qr:${HOST}:card`).includes(
          `QR code (vcard), host "${host}", in full: "${url}"`,
        ),
        review,
      );
    }
  });

  test('lets no name in a contact card pass for its website', async () => {
    for (const end of ['\u2028', '\u2029', '\r', '\n']) {
      const displayName = `x${end}URL:https://good.example/`;
      const card = code('card', 'vcard', { displayName, url: 'evil.example' });
      const key = `qr:${HOST}:card`;
      const { review } = await planned(new FakeKV(), { [A]: BACKUP[A], [key]: card });
      assert.ok(item(review, key).includes('host "evil.example", in full:'), review);
    }
  });

  test('never writes what Bifrost refuses today and would not serve, with the words of the rule', async () => {
    const records = {
      [A]: BACKUP[A],
      [`${HOST}:/ftp`]: link('/ftp', 'ftp://example.com/'),
      [`${HOST}:/no-address`]: link('/no-address', 'example.com'),
      [`${HOST}:/no-bucket`]: link('/no-bucket', 'x.pdf', {
        type: 'r2',
        bucket: 'x\nforged',
      }),
      [`${HOST}:/no-name`]: link('/no-name', '/report.pdf', { type: 'r2', bucket: 'files' }),
      [`${HOST}:/proxy`]: link('/proxy', 'http://127.0.0.1/', { type: 'proxy' }),
    };
    const reasons = {
      [`${HOST}:/ftp`]: REDIRECT_TARGET_MESSAGE.slice(0, 30),
      [`${HOST}:/no-address`]: REDIRECT_TARGET_MESSAGE.slice(0, 30),
      [`${HOST}:/no-bucket`]: 'Bifrost serves no files from this bucket',
      [`${HOST}:/no-name`]: 'Bifrost serves no file with a name like this',
      [`${HOST}:/proxy`]: 'Cannot proxy to a private or internal address',
    };
    const { output, review } = await planned(new FakeKV(), records, { target: 'production' });
    assert.match(output, /^To add: 1$/m, review);
    const never = review.split('NEVER WRITTEN')[1];
    for (const [key, reason] of Object.entries(reasons)) {
      assert.ok(never.includes(`"${key}"`), key);
      assert.ok(item(review, key).includes(`| ${reason}`), `${reason}\n${item(review, key)}`);
    }
    assert.doesNotMatch(review, /^forged/m);
  });

  test('adds a link that the API would take, although its address has characters that nobody sees', async () => {
    const [emoji, turned, blank] = ['/sale-\u2764\ufe0f', '/turned\u202e', '/blank\u2800'];
    const records = Object.fromEntries(
      [emoji, turned, blank, '/a'].map(path => [`${HOST}:${path}`, link(path)]),
    );
    const kv = new FakeKV();
    const plan = await planned(kv, records);
    assert.match(plan.output, /^To add: 4$/m, plan.review);
    const says =
      '| ATTENTION: its address has characters that cannot be seen, or could mislead, written out above';
    for (const key of ['/sale-\u2764\\u{fe0f}', '/turned\\u{202e}', '/blank\\u{2800}'].map(
      path => `${HOST}:${path}`,
    ))
      assert.ok(item(plan.review, key)?.endsWith(says), plan.review);
    assert.doesNotMatch(item(plan.review, A), /ATTENTION/);
    assert.equal((await write(kv, plan)).exit, 0);
    assert.deepEqual(Object.keys(kv.all()), Object.keys(records).toSorted());
  });

  test('says of a link when Bifrost answers its exact address itself', async () => {
    const own = ['/health', '/api', '/api/*', '/.well-known/security.txt', '/package.json'];
    const others = ['/healthy', '/apis', '/.well-known/other', '/*'];
    const { review } = await planned(
      new FakeKV(),
      Object.fromEntries([...own, ...others].map(path => [`${HOST}:${path}`, link(path)])),
    );
    for (const path of [...own, ...others])
      assert.equal(
        item(review, `${HOST}:${path}`).endsWith(
          '| ATTENTION: Bifrost answers this exact address itself: the link opens only under another spelling, if at all',
        ),
        own.includes(path),
        `${path}\n${review}`,
      );
  });

  test('says of a linked QR code where its picture leads while the link is there', async () => {
    const url = { url: 'https://example.com/code' };
    const { review } = await planned(new FakeKV(), {
      [`qr:${HOST}:linked`]: {
        ...code('linked', 'url', url),
        // The picture has the address as Bifrost brings it into its form
        linkedRoute: { domain: HOST, path: '/Linked/' },
      },
      // And in it what a browser would change is encoded
      [`qr:${HOST}:unusual`]: {
        ...code('unusual', 'url', url),
        linkedRoute: { domain: HOST, path: '/sale\\new ' },
      },
      [`qr:${HOST}:plain`]: code('plain', 'url', url),
    });
    for (const [id, path] of [
      ['linked', '/linked'],
      ['unusual', '/sale%5Cnew%20'],
    ])
      assert.ok(
        item(review, `qr:${HOST}:${id}`).includes(
          `in full: "https://example.com/code" | while its link is there, the picture leads to "https://${HOST}${path}" instead |`,
        ),
        review,
      );
    assert.doesNotMatch(item(review, `qr:${HOST}:plain`), /while its link/);
  });

  test('adds a link whose record names another address, since Bifrost goes by the key', async () => {
    const records = {
      [A]: link('/elsewhere'),
      [B]: link('/b', undefined, { domain: UNSERVED }),
      // As the Worker does, the rules look at the path of the key
      [`${HOST}:/x/*`]: page('/y', { previewTitle: 'Title' }),
      [C]: link('/c', undefined, { domain: HOST }),
      // Not even a text
      [`${HOST}:/odd-domain`]: link('/odd-domain', undefined, { domain: { a: 5 } }),
    };
    const kv = new FakeKV();
    const plan = await planned(kv, records);
    assert.match(plan.output, /^To add: 5$/m, plan.review);
    const says = '| ATTENTION: its record names another address. Bifrost goes by the one above |';
    for (const [key, field] of [
      [A, 'path "/elsewhere"'],
      [B, `domain "${UNSERVED}"`],
      [`${HOST}:/x/*`, 'path "/y"'],
      [`${HOST}:/odd-domain`, 'domain.a 5'],
    ])
      for (const part of [says, field])
        assert.ok(item(plan.review, key).includes(part), `${part}\n${plan.review}`);
    assert.ok(item(plan.review, `${HOST}:/x/*`).includes('would not take this as a new one'));
    assert.doesNotMatch(item(plan.review, C), /ATTENTION|domain/);
    assert.equal((await write(kv, plan)).exit, 0);
    assert.equal(kv.all()[A], text(records[A]));
  });

  test('adds what works although a rule of today refuses a new one, and says so', async () => {
    const url = { url: 'https://example.com/code' };
    const records = {
      [A]: BACKUP[A],
      [`${HOST}:/preview`]: link('/preview', undefined, { previewTitle: 'Old' }),
      [`${HOST}:/listed`]: link('/listed', undefined, { showInGallery: true }),
      [`qr:${HOST}:from-route`]: code('from-route', 'url', url),
      [`qr:${HOST}:elsewhere`]: {
        ...code('elsewhere', 'url', url),
        linkedRoute: { domain: UNSERVED, path: '/x' },
      },
    };
    const { output, review } = await planned(new FakeKV(), records, { target: 'production' });
    const count = Object.keys(records).length;
    assert.match(output, new RegExp(`^To add: ${count}$`, 'm'), review);
    const says = '| ATTENTION: Bifrost would not take this as a new one today: ';
    for (const [key, reason] of [
      [`${HOST}:/preview`, PREVIEW_R2_ONLY_ERROR],
      [`${HOST}:/listed`, ''],
      [`qr:${HOST}:from-route`, 'QR id is reserved: from-route'],
      [`qr:${HOST}:elsewhere`, 'linkedRoute.domain must match the QR domain (' + HOST + ')'],
    ])
      assert.ok(item(review, key).includes(says + reason), `${key}\n${item(review, key)}`);
    assert.doesNotMatch(item(review, A), /ATTENTION/);
  });

  test('has nothing in it that a person would not see', async () => {
    for (const [given, said] of [
      ['a\nb\r\t\u0000', 'a\\u{a}b\\u{d}\\u{9}\\u{0}'],
      ['\u202eabc\u2066\u200b\ufeff', '\\u{202e}abc\\u{2066}\\u{200b}\\u{feff}'],
      ['\u2028\u00a0\u3164\u2800\ud800', '\\u{2028}\\u{a0}\\u{3164}\\u{2800}\\u{d800}'],
      ['\\u{a}', '\\u{5c}u{a}'],
      ['a  b   c d ', 'a\\u{20}\\u{20}b\\u{20}\\u{20}\\u{20}c d '],
      ['e\u0301 "x"', 'e\\u{301} \\u{22}x\\u{22}'],
      ['Grüße, 你好 / ok', 'Grüße, 你好 / ok'],
    ])
      assert.equal(shown(given), `"${said}"`);
    const target = 'https://example.com/\n\n2. forged\u202e';
    const word = 'word\nforged';
    const records = {
      [A]: link('/a', target),
      [B]: page('/b', { words: [word], more: word }),
    };
    const kv = new FakeKV({ [C]: link('/c'), [`${HOST}:/x\nforged`]: 1 });
    const { review } = await planned(kv, records);
    assert.equal(review.match(/\\u\{a\}/g).length, 5, review);
    assert.doesNotMatch(review, /^\s*(2\. )?forged/m);
    // Every place that shows a text of a record
    const bad = 'x\u202ey';
    const everywhere = await planned(new FakeKV(), {
      [A]: page('/a', { target: bad, [`na${bad}me`]: bad }),
      [B]: page('/b', { bucket: bad }),
      [QR]: code('office-wifi', 'wifi', { ssid: bad, auth: 'WPA', password: SECRET }),
      [`qr:${HOST}:card`]: code('card', 'vcard', { name: bad }),
    });
    const said = 'x\\u{202e}y';
    for (const part of [
      `file "${said}", bucket "files"`,
      'Bifrost serves no files from this bucket',
      `"na${said}me" "${said}"`,
      `network "${said}"`,
      `payload.name "${said}"`,
    ])
      assert.ok(everywhere.review.includes(part), `${part}\n${everywhere.review}`);
    assert.doesNotMatch(everywhere.review, /\u202e/);
    assert.doesNotMatch(review, /\u202e/);
  });
});

/** What a stop says of six records, of which four were reached. */
const stopReport = (first, noAnswer, refused, putOff = '0') => [
  first,
  'Sent and answered: 1 (in review.txt: 4)',
  'There already, the same: 1 (in review.txt: 2)',
  'Left alone, because something else is there: 1 (in review.txt: 3)',
  `Sent without an answer, so nobody knows: ${noAnswer}`,
  `Refused by Cloudflare: ${refused}`,
  `Tried, and put off by Cloudflare: ${putOff}`,
  'Not reached: 2',
  'NOT complete, and none of them is confirmed. Wait ten minutes, then make a new plan',
];

/** Changes a plan, and its checksum with it. */
async function rewrite({ folder }, change) {
  const file = join(folder, 'plan.json');
  const plan = text({ ...JSON.parse(await readFile(file, 'utf8')), ...change });
  await writeFile(file, plan);
  await writeFile(join(folder, 'plan.sha256'), createHash('sha256').update(plan).digest('hex'));
}

describe('write', () => {
  test('adds what is missing and touches nothing else; a plan is used once', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const written = await write(kv, plan);
    assert.equal(written.exit, 0, written.output);
    assert.match(written.output, /^There now, as in the backup: 2$/m);
    assert.match(written.last, /^Complete for this plan\. Nobody may edit for ten more minutes$/);
    assert.deepEqual([kv.all(), kv.puts().length], [repaired, 2]);
    const count = kv.requests.length;
    assert.deepEqual(await write(kv, plan), {
      exit: 2,
      output: 'This plan was used already: make a new one for what is still missing',
      last: 'This plan was used already: make a new one for what is still missing',
    });
    assert.equal(kv.requests.length, count);
    assert.match((await planned(kv, BACKUP)).output, /^To add: 0$/m);
  });

  test('a second run of the same plan at the same moment writes nothing', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    let other;
    // The other one runs while this one has read the plan and asks for the store's name
    kv.before = async () => {
      kv.before = () => {};
      other = await write(kv, plan);
    };
    const mine = await write(kv, plan);
    assert.equal(other.exit, 0, other.output);
    assert.deepEqual(
      [mine.exit, mine.output],
      [2, 'This plan is in use by another run: this one wrote nothing'],
    );
    assert.deepEqual([kv.all(), kv.puts().length], [repaired, 2]);
  });

  test('another spelling of a record is the same record', async () => {
    const kv = new FakeKV();
    kv.set(A, JSON.stringify(BACKUP[A], null, 2), 0);
    const plan = await planned(kv, {
      [A]: BACKUP[A],
      [B]: { ...BACKUP[B], comments: 'é "\n" \u2028 \ud800' },
    });
    assert.match(plan.output, /^The same in both: 1$/m);
    kv.set(B, JSON.stringify({ ...BACKUP[B], comments: 'é "\n" \u2028 \ud800' }, null, 1));
    assert.equal((await write(kv, plan)).exit, 0);
    assert.equal(kv.puts().length, 0);
  });

  test('refuses another store, a changed or unfinished plan, and one that is too old', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const elsewhere = 'The plan is for another store or another account';
    assert.equal((await write(kv, plan, 'production')).output, elsewhere);
    const start = (env, config = CONFIG) =>
      run(['write', plan.folder, 'development', '--yes'], env, config, {
        ...kv,
        now: () => kv.now,
        print() {},
      });
    for (const env of [{ ...ENV, CLOUDFLARE_ACCOUNT_ID: 'f'.repeat(32) }])
      await assert.rejects(start(env), { message: elsewhere });
    const moved = await configOf(settings({ development: 'e'.repeat(32) }));
    await assert.rejects(start(ENV, moved), { message: elsewhere });

    for (const [name, spoil] of [
      ['plan.json', whole => whole.replace('/c', '/x')],
      ['review.txt', whole => whole.replace('/c', '/x')],
      ['plan.sha256', () => 'x'],
    ]) {
      const path = join(plan.folder, name);
      const whole = await readFile(path, 'utf8');
      await writeFile(path, spoil(whole));
      assert.equal(
        (await write(kv, plan)).output,
        'The plan or its review.txt was changed: make a new one',
        name,
      );
      await writeFile(path, whole);
    }
    for (const [now, said] of [
      [START + PLAN_MAX_AGE_MS + 1, 'The plan is older than 2 hours: make a new one'],
      [START - 1, 'The plan has no time, or one that has yet to come: make a new one'],
    ]) {
      kv.now = now;
      assert.equal((await write(kv, plan)).output, said);
    }
    await rm(join(plan.folder, 'plan.sha256'));
    assert.equal((await write(kv, plan)).output, 'This is not the folder of a finished plan');
    assert.deepEqual([kv.puts(), (await readdir(plan.folder)).includes('used')], [[], false]);
  });

  test('sends nothing of a plan that holds more than links and QR codes under their own keys', async () => {
    const good = { key: C, text: text(BACKUP[C]) };
    for (const entries of [
      [good, { key: '.', text: '{}' }],
      [good, { key: '..', text: good.text }],
      [good, { key: 'other:x', text: '{}' }],
      [good, { key: QR, text: '{ broken' }],
      [good, { key: QR, text: text({ ...BACKUP[QR], id: 'other' }) }],
      [{ ...good, text: BACKUP[C] }],
      // Readable, and still nothing that a plan would hold
      ...[
        [UNSERVED, '/x'],
        [HOST, '/Offers'],
        [HOST, '/100%'],
        [HOST, '/half\ud800'],
        [HOST, `/${'é'.repeat(250)}`],
      ].map(([domain, path]) => [good, { key: `${domain}:${path}`, text: text(link(path)) }]),
      [good, { key: C, text: text(BACKUP[C]).replace('{', `{"deep":${nested(20_000)},`) }],
      [null],
      { 0: good },
    ]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      const count = kv.requests.length;
      await rewrite(plan, { entries });
      const refused = await write(kv, plan);
      assert.deepEqual(
        [refused.exit, refused.output],
        [2, 'The plan has something in it that may not be written: make a new one'],
      );
      assert.equal(kv.requests.length, count);
    }
  });

  test('prints nothing of a plan that is not of digits', async () => {
    for (const change of [
      { night: '\u001b[2J' },
      { night: '20261005\n' },
      { night: ['20261005'] },
      { night: undefined },
      { leftOut: { skippedNotJson: '\u001b[2J' } },
      { leftOut: ['\u001b[2J'] },
      { leftOut: undefined },
    ]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      const count = kv.requests.length;
      await rewrite(plan, change);
      const refused = await write(kv, plan);
      assert.deepEqual(
        [refused.exit, refused.output, kv.requests.length],
        [2, 'The plan has something in it that may not be written: make a new one', count],
      );
    }
  });

  test('takes no plan of another version, before it asks Cloudflare anything', async () => {
    for (const change of [
      { format: undefined, leftOut: undefined },
      { format: 0 },
      { format: 2 },
    ]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      await rewrite(plan, change);
      const count = kv.requests.length;
      const refused = await write(kv, plan);
      assert.deepEqual(
        [refused.exit, refused.output],
        [2, 'The plan was made by another version of this tool: make a new one'],
      );
      assert.equal(kv.requests.length, count);
    }
  });

  test('writes wildcard links last, the ones that answer for the most at the very end', async () => {
    const paths = ['/*', '/x/*', '/x/y/*', '/x/y/z', '/z'];
    const records = {
      ...Object.fromEntries(paths.map(path => [`${HOST}:${path}`, link(path)])),
      [A]: BACKUP[A],
      [QR]: BACKUP[QR],
    };
    const kv = new FakeKV();
    const plan = await planned(kv, records);
    for (const [at, path] of paths.entries())
      assert.ok(plan.review.includes(`\n${at + 1}. "${HOST}:${path}"\n`), plan.review);
    const written = await write(kv, plan, 'development', '--except', '4');
    assert.equal(written.exit, 0, written.output);
    const order = kv.puts().map(({ path }) => path.split('/values/')[1]);
    assert.deepEqual(order, [
      `${HOST}:/z`,
      A,
      QR,
      ...['/x/y/*', '/x/*', '/*'].map(path => `${HOST}:${path}`),
    ]);

    // The numbers stay those of the review, and in their order
    const other = new FakeKV();
    const next = await planned(other, records);
    other.fault = ({ method, path }) => (method === 'PUT' && path.endsWith(':/*') ? 400 : 'none');
    const stopped = await write(other, next);
    assert.match(stopped.output, /^Cloudflare refused a request \(HTTP 400\), at record 1 of/m);
    assert.match(stopped.output, /^Sent and answered: 6 \(in review\.txt: 2, 3, 4, 5, 6, 7\)$/m);
  });

  test('takes no plan without a time, or from a time that has yet to come', async () => {
    for (const createdAt of [null, 'x', undefined, START + 10 * 60_000]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      await rewrite(plan, { createdAt });
      const count = kv.requests.length;
      assert.equal(
        (await write(kv, plan)).output,
        'The plan has no time, or one that has yet to come: make a new one',
      );
      assert.equal(kv.requests.length, count);
    }
  });

  test('leaves out what is named by its number, and says so', async () => {
    const records = { [A]: link('/a'), [B]: link('/b'), [C]: link('/c'), [D]: link('/d') };
    const kv = new FakeKV();
    const plan = await planned(kv, records);
    for (const [number, key] of [A, B, C, D].entries())
      assert.ok(plan.review.includes(`\n${number + 1}. "${key}"\n`), plan.review);
    kv.set(D, '1');
    const written = await write(kv, plan, 'development', '--except', '3,1');
    assert.deepEqual(kv.all(), { [B]: text(records[B]), [D]: '1' });
    assert.match(written.output, /^Left out on request: 2$/m);
    assert.match(written.output, /: 2 records to add$/m);
    assert.match(written.output, /^There now, as in the backup: 1$/m);
    // The others keep the numbers that they have in the review
    assert.match(written.output, /something else is there now: 1 \(in review\.txt: 4\)$/m);
    assert.match(written.output, /^Not confirmed.*: 0$/m);
    assert.match(written.last, /^NOT complete, but for the 2 left out on request\. /);

    const again = await planned(kv, records);
    assert.match(again.output, /^To add: 2$/m);
    const complete = await write(kv, again, 'development', '--except', '1');
    assert.deepEqual([complete.exit, Object.keys(kv.all())], [0, [B, C, D]]);
    assert.match(complete.last, /^Complete for this plan, but for the 1 left out on request\. /);
  });

  test('says of a stop what became of each record, and that nothing is confirmed', async () => {
    const records = Object.fromEntries(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(name => [`${HOST}:/${name}`, link(`/${name}`)]),
    );
    // Of six that are asked for: one is there, one is another, one is sent, one breaks off
    const reported = async fault => {
      const kv = new FakeKV();
      const plan = await planned(kv, records);
      kv.set(`${HOST}:/b`, text(records[`${HOST}:/b`]));
      kv.set(`${HOST}:/c`, '1');
      kv.fault = ({ method, path }) => (method === 'PUT' && path.endsWith('/e') ? fault : 'none');
      const stopped = await write(kv, plan, 'development', '--except', '1');
      assert.equal(stopped.exit, 2);
      return stopped.output.split('\n').slice(2);
    };
    assert.deepEqual(
      await reported(400),
      stopReport(
        'Cloudflare refused a request (HTTP 400), at record 5 of review.txt',
        '0',
        '1 (in review.txt: 5)',
      ),
    );
    for (const fault of ['no network', 500])
      assert.deepEqual(
        await reported(fault),
        stopReport(
          'Cloudflare gave no usable answer 4 times, at record 5 of review.txt',
          '1 (in review.txt: 5)',
          '0',
        ),
      );
    // Too many requests: it was tried, and not done
    assert.deepEqual(
      await reported(429),
      stopReport(
        'Cloudflare gave no usable answer 4 times, at record 5 of review.txt',
        '0',
        '0',
        '1 (in review.txt: 5)',
      ),
    );
  });

  test('a refusal after a write without an answer leaves that one open', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    kv.fault = ({ method }) =>
      method === 'PUT' ? (kv.puts().length === 1 ? 'no network' : 400) : 'none';
    const stopped = await write(kv, plan);
    assert.match(
      stopped.output,
      /^Sent without an answer, so nobody knows: 1 \(in review\.txt: 1\)$/m,
    );
    assert.match(stopped.output, /^Refused by Cloudflare: 0$/m);
  });

  test('a write without an answer stays open when something else is there afterwards', async () => {
    for (const isStopped of [true, false]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      kv.fault = ({ method, path }) => {
        if (method !== 'PUT') return 'none';
        if (path.endsWith(QR)) return isStopped ? 400 : 'none';
        kv.set(C, '1');
        return 'no network';
      };
      const { exit, output } = await write(kv, plan);
      assert.deepEqual([exit, kv.all()[C]], [isStopped ? 2 : 1, '1']);
      assert.match(output, /^Left alone, because something else is there( now)?: 0$/m);
      assert.match(
        output,
        isStopped
          ? /^Sent without an answer, so nobody knows: 1 \(in review\.txt: 1\)$/m
          : /was changed: 1 \(in review\.txt: 1\)\nOf these, sent without an answer: 1 \(in review\.txt: 1\)$/m,
      );
    }
  });

  test('what was put off and then refused is refused', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    kv.fault = ({ method }) => (method === 'PUT' ? (kv.puts().length === 1 ? 429 : 400) : 'none');
    const { output } = await write(kv, plan);
    assert.match(output, /^Refused by Cloudflare: 1 \(in review\.txt: 1\)$/m);
    assert.match(output, /^Tried, and put off by Cloudflare: 0$/m);
  });

  test('takes only numbers of the plan, each once; the plan stays unused', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const count = kv.requests.length;
    for (const list of [
      '3',
      '1,1',
      '0',
      '-1',
      '1,',
      ',1',
      '',
      ' ',
      '1 ,2',
      '1.0',
      '1-2',
      'a',
      '01',
      '99999999999999999999',
    ]) {
      const refused = await write(kv, plan, 'development', `--except=${list}`);
      assert.equal(refused.exit, 2, list);
      assert.ok(refused.output.startsWith('Usage:'), list);
    }
    const twice = await write(kv, plan, 'development', '--except', '1', '--except', '2');
    assert.ok(twice.output.startsWith('Usage:'));
    const source = await download(BACKUP);
    const inPlan = await command(
      kv,
      plan.home,
      'plan',
      source,
      'development',
      ...MADE_BY,
      '--except',
      '1',
    );
    assert.ok(inPlan.output.startsWith('Usage:'));

    const nothing = await write(kv, plan, 'development', '--except', '2,1');
    assert.deepEqual(
      [nothing.exit, nothing.output],
      [0, 'Left out on request: 2\nNothing to do: every record of the plan is left out'],
    );
    assert.equal(kv.requests.length, count);
    assert.equal((await write(kv, plan)).exit, 0);
    assert.deepEqual(kv.all(), repaired);
  });

  test('looks at the age of the plan before each record', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    // The computer sleeps after the first one
    kv.before = ({ method }) => {
      if (method === 'PUT') kv.now += PLAN_MAX_AGE_MS;
    };
    const stopped = await write(kv, plan);
    assert.equal(stopped.exit, 2);
    assert.match(
      stopped.output,
      /^The plan is older than 2 hours: make a new one, at record 2 of/m,
    );
    assert.deepEqual([kv.puts().length, kv.all()[QR]], [1, undefined]);
  });

  test('counts the age of the plan also with the clock that nobody sets', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    // An hour is gone before it starts, and more than another one after the first record
    kv.now += 60 * 60_000;
    kv.before = ({ method }) => {
      if (method === 'PUT') kv.elapsed += 60 * 60_000;
    };
    const stopped = await write(kv, plan);
    assert.match(
      stopped.output,
      /^The plan is older than 2 hours: make a new one, at record 2 of/m,
    );
    assert.equal(kv.puts().length, 1);
  });

  test('stops at a record that Cloudflare refuses, and says which one', async () => {
    for (const status of [400, 403, 413]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      kv.fault = ({ method, path }) => (method === 'PUT' && path.endsWith(QR) ? status : 'none');
      const stopped = await write(kv, plan);
      assert.equal(stopped.exit, 2);
      assert.ok(
        stopped.output.includes(
          `\nCloudflare refused a request (HTTP ${status}), at record 2 of review.txt\n`,
        ),
        stopped.output,
      );
      assert.equal(kv.requests.at(-1).method, 'PUT');
      assert.match(plan.review, new RegExp(`^2\\. "${QR}"$`, 'm'));
    }
  });
});

describe('a second writer', () => {
  const MINE = text(link('/mine'));

  test('at any step keeps what he made', async () => {
    const quiet = damaged();
    const first = await planned(quiet, BACKUP);
    const from = quiet.requests.length;
    await write(quiet, first);
    const steps = quiet.requests.slice(from);
    let ran = 0;
    for (const [at, { method }] of steps.entries()) {
      // Between the look at an address and its write KV cannot tell: the next test
      if (method === 'PUT') continue;
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      let isDone = false;
      kv.before = ({ number }) => {
        if (number !== from + at) return;
        for (const key of [C, QR]) kv.set(key, MINE);
        isDone = true;
      };
      const written = await write(kv, plan);
      assert.ok(isDone, `step ${at}`);
      ran += 1;
      assert.deepEqual([kv.all()[C], kv.all()[QR], kv.overwritten], [MINE, MINE, []], `step ${at}`);
      assert.equal(written.exit, 1, `step ${at}`);
      assert.match(written.last, /^NOT complete/);
    }
    assert.ok(ran >= 3, `${ran}`);
  });

  // KV cannot tell him apart from nobody once the write is on its way: the guide says so
  test('is overwritten only at the address whose write is on its way', async () => {
    let ran = 0;
    for (const which of [1, 2]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      let under;
      kv.before = ({ method, path }) => {
        if (method !== 'PUT' || kv.puts().length !== which || under) return;
        under = path.endsWith(QR) ? QR : C;
        for (const key of [C, QR]) if (kv.all()[key] === undefined) kv.set(key, MINE);
        ran += 1;
      };
      await write(kv, plan);
      assert.deepEqual(kv.overwritten, [under]);
      assert.equal(kv.all()[QR], which === 1 ? MINE : text(BACKUP[QR]));
    }
    assert.equal(ran, 2);
  });

  // The address was looked at, and the computer sleeps in the pause before the write
  test('is seen when the computer slept between the look and the write', async () => {
    for (const nap of [LOOK_MAX_AGE_MS + 1, 8 * 60_000]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      const sleep = kv.sleep;
      let looks = 0;
      let naps = 0;
      kv.before = ({ method }) => {
        if (method === 'POST') looks += 1;
      };
      kv.sleep = async ms => {
        await sleep(ms);
        // The pause after the first look, before the first write
        if (looks !== 1 || naps > 0) return;
        naps += 1;
        await sleep(nap);
        kv.set(C, MINE);
      };
      const written = await write(kv, plan);
      assert.equal(naps, 1);
      assert.deepEqual([kv.all()[C], kv.overwritten, written.exit], [MINE, [], 1], `${nap}`);
      assert.deepEqual(kv.all()[QR], text(BACKUP[QR]));
    }
  });

  test('is seen when the clock was set back between the look and the write', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    kv.now += 10 * 60_000;
    const sleep = kv.sleep;
    let isBack = false;
    kv.sleep = async ms => {
      await sleep(ms);
      if (isBack || kv.requests.at(-1).method !== 'POST') return;
      isBack = true;
      // The look was at a time that has yet to come
      kv.now -= 5 * 60_000;
      kv.set(C, MINE);
    };
    const written = await write(kv, plan);
    assert.deepEqual([isBack, kv.all()[C], kv.overwritten, written.exit], [true, MINE, [], 1]);
  });

  test('is seen when the clock was set back while the look was on its way', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    kv.now += 10 * 60_000;
    let isBack = false;
    kv.edit = ({ method }, body) => {
      if (method === 'POST' && !isBack) {
        isBack = true;
        kv.now -= 5 * 60_000;
      }
      return body;
    };
    const pauses = [];
    const sleep = kv.sleep;
    kv.sleep = async ms => {
      if (isBack && kv.puts().length === 0) {
        pauses.push(ms);
        kv.set(C, MINE);
      }
      await sleep(ms);
    };
    const written = await write(kv, plan);
    assert.deepEqual([kv.all()[C], kv.overwritten, written.exit], [MINE, [], 1]);
    // It does not wait until the clock is back where it was
    assert.ok(pauses.length > 0 && Math.max(...pauses) <= 300, `${pauses}`);
  });

  test('is seen when the clock was set back by nearly as much as the pause was long', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const sleep = kv.sleep;
    let isBack = false;
    kv.sleep = async ms => {
      await sleep(ms);
      if (isBack || kv.requests.at(-1).method !== 'POST') return;
      isBack = true;
      await sleep(65_000);
      kv.now -= 60_000;
      kv.set(C, MINE);
    };
    const written = await write(kv, plan);
    assert.deepEqual([isBack, kv.all()[C], kv.overwritten, written.exit], [true, MINE, [], 1]);
  });

  test('is seen when the computer slept while the answer was on its way', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    let naps = 0;
    kv.edit = ({ method }, body) => {
      if (method !== 'POST' || naps > 0) return body;
      naps += 1;
      kv.now += LOOK_MAX_AGE_MS + 1;
      kv.set(C, MINE);
      return body;
    };
    const written = await write(kv, plan);
    assert.deepEqual([naps, kv.all()[C], kv.overwritten, written.exit], [1, MINE, [], 1]);
  });

  test('is not written over by a plan that grew old in that pause', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const sleep = kv.sleep;
    kv.sleep = async ms => {
      await sleep(ms);
      if (kv.requests.at(-1).method === 'POST') await sleep(PLAN_MAX_AGE_MS);
    };
    const stopped = await write(kv, plan);
    assert.match(
      stopped.output,
      /^The plan is older than 2 hours: make a new one, at record 1 of/m,
    );
    assert.match(stopped.output, /^Not reached: 2$/m);
    assert.equal(kv.puts().length, 0);
  });

  test('is not written over when every look is too old', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const sleep = kv.sleep;
    kv.sleep = async ms => {
      await sleep(ms);
      if (kv.requests.at(-1).method === 'POST') await sleep(LOOK_MAX_AGE_MS + 1);
    };
    const stopped = await write(kv, plan);
    assert.match(
      stopped.output,
      /^The look at an address was too old each time before its write, at record 1/m,
    );
    assert.equal(kv.puts().length, 0);
  });

  test('is named by the number of the record', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    kv.set(QR, MINE);
    assert.match(
      (await write(kv, plan)).output,
      /something else is there now: 1 \(in review\.txt: 2\)$/m,
    );
  });

  test('is safe once Cloudflare shows his record, and only then', async () => {
    for (const [age, isSafe] of [
      [61_000, true],
      [1_000, false],
    ]) {
      const kv = damaged();
      kv.isLate = true;
      const plan = await planned(kv, BACKUP);
      // Somebody near asked for the address, and Cloudflare keeps the answer: not there
      await kv.request(
        `https://api.example.com/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces/x/bulk/get`,
        {
          method: 'POST',
          redirect: 'error',
          headers: { Authorization: 'Bearer invented-token' },
          body: JSON.stringify({ keys: [C], type: 'text' }),
        },
      );
      kv.set(C, MINE);
      await kv.sleep(age);
      const written = await write(kv, plan);
      assert.equal(kv.all()[C] === MINE, isSafe);
      assert.deepEqual(kv.overwritten, isSafe ? [] : [C]);
      assert.equal(written.exit, isSafe ? 1 : 0);
    }
  });
});

describe('when Cloudflare or the network fails', () => {
  test('a write without an answer is looked at again, and sent again if it is not there', async () => {
    for (const fault of ['answer lost', 'arrives late', 'no network', 'says no', 202, 500, 429]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      const failed = new Set();
      kv.fault = ({ method, path }) => {
        if (method !== 'PUT' || failed.has(path)) return 'none';
        failed.add(path);
        return fault;
      };
      const written = await write(kv, plan);
      assert.equal(written.exit, 0, `${fault} ${written.output}`);
      assert.deepEqual([kv.all(), kv.overwritten, failed.size], [repaired, [], 2], `${fault}`);
      assert.equal(kv.puts().length, fault === 'answer lost' ? 2 : 4, `${fault}`);
    }
  });

  test('stops after a few tries, and never says that it is complete', async () => {
    for (const fault of ['no network', 'says no', 500]) {
      const kv = damaged();
      const plan = await planned(kv, BACKUP);
      const count = kv.requests.length;
      kv.fault = ({ method }) => (method === 'PUT' && kv.puts().length > 1 ? fault : 'none');
      const stopped = await write(kv, plan);
      assert.equal(stopped.exit, 2);
      assert.match(
        stopped.output,
        /^Cloudflare gave no usable answer 4 times, at record 2 of review\.txt$/m,
      );
      assert.doesNotMatch(stopped.output, /^Complete/m);
      assert.ok(kv.requests.length - count <= 12);
    }
  });

  test('says that nothing was read back when it stops after the last write', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    kv.fault = () =>
      kv.puts().length === 2 && kv.requests.at(-1).method === 'POST' ? 500 : 'none';
    const stopped = await write(kv, plan);
    assert.equal(stopped.exit, 2);
    assert.match(
      stopped.output,
      /^Cloudflare gave no usable answer 4 times, while the records were read back$/m,
    );
    assert.match(stopped.output, /^Sent and answered: 2 \(in review\.txt: 1, 2\)$/m);
    assert.match(stopped.last, /^NOT complete, and none of them is confirmed\./);
  });

  test('waits as long as Cloudflare says, and never asks faster than it allows', async () => {
    const kv = new FakeKV();
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`${HOST}:/n${i}`, link(`/n${i}`)]),
    );
    const plan = await planned(kv, many);
    const from = kv.requests.length;
    let limited;
    kv.fault = request => {
      if (request.method !== 'PUT' || limited) return 'none';
      limited = request;
      return 429;
    };
    assert.equal((await write(kv, plan)).exit, 0);
    const waited = kv.requests[limited.number + 1].at - limited.at;
    assert.ok(waited >= 7000 && waited < 20_000, `${waited}`);
    const times = kv.requests.slice(from).map(({ at }) => at);
    // 1,200 in 5 minutes are allowed
    for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] >= 250, `${i}`);
  });

  test('waits half an hour when Cloudflare says so, and stops at a pause that the plan does not outlast', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    let limited;
    kv.fault = request => {
      if (request.method !== 'PUT' || limited) return 'none';
      limited = request;
      return 'wait 1800';
    };
    assert.equal((await write(kv, plan)).exit, 0);
    const waited = kv.requests[limited.number + 1].at - limited.at;
    assert.ok(waited >= 1800_000 && waited < 1900_000, `${waited}`);

    const stops =
      'Cloudflare takes no request for 151 minutes, and the plan ends before that: wait, then make a new one';
    const other = damaged();
    const next = await planned(other, BACKUP);
    other.fault = ({ method }) => (method === 'PUT' ? 'wait 9000' : 'none');
    const from = other.now;
    const stopped = await write(other, next);
    assert.equal(stopped.exit, 2);
    assert.ok(stopped.output.includes(`${stops}, at record 1 of review.txt\n`), stopped.output);
    assert.match(stopped.output, /^Tried, and put off by Cloudflare: 1 \(in review\.txt: 1\)$/m);
    assert.match(stopped.output, /^Sent without an answer, so nobody knows: 0$/m);
    assert.ok(other.now - from < 60_000);
    const early = damaged();
    early.fault = () => 'wait 9000';
    assert.equal((await planned(early, BACKUP)).last, stops + NOTHING);
  });

  test('pauses for five minutes when Cloudflare names no time, and gives a request 30 seconds', async t => {
    const limits = t.mock.method(AbortSignal, 'timeout');
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    let limited;
    kv.fault = request => {
      if (request.method !== 'PUT' || limited) return 'none';
      limited = request;
      return 'no time';
    };
    assert.equal((await write(kv, plan)).exit, 0);
    assert.ok(kv.requests[limited.number + 1].at - limited.at >= 5 * 60_000);
    assert.equal(limits.mock.callCount(), kv.requests.length);
    for (const { arguments: given, result } of limits.mock.calls)
      assert.deepEqual([given, kv.signals.has(result)], [[30_000], true]);
  });

  test('all records have to be right in the same pass, after KV had its time', async () => {
    const late = damaged();
    late.isLate = true;
    const plan = await planned(late, BACKUP);
    const written = await write(late, plan);
    assert.equal(written.exit, 0, written.output);
    assert.ok(late.requests.at(-1).at - late.puts().at(-1).at >= SETTLE_MS);

    // In each pass another one is missing
    const passesOf = async isMissing => {
      const kv = damaged();
      const next = await planned(kv, BACKUP);
      let pass = 0;
      kv.edit = ({ path }, body) => {
        const values = body.result.values ?? {};
        if (path.endsWith('/bulk/get') && C in values && QR in values) {
          pass += 1;
          for (const key of [C, QR]) if (isMissing(key, pass)) values[key] = null;
        }
        return body;
      };
      return { ...(await write(kv, next)), pass };
    };
    const never = await passesOf((key, pass) => key === (pass % 2 ? C : QR));
    assert.deepEqual([never.exit, never.pass], [1, 4]);
    assert.match(
      never.output,
      /^Not confirmed, because it is not there or was changed: 1 \(in review\.txt: [12]\)$/m,
    );
    assert.match(never.last, /^NOT complete/);
    const third = await passesOf((key, pass) => pass < 3 && key === (pass % 2 ? C : QR));
    assert.deepEqual([third.exit, third.pass], [0, 3]);
  });

  test('a run that is killed at any request is finished by a new plan', async () => {
    const whole = damaged();
    const first = await planned(whole, BACKUP);
    const from = whole.requests.length;
    await write(whole, first);
    const length = whole.requests.length - from;
    assert.ok(length >= 5);
    for (let at = 0; at < length; at += 1) {
      for (const when of ['killed before', 'killed after']) {
        const kv = damaged();
        const plan = await planned(kv, BACKUP);
        kv.fault = ({ number }) => (number === from + at ? when : 'none');
        assert.equal((await write(kv, plan)).exit, 2);
        kv.isDead = false;
        kv.fault = () => 'none';
        // A plan is used once the store has proved its name
        if (at > 0) assert.match((await write(kv, plan)).output, /used already/);
        const second = await planned(kv, BACKUP);
        assert.equal((await write(kv, second)).exit, 0, `${when} ${at}`);
        assert.deepEqual([kv.all(), kv.overwritten], [repaired, []], `${when} ${at}`);
      }
    }
  });
});

const SHARED = 'wrangler.toml gives development the link store of another environment too';
const noStore = name =>
  `wrangler.toml has no ID of a KV store for the binding ROUTES of ${name}: it is missing, or still the text of the template`;

describe('the command line', () => {
  test('does nothing without --yes, a token, an account, or with anything it does not know', async () => {
    const kv = damaged();
    const plan = await planned(kv, BACKUP);
    const count = kv.requests.length;
    for (const args of [
      [],
      ['plan', 'x'],
      ['plan', 'x', 'staging'],
      ['plan', 'x', PRODUCTION, ...MADE_BY],
      ['plan', 'x', 'development', ...STORE('development'), '--made-by', 'somebody'],
      ['plan', 'x', 'development', '--made-by', 'development'],
      ['plan', 'x', 'development', '--store', '', '--made-by', 'development'],
      ['plan', 'x', 'development', ...STORE('development'), ...MADE_BY],
      ['write', plan.folder, 'development', '--yes', ...STORE('development')],
      ['write', plan.folder, 'development', '--yes', '--made-by', 'development'],
      ['plan', 'x', 'development', ...MADE_BY, '--made-by', 'development'],
      ['plan', 'x', 'development', '--made-by', 'production', ...MADE_BY],
      ['plan', 'x', 'production', ...FOR('production'), '--yes'],
      ['write', plan.folder, '--yes'],
      ['write', plan.folder, 'development'],
      ['write', plan.folder, 'development', 'more', '--yes'],
      ['write', plan.folder, 'development', '--yes', '--without-checksum'],
      ['write', plan.folder, 'development', '--yes', '--force'],
      ['undo', plan.folder, 'development', '--yes'],
      ['plan', 'x', 'development', '--replace', 'x'],
      ['plan', 'x', 'development', ...MADE_BY, '--force'],
    ]) {
      const result = await command(kv, plan.home, ...args);
      assert.ok(result.exit === 2 && result.output.startsWith('Usage:'), args.join(' '));
    }
    for (const env of [
      {},
      { ...ENV, BIFROST_RESTORE_TOKEN: '' },
      { ...ENV, CLOUDFLARE_ACCOUNT_ID: '' },
    ])
      await assert.rejects(
        run(['write', plan.folder, 'development', '--yes'], env, CONFIG, {}),
        /Usage/,
      );
    assert.equal(kv.requests.length, count);
    assert.doesNotMatch(restoreFailureMessage(new TypeError(`${A} ${SECRET}`)), NEVER_PRINTED);
  });

  test('takes the store that wrangler.toml has for the environment', async () => {
    const config = await configOf(settings());
    for (const [name, namespace] of Object.entries(STORES))
      assert.deepEqual(targetOf(config, name, ACCOUNT), { name, account: ACCOUNT, namespace });
    // However the file is written, and also without a development
    const other = await configOf(`
name = 'my-links'
main = "src/index.ts"
compatibility_date = "2026-07-22"
kv_namespaces = [ { id = '${PRODUCTION}', binding = 'ROUTES' } ]
vars = { ENVIRONMENT = 'production' }`);
    assert.equal(targetOf(other, 'production', ACCOUNT).namespace, PRODUCTION);
    assert.throws(() => targetOf(other, 'development', ACCOUNT), {
      message: 'wrangler.toml has no [env.dev], which development would be',
    });
  });

  test('says what is missing in a wrangler.toml that is not filled in, or has another layout', async () => {
    const cases = [
      [settings({ production: 'your-kv-namespace-id' }), 'production', noStore('production')],
      [settings({ development: 'your-dev-id' }), 'development', noStore('development')],
      [settings().replaceAll('"ROUTES"', '"LINKS"'), 'production', noStore('production')],
      [settings().replace(`id = "${PRODUCTION}"`, ''), 'production', noStore('production')],
      [
        settings({ names: ['development', 'development'] }),
        'production',
        'wrangler.toml does not say ENVIRONMENT = "production" in [vars]',
      ],
      [
        settings({ names: ['production', 'production'] }),
        'development',
        'wrangler.toml does not say ENVIRONMENT = "development" in [env.dev.vars]',
      ],
      [
        `${settings()}\n[env.production.vars]\nENVIRONMENT = "production"\n`,
        'production',
        'wrangler.toml has an [env.production]: this tool takes the top level for production, and cannot tell which of the two is yours',
      ],
      ...Object.keys(STORES).map(name => [settings({ development: PRODUCTION }), name, SHARED]),
      [
        `${settings()}\n[[env.staging.kv_namespaces]]\nbinding = "ROUTES"\nid = "${DEVELOPMENT}"\n`,
        'development',
        SHARED,
      ],
      [
        `${settings()}\n[[env.production.kv_namespaces]]\nbinding = "ROUTES"\nid = "${DEVELOPMENT}"\n`,
        'development',
        SHARED,
      ],
      [
        `${settings()}\n[broken`,
        'production',
        'Wrangler cannot read wrangler.toml of this checkout: `pnpm exec wrangler deploy --dry-run` says why',
      ],
    ];
    for (const [toml, name, message] of cases) {
      const config = await configOf(toml);
      assert.throws(() => targetOf(config, name, ACCOUNT), { message }, message);
    }
    // What only others share does not keep production from being restored
    const shared = `${settings()}\n[[env.staging.kv_namespaces]]\nbinding = "ROUTES"\nid = "${DEVELOPMENT}"\n`;
    assert.equal(targetOf(await configOf(shared), 'production', ACCOUNT).namespace, PRODUCTION);
    // Two that name none do not share one
    const none = settings({ development: 'x' }).replaceAll('id = "x"', '');
    const both = `${none}\n[[env.staging.kv_namespaces]]\nbinding = "ROUTES"\n`;
    assert.equal(targetOf(await configOf(both), 'production', ACCOUNT).namespace, PRODUCTION);
    // A development that is not filled in does not keep production from being restored
    const half = await configOf(settings({ development: 'your-dev-kv-namespace-id' }));
    assert.equal(targetOf(half, 'production', ACCOUNT).namespace, PRODUCTION);
  });

  test('takes the account that a person gives, which has to be the one that wrangler.toml names, if any', async () => {
    const theirs = 'e'.repeat(32);
    for (const account of ['', 'your-cloudflare-account-id', ACCOUNT])
      assert.equal(
        targetOf(await configOf(settings({ account })), 'production', ACCOUNT).account,
        ACCOUNT,
      );
    const top = `account_id = "${theirs}"\n${settings()}`;
    for (const toml of [settings({ account: theirs }), top]) {
      const config = await configOf(toml);
      assert.throws(() => targetOf(config, 'production', ACCOUNT), {
        message: 'CLOUDFLARE_ACCOUNT_ID is not the account that wrangler.toml names',
      });
    }
    // It goes into the address of each request
    for (const account of ['', 'x', `${ACCOUNT}/..`, ACCOUNT.toUpperCase()])
      assert.throws(() => targetOf(CONFIG, 'production', account), {
        message: 'CLOUDFLARE_ACCOUNT_ID is not the ID of an account',
      });
  });

  // Filled in or not, and however a fork lays it out: it is read, or refused with a reason
  test('has a word for the wrangler.toml of this checkout', () => {
    for (const name of Object.keys(STORES)) {
      let said = '';
      try {
        targetOf(join(ROOT, 'wrangler.toml'), name, ACCOUNT);
      } catch (error) {
        said = restoreFailureMessage(error);
      }
      assert.doesNotMatch(said, /^The restore tool stopped|^Wrangler cannot read/);
    }
  });

  // As a person starts it. Its network and its clock are replaced inside the new process
  test('through pnpm prints no key and no value, on neither output', async () => {
    const home = await newDirectory();
    const hook = join(home, 'hook.mjs');
    await writeFile(
      hook,
      `import fs, { writeFileSync } from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const { readFileSync } = fs;
      const file = ${JSON.stringify(join(home, 'kv.json'))};
      const start = globalThis.setTimeout, now = Date.now;
      // The time that one process waited is gone for the next one too
      const clock = ${JSON.stringify(join(home, 'clock'))};
      let ahead = Number(readFileSync(clock, 'utf8'));
      if (process.argv[1]?.endsWith('backup-write-back.ts')) {
        // The settings of a copy that is filled in, instead of those of this one
        fs.readFileSync = (path, ...rest) =>
          readFileSync(path === ${JSON.stringify(join(ROOT, 'wrangler.toml'))} ? ${JSON.stringify(CONFIG)} : path, ...rest);
        syncBuiltinESMExports();
        process.env.HOME = ${JSON.stringify(home)};
        Date.now = () => now() + ahead;
        globalThis.setTimeout = (act, ms, ...rest) => {
          if (ms > 100) writeFileSync(clock, String((ahead += ms)));
          return start(act, 0, ...rest);
        };
        globalThis.fetch = async (address, { method, body }) => {
          const kv = JSON.parse(readFileSync(file, 'utf8'));
          const [, id, path] = new URL(address).pathname.match(/namespaces\\/(\\w+)(.*)/);
          if (!path) return Response.json({ success: true, result: { id, title: 'scratch', supports_url_encoding: true } });
          if (path === '/keys') {
            const result = Object.keys(kv).map((name) => ({ name }));
            return Response.json({ success: true, result, result_info: { count: result.length, cursor: '' } });
          }
          if (method === 'POST') {
            const values = Object.fromEntries(JSON.parse(body).keys.map((key) => [key, kv[key] ?? null]));
            return Response.json({ success: true, result: { values } });
          }
          const key = decodeURIComponent(path.slice(8));
          if (process.env.REFUSE) return new Response(address, { status: 400 });
          writeFileSync(file, JSON.stringify({ ...kv, [key]: await body.text() }));
          return Response.json({ success: true, result: {} });
        };
      }`,
    );
    await writeFile(join(home, 'kv.json'), JSON.stringify(damaged().all()));
    await writeFile(join(home, 'clock'), '0');
    const start = async (extra, ...args) => {
      const env = {
        ...process.env,
        ...ENV,
        ...extra,
        NODE_OPTIONS: `--import ${pathToFileURL(hook)}`,
      };
      const child = promisify(execFile)('pnpm', ['run', 'backup:restore', ...args], {
        cwd: ROOT,
        env,
      });
      const { stdout, stderr, code: exit = 0 } = await child.catch(error => error);
      const said = `${stdout}\n${stderr}`;
      assert.doesNotMatch(said, NEVER_PRINTED);
      return { said, exit };
    };
    const source = await download(BACKUP);
    const plan = async () => {
      const { said, exit } = await start({}, 'plan', source, 'development', ...MADE_BY);
      assert.equal(exit, 0, said);
      return dirname(said.match(/Read this first: (.+)$/m)[1]);
    };
    const refused = await start({ REFUSE: '1' }, 'write', await plan(), 'development', '--yes');
    assert.equal(refused.exit, 2, refused.said);
    assert.match(refused.said, /HTTP 400\), at record 1 of review\.txt/);
    const written = await start({}, 'write', await plan(), 'development', '--yes');
    assert.equal(written.exit, 0, written.said);
    assert.deepEqual(JSON.parse(await readFile(join(home, 'kv.json'), 'utf8')), repaired);
  });
});

test('takes the settings that the guide gives for a copy without a development', async () => {
  const guide = await readFile(join(ROOT, 'docs/backup-restore.md'), 'utf8');
  const [, block] = guide.match(/```toml\n(.*?)```/s);
  const id = '<the ID>';
  assert.ok(block.includes(id));
  const config = await configOf(settings({ dev: block.replace(id, DEVELOPMENT) }));
  for (const [name, namespace] of Object.entries(STORES))
    assert.equal(targetOf(config, name, ACCOUNT).namespace, namespace);
});

test('takes the backup that the guide makes for the rehearsal', async () => {
  const guide = await readFile(join(ROOT, 'docs/backup-restore.md'), 'utf8');
  const example = guide.match(/node --input-type=module <<'EOF'\n(.*?)\nEOF\n/s)[1];
  const home = await newDirectory();
  const env = { ...process.env, HOME: home };
  // As the guide says: with a domain of the copy in place of the one of the template
  const own = example.replace("'links.example.com'", `'${HOST}'`);
  assert.ok(own.includes(`'${HOST}'`));
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--input-type=module', '--eval', own],
    { env },
  );
  const kv = new FakeKV({ [D]: page('/d') });
  const plan = await command(kv, home, 'plan', stdout.trim(), 'development', ...MADE_BY);
  assert.match(plan.output, /^To add: 2$/m);
  assert.doesNotMatch(plan.output, /^Left out/m);
  const folder = dirname(plan.output.match(/Read this first: (.+)$/m)[1]);
  assert.equal((await write(kv, { home, folder })).exit, 0);
  assert.deepEqual(Object.keys(kv.all()), [
    D,
    `${HOST}:/restore-rehearsal`,
    `qr:${HOST}:restore-rehearsal`,
  ]);
});

const BROKEN = `${A}-broken`;
const hex = bytes => Buffer.from(bytes).toString('hex');

/** A bucket and a store in memory, as far as the backup run uses them. */
function storesOf(records) {
  const files = new Map();
  return {
    files,
    ROUTES: {
      list: async ({ prefix = '' }) => ({
        keys: Object.keys(records)
          .filter(name => name.startsWith(prefix))
          .map(name => ({ name })),
        list_complete: true,
      }),
      get: async keys =>
        new Map(keys.map(key => [key, key === BROKEN ? '{ broken' : text(records[key])])),
    },
    BACKUP_BUCKET: {
      head: async key => files.get(key)?.object ?? null,
      get: async () => null,
      put: async (key, body, { customMetadata, sha256 }) => {
        const bytes = Buffer.from(body);
        const checksums = { toJSON: () => ({ ...(sha256 && { sha256: hex(sha256) }) }) };
        const object = { key, size: bytes.length, customMetadata, checksums, uploaded: new Date() };
        files.set(key, { bytes, object });
        return object;
      },
    },
  };
}

// The files that Bifrost's own backup run makes, not those of this test
test('takes the two files that the backup run of Bifrost stores', async t => {
  for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, () => {});
  const records = { [A]: BACKUP[A], [C]: BACKUP[C], [QR]: BACKUP[QR] };
  const env = storesOf({ ...records, [BROKEN]: 1, 'ratelimit:x': { count: 1 } });
  const stored = await handleScheduled(env, Date.parse('2026-10-05T20:00:00Z'));
  assert.equal(stored.success, true, stored.error);
  const folder = dirname(stored.manifest.kv.file);
  const source = join(await newDirectory(), basename(folder));
  await mkdir(source);
  for (const name of ['kv-routes.ndjson.gz', 'manifest.json'])
    await writeFile(join(source, name), env.files.get(`${folder}/${name}`).bytes);
  const kv = new FakeKV({ [A]: BACKUP[A] });
  const home = await newDirectory();
  // A run that somebody starts by hand on development makes the same two files
  const refused = await command(kv, home, 'plan', source, 'development', ...MADE_BY);
  assert.match(refused.output, /^Development takes only the backup of the rehearsal/);
  const args = ['production', ...FOR('production')];
  const plan = await command(kv, home, 'plan', source, ...args);
  assert.equal(plan.exit, 0, plan.output);
  assert.match(plan.output, /^Backup of \d{8}: 3 records, as its manifest says$/m);
  assert.match(plan.output, /^To add: 2$/m);
  assert.match(plan.output, /^Left out of the archive that night.*: 1 not JSON$/m);
  const written = await write(
    kv,
    { home, folder: dirname(plan.output.match(/Read this first: (.+)$/m)[1]) },
    'production',
  );
  assert.equal(written.exit, 0, written.output);
  assert.deepEqual(
    kv.all(),
    Object.fromEntries(Object.entries(records).map(([key, one]) => [key, text(one)])),
  );
});

// The Worker of this checkout reads what the tool wrote
test('the Worker serves a link and a QR code that the tool wrote', async () => {
  const kv = new FakeKV();
  const plan = await planned(kv, BACKUP);
  const written = await write(kv, plan);
  assert.equal(written.exit, 0, written.output);
  const directory = await newDirectory();
  // The texts as they are in the store, without another round of JSON
  const lines = Object.entries(kv.all()).map(
    ([key, stored]) => `{"key":${JSON.stringify(key)},"value":${stored}}`,
  );
  await writeFile(join(directory, 'kv-records.ndjson'), lines.join('\n'));
  assert.deepEqual(await checkLocalRestore(directory), {
    records: 4,
    redirect: 'works',
    qr: 'works',
  });
});
