// Test-only network guard (v1.47.0). Its record of refusals and the transport
// guard serve the other suites too (test-support/network/).
//
// The dashboard suite must never reach a
// real upstream: a live call makes a test depend on the network and on that
// service being up, and a blocked call inside a library is usually swallowed,
// so the test still passes and the request goes unnoticed. Every outbound
// request to a host that is not this machine is refused here and recorded; the
// setup file fails the running test (afterEach) or the file (afterAll) while
// any refusal is recorded. Tests that need a response stub `fetch` themselves.
//
// The guarantee for TCP and TLS is the transport (./transport-guard.ts):
// every connection to an address that is not loopback is refused, whatever
// made the request (a library, a happy-dom preflight, an asynchronous XHR, a
// followed redirect, a resource load). The API wrappers here are on top, for
// clearer messages: fetch (a local fetch follows no redirect: one that points
// off this machine is refused, any other redirect answer is returned as it
// is), XMLHttpRequest.open, navigator.sendBeacon, WebSocket and EventSource.
// A synchronous XHR (`open(…, false)`) is refused whatever its URL, before it
// is sent: happy-dom runs one in a child Node process the transport guard
// cannot see (./transport-guard.ts also refuses that child's launch).
//
// A refusal never names the URL, in its error or in the failure summary: this
// repository is public, so its CI logs are too, and a path or query can carry
// a token. The API name and a fixed reason are all a refusal records.

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** The guarded APIs, the one detail a refusal records. */
export type GuardedApi =
  | 'fetch'
  | 'XMLHttpRequest'
  | 'sendBeacon'
  | 'WebSocket'
  | 'EventSource'
  | 'socket'
  | 'dns'
  | 'child_process';

/** Why a request was refused: fixed text, never the request's own. */
export type BlockReason =
  | 'non-local host'
  | 'redirect to a non-local host'
  | 'non-loopback address'
  | 'non-loopback name'
  | 'synchronous request'
  | 'child process'
  | 'out of the Worker';

export interface BlockedRequest {
  api: GuardedApi;
  reason: BlockReason;
}

// One list for the whole test file: after `vi.resetModules()` a second copy of this
// module can refuse a request, and the hooks still read the first copy's list
const BLOCKED = Symbol.for('bifrost.test.blockedRequests');
const shared = globalThis as { [BLOCKED]?: BlockedRequest[] };
shared[BLOCKED] ??= [];
const blocked = shared[BLOCKED];

function baseHref(): string {
  const href = (globalThis as { location?: { href?: unknown } }).location?.href;
  return typeof href === 'string' && href.startsWith('http') ? href : 'http://localhost/';
}

function requestUrl(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && 'url' in input) {
    const { url } = input;
    if (typeof url === 'string') return url;
  }
  return String(input);
}

/**
 * True when `url` resolves to a host outside this machine: an http(s) or
 * ws(s) URL whose host is not loopback. Relative URLs resolve against the
 * page's own (local) address; `data:`, `blob:` and other schemes reach no
 * host, so they are local.
 */
export function isNonLocalUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url, baseHref());
  } catch {
    return false;
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return false;
  return !LOCAL_HOSTNAMES.has(parsed.hostname);
}

/** Records a refusal (the API and a fixed reason only) and returns its error. */
export function refuse(api: GuardedApi, reason: BlockReason = 'non-local host'): Error {
  blocked.push({ api, reason });
  return new Error(
    `[network-guard] ${api}: ${reason} is blocked in tests. ` +
      'Mock the module that makes the request or stub fetch in the test.',
  );
}

/** Returns and clears the refusals recorded since the last call. */
export function takeBlockedRequests(): BlockedRequest[] {
  return blocked.splice(0, blocked.length);
}

/** Formats recorded refusals into a single failure message (no URL). */
export function blockedRequestsMessage(requests: readonly BlockedRequest[]): string {
  const lines = requests.map(request => `  ${request.api}: ${request.reason}`);
  return `[network-guard] ${requests.length} blocked request(s) were attempted:\n${lines.join('\n')}`;
}

type FetchLike = (input: unknown, init?: unknown) => Promise<unknown>;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * The `Location` of a redirect answer, when `value` is one (`''` for an
 * opaque redirect, whose target cannot be seen); else null. Read by shape,
 * not `instanceof`: happy-dom's Response is another realm's class.
 */
function redirectLocation(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const answer = value as { type?: unknown; status?: unknown; headers?: unknown };
  if (answer.type === 'opaqueredirect') return '';
  if (typeof answer.status !== 'number' || !REDIRECT_STATUSES.has(answer.status)) return null;
  const headers = answer.headers as { get?: unknown } | undefined;
  if (!headers || typeof headers.get !== 'function') return '';
  const location: unknown = (headers.get as (name: string) => unknown).call(headers, 'location');
  return typeof location === 'string' ? location : '';
}

