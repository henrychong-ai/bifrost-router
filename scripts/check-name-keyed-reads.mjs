/**
 * Name-keyed table gate.
 *
 * A module-level lookup table is a plain object, so reading it with a name
 * that arrives at run time (`TABLE[name]`, `name in TABLE`) and happens to be
 * an inherited object member (`constructor`, `__proto__`, `toString`,
 * `hasOwnProperty`, `valueOf`) reads back an inherited function or
 * `Object.prototype` instead of "no entry". Code that then serves it, walks
 * it, calls it or writes to it sends nonsense, throws or changes a global
 * object. Every table in `NAME_KEYED_TABLES` is therefore read only through
 * `ownEntry(table, key)` (`shared/src/types.ts`), never a plain index.
 *
 * This gate parses each production file (the roots and exclusions of
 * `check-boundary-reads.mjs`) with the TypeScript compiler and fails on:
 *
 * - `index`: `TABLE[key]` whose key is not a string, numeric or
 *   substitution-free template literal, in any position, a write included
 *   (`TABLE[key] = v` can set an inherited key such as `__proto__`). The one
 *   exception is the plain target of `=` on an object declared inside the
 *   enclosing function or block (a local table under construction).
 * - `in`: `key in TABLE` whose key is not such a literal.
 *
 * `TABLE` matches a listed entry when its dotted name is the entry or ends
 * with `.` and the entry (`ns.TABLE` for `TABLE`), under parentheses, `!`,
 * `as` and `satisfies`. A literal key is always allowed (it is checked when
 * written). Not seen: a table read through a local alias
 * (`const t = TABLE; t[key]`) or destructuring, a table passed as an
 * argument (so `ownEntry`'s own parameter), `this.TABLE[key]`, and a table
 * reached by an element access (`ns['TABLE'][key]`). Read a listed table
 * through `ownEntry` instead of an alias.
 *
 * The list is explicit and maintained: a table goes on it when any read of it
 * takes a name from a request, a stored record, a file name, a provider
 * answer or a parsed document. Not listed, by decision: tables whose every
 * key is a closed union produced or validated in this code (the dashboard's
 * label and colour tables keyed by a schema-validated action, source, status
 * or type; `BUCKET_BINDINGS`, read only after `isValidR2Bucket`), and tables
 * whose key a fixed regular expression limits to their own names
 * (`NAMED_ENTITIES`, `ATTRIBUTE_ENTITIES`, `VCARD_TEXT_ESCAPES`). Every entry
 * must still match production source, so the list cannot rot silently: a
 * plain entry a declaration or a use, a dotted entry a use of that access.
 *
 *   node scripts/check-name-keyed-reads.mjs   # exits 1 and lists file:line pattern
 */
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { productionFiles, ROOTS } from './check-boundary-reads.mjs';

/** Tables keyed by a name that arrives at run time (see the file comment). */
export const NAME_KEYED_TABLES = [
  // Domains, buckets and files (shared/src/types.ts, mime.ts, link-preview.ts)
  'CLOUDFLARE_ZONE_IDS',
  'R2_BUCKET_CUSTOM_DOMAINS',
  'EXTENSION_MIME_MAP',
  'PREVIEW_SITE_NAMES',
  'PREVIEW_DEFAULT_IMAGES',
  'GALLERY_SITES',
  // The words of a link's address, the name of a preview app (automatic-*.ts)
  'KNOWN_WORDS',
  'LANGUAGES',
  'SHOWN_BY_THE_APP',
  // Audit entries read at the client boundary (shared/src/schemas.ts)
  'MOVED_FROM_KEY',
  // Worker (src/): a URL's bucket, a request's host
  'ALL_BUCKET_BINDINGS',
  'DOMAIN_SERVICE_FALLBACK',
  // MCP server: a JSON-RPC tool name
  'TOOLS',
  // Dashboard: a link's host, a changelog heading
  'PREVIEW_BRAND_BACKGROUNDS',
  'SECTION_BADGE_CLASSES',
];

