/**
 * The backup system only creates (v1.62.0): what nobody writes cannot be reached by a race.
 * One file writes to the bucket, on one condition, and none deletes. It reads the text of
 * src/backup only, so it does not see a write from elsewhere, one by a helper outside that is
 * handed the bucket, a method whose name is put together, or one that is taken out of the
 * bucket first (`const { put } = bucket`).
 */
import { expect, it } from 'vitest';

const sources = import.meta.glob<string>('../../src/backup/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});
const code = Object.entries(sources).map(([path, text]) => ({
  file: path.replace('../../src/backup/', ''),
  // Comments may name what the code must not do
  text: text.replaceAll(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''),
}));
const filesWith = (pattern: RegExp) =>
  code.filter(({ text }) => pattern.test(text)).map(({ file }) => file);
const textOf = (name: string) => code.find(({ file }) => file === name)?.text ?? '';

it('reads the whole module', () => {
  expect(code.length).toBeGreaterThan(10);
  expect(filesWith(/export async function handleScheduled/)).toEqual(['scheduled.ts']);
});

it('deletes nothing, however it is spelled', () => {
  expect(filesWith(/\bdelete\b/i)).toEqual([]);
});

/** Every form of a write that this test knows. */
const WRITE = /\.put\b|\[\s*['"`]put|createMultipartUpload/g;

it('writes to the bucket in one place, and only a name that is free', () => {
  expect(code.filter(({ text }) => text.search(WRITE) >= 0).map(({ file }) => file)).toEqual([
    'store.ts',
    // Hands on what store.ts asks for, as it is
    'time-limit.ts',
    // One note in KV, of the archives that health found sound: no backup
    'verified-archive.ts',
  ]);
  expect(textOf('time-limit.ts').match(/\.put\b.*/g)).toEqual(['.put(...args)),']);
  expect(textOf('verified-archive.ts').match(/\w+\.put\b[^,]*/g)).toEqual([
    'kv.put(VERIFIED_ARCHIVE_KEY',
  ]);
  const store = textOf('store.ts');
  expect(store.match(WRITE)).toEqual(['.put']);
  expect(store).toMatch(
    /bucket\.put\(key, body, \{ \.\.\.options, onlyIf: new Headers\(\{ 'If-None-Match': '\*' \}\) \}\)/,
  );
});
