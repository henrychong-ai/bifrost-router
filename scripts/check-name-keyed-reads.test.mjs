import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  checkNameKeyedReads,
  findNameKeyedReads,
  NAME_KEYED_TABLES,
  staleTables,
} from './check-name-keyed-reads.mjs';

const TABLES = ['TABLE', 'policy.resources', 'scopeGrants'];
const found = (text, fileName = 'source.ts') =>
  findNameKeyedReads(text, fileName, TABLES).map(({ line, pattern }) => `${line} ${pattern}`);

test('flags a listed table read with a key that is not a literal', () => {
  assert.deepEqual(found('const a = TABLE[name];'), ['1 index']);
  assert.deepEqual(found('const a = TABLE[name.toLowerCase()] ?? null;'), ['1 index']);
  assert.deepEqual(found('const a = TABLE[`${prefix}:x`];'), ['1 index']);
  assert.deepEqual(found('const a = TABLE[name as Known];'), ['1 index']);
  assert.deepEqual(found('const a = (TABLE as Lookup)[name];'), ['1 index']);
  assert.deepEqual(found('const a = TABLE![name];'), ['1 index']);
  assert.deepEqual(found('const a = TABLE[KNOWN_CONSTANT];'), ['1 index']);
  assert.deepEqual(found('const a = ns.TABLE[name];'), ['1 index']);
  assert.deepEqual(found('const a = policy.scopeGrants[scope];'), ['1 index']);
  assert.deepEqual(found('const a = policy.resources[resource];'), ['1 index']);
  assert.deepEqual(found('if (TABLE[name]) run();'), ['1 index']);
  assert.deepEqual(found('TABLE[name] += 1;'), ['1 index']);
  assert.deepEqual(found('for (const v of TABLE[name]) use(v);'), ['1 index']);
  // An own-property check beside a plain read is still a plain read
  assert.deepEqual(found('const a = Object.hasOwn(TABLE, name) ? TABLE[name] : null;'), [
    '1 index',
  ]);
  assert.deepEqual(found('\n\nconst a = TABLE[a] + TABLE[b];'), ['3 index', '3 index']);
});

test('flags `in` on a listed table with a key that is not a literal', () => {
  assert.deepEqual(found('if (name in TABLE) run();'), ['1 in']);
  assert.deepEqual(found("if ('known' in TABLE) run();"), []);
});

test('flags a write with a key that is not a literal to a listed table, not a local object', () => {
  assert.deepEqual(found('TABLE[name] = value;'), ['1 index']);
  assert.deepEqual(found('(TABLE[name]) = value;'), ['1 index']);
  assert.deepEqual(found('ns.TABLE[name] = value;'), ['1 index']);
  assert.deepEqual(found('policy.resources[id] = actions;'), ['1 index']);
  assert.deepEqual(found('delete TABLE[name];'), ['1 index']);
  assert.deepEqual(found("TABLE['known'] = value;"), []);
  assert.deepEqual(found('function f() {\n  const TABLE = {};\n  TABLE[name] = value;\n}'), []);
  assert.deepEqual(found('function f(TABLE) {\n  TABLE[name] = value;\n}'), []);
  assert.deepEqual(found('function f() {\n  const TABLE = {};\n  return TABLE[name];\n}'), [
    '3 index',
  ]);
  assert.deepEqual(found('const TABLE = {};\nfunction f() {\n  TABLE[name] = value;\n}'), [
    '3 index',
  ]);
  assert.deepEqual(
    found('function f() {\n  if (x) {\n    const TABLE = {};\n  }\n  TABLE[name] = value;\n}'),
    ['5 index'],
  );
});

test('passes own-entry reads, literal keys and unlisted tables', () => {
  assert.deepEqual(found('const a = ownEntry(TABLE, name);'), []);
  assert.deepEqual(found("const a = TABLE['known'];"), []);
  assert.deepEqual(found('const a = TABLE[0];'), []);
  assert.deepEqual(found('const a = TABLE[`known`];'), []);
  assert.deepEqual(found('const a = OTHER[name];'), []);
  assert.deepEqual(found('const a = MY_TABLE[name];'), []);
  assert.deepEqual(found('const a = TABLE_X[name];'), []);
  assert.deepEqual(found('const a = other.resources[name];'), []);
  assert.deepEqual(found('const a = TABLE.size;'), []);
  assert.deepEqual(found('const a = getTable()[name];'), []);
});

test('never mistakes comments, strings, templates or JSX text for code', () => {
  assert.deepEqual(found('// TABLE[name]\n/* TABLE[name] */ const a = 1;'), []);
  assert.deepEqual(found("const a = 'TABLE[name]'; const b = `TABLE[name]`;"), []);
  assert.deepEqual(found('const a = /TABLE\\[name\\]/;'), []);
  assert.deepEqual(found('const a = <p>TABLE[name]</p>;', 'view.tsx'), []);
  assert.deepEqual(found('const a = <p>{TABLE[name]}</p>;', 'view.tsx'), ['1 index']);
});

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

test('the repository has no plain read of a listed table', () => {
  assert.deepEqual(checkNameKeyedReads(repoRoot), []);
});

test('every listed table matches production source, and the list has no duplicate', () => {
  assert.deepEqual(staleTables(repoRoot), []);
  assert.equal(new Set(NAME_KEYED_TABLES).size, NAME_KEYED_TABLES.length);
});

const temporary = await mkdtemp(join(tmpdir(), 'name-keyed-reads-'));
after(() => rm(temporary, { recursive: true, force: true }));

test('scans production files only and reports a stale list entry', async () => {
  const root = join(temporary, 'repo');
  await mkdir(join(root, 'src', 'lib'), { recursive: true });
  await mkdir(join(root, 'src', 'generated'), { recursive: true });
  await writeFile(
    join(root, 'src', 'lib', 'table.ts'),
    'export const TABLE: Record<string, string> = {};\nexport const read = (k: string) => TABLE[k];\n',
  );
  await writeFile(join(root, 'src', 'lib', 'table.test.ts'), 'TABLE[k];\n');
  await writeFile(join(root, 'src', 'generated', 'out.ts'), 'TABLE[k];\n');
  await writeFile(
    join(root, 'src', 'lib', 'policy.ts'),
    'interface P { resources: Record<string, string> }\nexport const read = (policy: P) => policy.resources;\n',
  );
  assert.deepEqual(
    checkNameKeyedReads(root, ['src'], ['TABLE', 'GONE', 'policy.resources', 'old.resources']),
    [
      'src/lib/table.ts:2 index TABLE[k]',
      'scripts/check-name-keyed-reads.mjs: GONE is listed but matches nothing',
      'scripts/check-name-keyed-reads.mjs: old.resources is listed but matches nothing',
    ],
  );
});

test('runs its check when started through a symlinked directory', async () => {
  // Node resolves the main module's symlinks, so a start guard comparing the
  // path as typed would skip the check here and exit 0 having done nothing
  const link = join(temporary, 'scripts-link');
  await symlink(fileURLToPath(new URL('.', import.meta.url)), link, 'dir');
  const output = execFileSync(process.execPath, [join(link, 'check-name-keyed-reads.mjs')], {
    encoding: 'utf8',
  });
  assert.match(output, /^Name-keyed tables: every read is an own-entry read\.$/m);
});