/** `node` without parentheses, non-null `!`, `as` and `satisfies`. */
function unwrap(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/** `TABLE`, `a.TABLE` or `a.b` as dotted text, else null. */
function dottedName(node) {
  const value = unwrap(node);
  if (ts.isIdentifier(value)) return value.text;
  if (ts.isPropertyAccessExpression(value) && ts.isIdentifier(value.name)) {
    const head = dottedName(value.expression);
    return head === null ? null : `${head}.${value.name.text}`;
  }
  return null;
}

/** Whether `node` names a listed table. */
function isListedTable(node, tables) {
  const name = dottedName(node);
  if (name === null) return false;
  return tables.some(entry => name === entry || name.endsWith(`.${entry}`));
}

/** A key the compiler sees as a fixed name. */
function isLiteralKey(node) {
  const value = unwrap(node);
  return (
    ts.isStringLiteral(value) ||
    ts.isNumericLiteral(value) ||
    ts.isNoSubstitutionTemplateLiteral(value)
  );
}

/** Whether `node` is exactly the target of a plain `=`. */
function isPlainAssignmentTarget(node) {
  let current = node;
  while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
  const parent = current.parent;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === current &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/** Whether `statements` declare `name` with `const`, `let` or `var`. */
function declaresVariable(statements, name) {
  return statements.some(
    statement =>
      ts.isVariableStatement(statement) &&
      statement.declarationList.declarations.some(
        declaration => ts.isIdentifier(declaration.name) && declaration.name.text === name,
      ),
  );
}

/**
 * Whether the identifier `node` names a variable declared inside an enclosing
 * function or block (not at the top of the file): a local object, not a
 * module-level table.
 */
function isLocalVariable(node) {
  const value = unwrap(node);
  if (!ts.isIdentifier(value)) return false;
  for (let scope = value.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (
      (ts.isBlock(scope) || ts.isModuleBlock(scope)) &&
      declaresVariable(scope.statements, value.text)
    ) {
      return true;
    }
    if (
      ts.isFunctionLike(scope) &&
      scope.parameters.some(
        parameter => ts.isIdentifier(parameter.name) && parameter.name.text === value.text,
      )
    ) {
      return true;
    }
  }
  return false;
}

function scriptKind(fileName) {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.[cm]?jsx?$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** Findings `{ line, pattern, text }` in one source text. */
export function findNameKeyedReads(text, fileName = 'source.ts', tables = NAME_KEYED_TABLES) {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(fileName),
  );
  const findings = [];
  const report = (node, pattern) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    findings.push({ line: line + 1, pattern, text: node.getText(source) });
  };
  const visit = node => {
    if (
      ts.isElementAccessExpression(node) &&
      isListedTable(node.expression, tables) &&
      !isLiteralKey(node.argumentExpression) &&
      !(isPlainAssignmentTarget(node) && isLocalVariable(node.expression))
    ) {
      report(node, 'index');
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
      isListedTable(node.right, tables) &&
      !isLiteralKey(node.left)
    ) {
      report(node, 'in');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings.toSorted((a, b) => a.line - b.line || a.pattern.localeCompare(b.pattern));
}

/**
 * Listed entries that match nothing in production source (a stale entry): a
 * plain entry neither declared nor used, a dotted entry never used as that
 * exact access (or one ending in it).
 */
export function staleTables(repoRoot, roots = ROOTS, tables = NAME_KEYED_TABLES) {
  const declared = new Set();
  const used = new Set();
  for (const file of productionFiles(repoRoot, roots)) {
    const text = readFileSync(resolve(repoRoot, file), 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
    const visit = node => {
      if (
        (ts.isVariableDeclaration(node) ||
          ts.isPropertySignature(node) ||
          ts.isPropertyAssignment(node) ||
          ts.isBindingElement(node)) &&
        ts.isIdentifier(node.name)
      ) {
        declared.add(node.name.text);
      }
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        for (const entry of tables) if (isListedTable(node, [entry])) used.add(entry);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return tables.filter(entry => !used.has(entry) && (entry.includes('.') || !declared.has(entry)));
}

/** All findings in the repository, as `file:line pattern text` lines. */
export function checkNameKeyedReads(repoRoot, roots = ROOTS, tables = NAME_KEYED_TABLES) {
  const lines = [];
  for (const file of productionFiles(repoRoot, roots)) {
    const text = readFileSync(resolve(repoRoot, file), 'utf8');
    for (const { line, pattern, text: code } of findNameKeyedReads(text, file, tables)) {
      lines.push(`${file}:${line} ${pattern} ${code}`);
    }
  }
  for (const entry of staleTables(repoRoot, roots, tables)) {
    lines.push(`scripts/check-name-keyed-reads.mjs: ${entry} is listed but matches nothing`);
  }
  return lines;
}

/**
 * Whether this file is the script Node was started with, compared by real
 * path: Node resolves the main module's symlinks, so a comparison with the
 * path as typed is false when the script is started through a symlinked
 * directory, and the gate would pass without running.
 */
function startedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const findings = checkNameKeyedReads(repoRoot);
  if (findings.length > 0) {
    console.error(`Name-keyed tables are read through ownEntry; ${findings.length} finding(s):`);
    for (const finding of findings) console.error(`  ${finding}`);
    console.error('Use ownEntry(table, key) from @bifrost/shared, or fix the list entry.');
    process.exitCode = 1;
  } else {
    console.log('Name-keyed tables: every read is an own-entry read.');
  }
}
