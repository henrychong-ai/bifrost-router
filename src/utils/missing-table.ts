/**
 * Whether a D1 failure is one of `tables` missing (its migration not applied).
 * The message is matched, never logged; the word boundary keeps a table whose
 * name merely starts with one of them out. The cause chain is followed a few
 * levels, since D1 and Drizzle wrap the SQLite error.
 */
export function isMissingTable(error: unknown, tables: readonly string[]): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 3 && current instanceof Error; depth += 1) {
    const { message } = current;
    if (tables.some(table => new RegExp(`\\bno such table: ${table}\\b`).test(message))) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