/** Whether `value` is a Request (by shape: any realm's), with its constructor. */
function requestConstructor(
  value: unknown,
): (new (input: unknown, init: unknown) => unknown) | null {
  if (!value || typeof value !== 'object') return null;
  const request = value as { url?: unknown; method?: unknown; constructor?: unknown };
  if (typeof request.url !== 'string' || typeof request.method !== 'string') return null;
  return typeof request.constructor === 'function'
    ? (request.constructor as new (
        input: unknown,
        init: unknown,
      ) => unknown)
    : null;
}

/**
 * Refuses a non-local request, and sends a local one with `redirect: 'manual'`
 * so it can never be redirected off this machine: a redirect answer pointing
 * at a non-local host (or one whose target cannot be seen) is refused, any
 * other is returned to the test as it is.
 */
export function guardFetch(original: FetchLike): FetchLike {
  const guarded: FetchLike = async (input, init) => {
    if (isNonLocalUrl(requestUrl(input))) throw refuse('fetch');
    const options = init && typeof init === 'object' ? init : {};
    // A Request input carries its own redirect mode, which a fetch may read
    // instead of the second argument, so it is rebuilt in manual mode
    const RequestClass = requestConstructor(input);
    const answer = RequestClass
      ? await original(new RequestClass(input, { ...options, redirect: 'manual' }))
      : await original(input, { ...options, redirect: 'manual' });
    const location = redirectLocation(answer);
    if (location !== null) {
      const base = requestUrl(input);
      let target: string;
      try {
        target = location === '' ? '' : new URL(location, new URL(base, baseHref())).href;
      } catch {
        target = '';
      }
      if (target === '' || isNonLocalUrl(target)) {
        throw refuse('fetch', 'redirect to a non-local host');
      }
    }
    return answer;
  };
  return guarded;
}

type Constructor = abstract new (...args: never[]) => unknown;

/** A constructor that refuses a non-local URL (its first argument) before constructing. */
function guardConstructor<T extends Constructor>(api: GuardedApi, original: T): T {
  return new Proxy(original, {
    construct(target, args: unknown[], newTarget) {
      if (isNonLocalUrl(requestUrl(args[0]))) throw refuse(api);
      return Reflect.construct(target, args, newTarget) as object;
    },
  });
}

interface GuardTarget {
  fetch?: unknown;
  XMLHttpRequest?: { prototype: { open: (...args: unknown[]) => void } };
  navigator?: { sendBeacon?: unknown };
  WebSocket?: unknown;
  EventSource?: unknown;
}

const INSTALLED = Symbol.for('bifrost.test.networkGuard');

/**
 * Wraps fetch, XMLHttpRequest.open, navigator.sendBeacon, WebSocket and
 * EventSource on `global`, once.
 */
export function installNetworkGuard(global: object): void {
  // The global's own types are wider than what is wrapped here
  const target = global as GuardTarget;
  const marked = target as GuardTarget & { [INSTALLED]?: true };
  if (marked[INSTALLED]) return;
  marked[INSTALLED] = true;

  if (typeof target.fetch === 'function') {
    target.fetch = guardFetch((target.fetch as FetchLike).bind(target));
  }

  const xhrPrototype = target.XMLHttpRequest?.prototype;
  if (xhrPrototype && typeof xhrPrototype.open === 'function') {
    const open = xhrPrototype.open;
    xhrPrototype.open = function guardedOpen(this: unknown, ...args: unknown[]) {
      // A synchronous request runs outside this process's sockets (happy-dom
      // starts a child process for it), so it is refused whatever its URL
      if (args.length > 2 && args[2] === false)
        throw refuse('XMLHttpRequest', 'synchronous request');
      if (isNonLocalUrl(requestUrl(args[1]))) throw refuse('XMLHttpRequest');
      return open.apply(this, args);
    };
  }

  const navigator = target.navigator;
  if (navigator && typeof navigator.sendBeacon === 'function') {
    const sendBeacon = navigator.sendBeacon as (url: unknown, data?: unknown) => boolean;
    navigator.sendBeacon = (url: unknown, data?: unknown) => {
      if (isNonLocalUrl(requestUrl(url))) {
        refuse('sendBeacon');
        return false;
      }
      return sendBeacon.call(navigator, url, data);
    };
  }

  for (const api of ['WebSocket', 'EventSource'] as const) {
    const original = target[api];
    if (typeof original === 'function') {
      target[api] = guardConstructor(api, original as Constructor);
    }
  }
}
