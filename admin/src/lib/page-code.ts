/**
 * The code of a page, loaded when the page is first opened. A release replaces the
 * files, so a tab from before it asks for one that is gone. Some engines
 * remember a failed `import()` for the life of the document, and `lazy` always does,
 * so only a reload helps: `PageBoundary` offers it.
 */

/** A page's code could not be loaded; `offline`: the browser had no connection then. */
export class PageCodeError extends Error {
  override name = 'PageCodeError';
  readonly offline = navigator.onLine === false;

  constructor(cause: unknown) {
    super('The code of this page could not be loaded', { cause });
  }
}

/** Run a page's `import()`; whatever goes wrong with it is a {@link PageCodeError}. */
export async function loadPageCode<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    throw new PageCodeError(error);
  }
}
