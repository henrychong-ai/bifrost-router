/**
 * A deep path and every wildcard candidate above it, written out rather than
 * taken from the code under test: test/kv/lookup.test.ts checks that
 * getWildcardCandidates gives exactly these.
 */
export const DEEP_PATH = '/a/b/c/d/e/f/g/h';

export const DEEP_PATH_WILDCARD_CANDIDATES = [
  '/a/b/c/d/e/f/g/*',
  '/a/b/c/d/e/f/*',
  '/a/b/c/d/e/*',
  '/a/b/c/d/*',
  '/a/b/c/*',
  '/a/b/*',
  '/a/*',
  '/*',
] as const;
