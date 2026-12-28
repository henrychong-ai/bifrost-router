// @vitest-environment happy-dom

/**
 * The Storage dialogs work on the version of a file they show. Page, hooks and
 * query client are the dashboard's own; the storage API is a small stand-in that
 * holds one file.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiClientModule from '@/lib/api-client';
import type { R2ObjectInfo, StoredObject } from '@/lib/api-client';

type Storage = typeof ApiClientModule.storageApi;
const api = vi.hoisted(() => ({
  listObjects: vi.fn<Storage['listObjects']>(),
  getObjectMeta: vi.fn<Storage['getObjectMeta']>(),
  uploadObject: vi.fn<Storage['uploadObject']>(),
  updateObjectMetadata: vi.fn<Storage['updateObjectMetadata']>(),
  deleteObject: vi.fn<Storage['deleteObject']>(),
  setComment: vi.fn<Storage['setComment']>(),
  renameObject: vi.fn<Storage['renameObject']>(),
  moveObject: vi.fn<Storage['moveObject']>(),
}));
const toasts = vi.hoisted(() => ({
  success: vi.fn<(text: string) => void>(),
  error: vi.fn<(text: string, options?: object) => void>(),
  warning: vi.fn<(text: string, options?: object) => void>(),
}));

vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://api.example.test' } }));
vi.mock('sonner', () => ({ toast: toasts }));
vi.mock('@/components/pictures-left-warning', () => ({ PicturesLeftWarning: () => null }));
vi.mock('@/components/purge-key-warning', () => ({ PurgeKeyWarning: () => null }));
vi.mock('@/lib/api-client', async importOriginal => {
  const actual = await importOriginal<typeof ApiClientModule>();
  const storageApi = {
    ...actual.storageApi,
    ...api,
    listBuckets: async () =>
      ['files', 'assets'].map(name => ({ name, access: 'read-write' as const })),
  };
  const routes = { ...actual.api.routes, byTarget: async () => [] };
  return { ...actual, storageApi, api: { ...actual.api, storage: storageApi, routes } };
});
vi.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: (props: { children?: React.ReactNode }) => <div>{props.children}</div>,
  DropdownMenuContent: (props: { children?: React.ReactNode }) => <div>{props.children}</div>,
  DropdownMenuTrigger: () => null,
  DropdownMenuItem: (props: { children?: React.ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={props.onClick}>
      {props.children}
    </button>
  ),
}));

import { ApiError } from '@/lib/api-error';
import { queryClient } from '@/lib/query-client';
import { StoragePage } from './storage';

const stored: R2ObjectInfo = {
  key: 'a.css',
  version: 'v1',
  size: 10,
  etag: 'e1',
  uploaded: '2026-12-01T00:00:00.000Z',
  httpMetadata: { contentType: 'text/css', cacheControl: 'max-age=5' },
  comment: 'the note',
};
const listOf = (object: R2ObjectInfo) => ({
  objects: [object],
  delimitedPrefixes: [],
  truncated: false,
});
const changed = () =>
  new ApiError(409, 'a.css was changed', undefined, { code: 'STORE_OBJECT_CHANGED' });

let container: HTMLDivElement;
let root: Root;

const settle = () => act(async () => new Promise(resolve => setTimeout(resolve, 10)));
const button = (text: string) =>
  [...document.body.querySelectorAll('button')].findLast(each => each.textContent?.trim() === text);
async function click(text: string) {
  const found = button(text);
  if (!found) throw new Error(`no button ${text}`);
  await act(async () => found.click());
  await settle();
}
const field = (id: string) => {
  const found = document.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
  if (!found) throw new Error(`no field ${id}`);
  return found;
};
/** Types `value`, as React sees it. */
async function type(id: string, value: string) {
  const input = field(id);
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value);
  await act(async () => input.dispatchEvent(new Event('input', { bubbles: true })));
}
/** Picks `file` in the last file field, as the browser does. */
async function choose(file: File) {
  const input = [...document.body.querySelectorAll<HTMLInputElement>('input[type="file"]')].at(-1);
  if (!input) throw new Error('no file field');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  return input;
}
const notice = () =>
  document.body.querySelector('[data-testid="shown-object-notice"]')?.textContent ?? null;

async function openFile(object: R2ObjectInfo = stored) {
  api.listObjects.mockResolvedValue(listOf(object));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/storage']}>
          <StoragePage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(async () => {
    await settle();
    if (!button('Edit')) throw new Error('not listed yet');
  });
  await click('Edit');
}

const refused = () =>
  new ApiError(409, 'The note changed', undefined, { code: 'STORE_NOTE_CHANGED' });
const conflict = () =>
  document.body.querySelector('[data-testid="note-conflict"]')?.textContent ?? null;
const rename = async () => {
  const name = [...document.body.querySelectorAll('input')].find(each => each.value === 'a.css');
  if (!name) throw new Error('no name field');
  name.id = 'rename-field';
  await type('rename-field', 'b.css');
  await click('Rename');
};
const mark = () => document.body.querySelector('[data-testid="comment-unreadable-indicator"]');

async function saveSettings() {
  await type('edit-content-type', 'text/plain');
  await click('Save Metadata');
}
async function replaceFile() {
  await choose(new File(['x'], 'a.css', { type: 'text/css' }));
  await click('Replace');
}

/** Close the edit dialog. */
async function closeDialog() {
  await act(async () =>
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  await settle();
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  queryClient.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.body.innerHTML = '';
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe('saving file details', () => {
  it('sends the edited field and the version on show, then the version it stored', async () => {
    api.updateObjectMetadata.mockResolvedValueOnce({
      key: 'a.css',
      version: 'v2',
      httpMetadata: { contentType: 'text/css', cacheControl: 'no-cache' },
    });
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');
    expect(api.updateObjectMetadata).toHaveBeenLastCalledWith('files', 'a.css', {
      cacheControl: 'no-cache',
      expectedVersion: 'v1',
    });
    expect(toasts.success).toHaveBeenLastCalledWith('Metadata updated');

    api.updateObjectMetadata.mockResolvedValueOnce({ key: 'a.css', version: 'v3' });
    await type('edit-cache-control', '');
    await click('Save Metadata');
    expect(api.updateObjectMetadata).toHaveBeenLastCalledWith('files', 'a.css', {
      cacheControl: '',
      expectedVersion: 'v2',
    });
    expect(notice()).toBeNull();
  });

  it('keeps what is typed into a field while its save runs', async () => {
    const answer = Promise.withResolvers<StoredObject>();
    api.updateObjectMetadata.mockReturnValueOnce(answer.promise);
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');
    await type('edit-cache-control', 'no-store');
    await act(async () =>
      answer.resolve({ key: 'a.css', version: 'v2', httpMetadata: { cacheControl: 'no-cache' } }),
    );
    await settle();
    expect(field('edit-cache-control').value).toBe('no-store');
  });

  it('holds further writes when the answer does not name the new version', async () => {
    api.updateObjectMetadata.mockResolvedValueOnce({ key: 'a.css' });
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');
    expect(notice()).toContain('What is stored now could not be read.');
    expect(button('Save Metadata')?.disabled).toBe(true);
  });

  it('sends nothing when nothing was edited', async () => {
    await openFile();
    await click('Save Metadata');
    expect(api.updateObjectMetadata).not.toHaveBeenCalled();
  });

  it('shows the current version when the file changed, and keeps what was typed', async () => {
    api.updateObjectMetadata.mockRejectedValueOnce(changed());
    api.getObjectMeta.mockResolvedValue({
      ...stored,
      version: 'v2',
      size: 2048,
      httpMetadata: { contentType: 'text/plain', cacheControl: 'max-age=60' },
      comment: 'a newer note',
    });
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');

    expect(notice()).toContain('This file was changed meanwhile, so nothing was saved.');
    expect(document.body.textContent).toContain('2.0 KB');
    // Typed stays, untouched takes the current value
    expect(field('edit-cache-control').value).toBe('no-cache');
    expect(field('edit-content-type').value).toBe('text/plain');
    expect(field('edit-comment').value).toBe('a newer note');

    api.updateObjectMetadata.mockResolvedValueOnce({ key: 'a.css', version: 'v3' });
    await click('Save Metadata');
    expect(api.updateObjectMetadata).toHaveBeenLastCalledWith('files', 'a.css', {
      cacheControl: 'no-cache',
      expectedVersion: 'v2',
    });
    expect(notice()).toBeNull();
  });

  it('holds further writes until what is stored could be read', async () => {
    api.updateObjectMetadata.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    api.getObjectMeta.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');
    expect(toasts.error).toHaveBeenLastCalledWith(
      expect.stringContaining('Update could not be confirmed: it may have gone through.'),
    );
    expect(notice()).toContain('What is stored now could not be read.');
    expect(button('Save Metadata')?.disabled).toBe(true);

    // It had gone through
    api.getObjectMeta.mockResolvedValueOnce({
      ...stored,
      version: 'v2',
      httpMetadata: { contentType: 'text/css', cacheControl: 'no-cache' },
    });
    await click('Check again');
    expect(notice()).toContain('You now see what is stored');
    expect(button('Save Metadata')?.disabled).toBe(false);
    await click('Save Metadata');
    expect(api.updateObjectMetadata).toHaveBeenCalledTimes(1);
    expect(toasts.success).toHaveBeenLastCalledWith('No changes to save');
  });

  it('says that the file is gone', async () => {
    api.updateObjectMetadata.mockRejectedValueOnce(changed());
    api.getObjectMeta.mockRejectedValueOnce(new ApiError(404, 'Object not found'));
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');
    expect(notice()).toContain('This file is no longer there.');
    expect(button('Save Metadata')?.disabled).toBe(true);
  });
});

describe('replacing a file', () => {
  it('names the version on show, and keeps the type of a file the browser does not know', async () => {
    const answer: StoredObject = { ...stored, version: 'v2', size: 5 };
    api.uploadObject.mockResolvedValue(answer);
    await openFile();
    await choose(new File(['x'], 'a.unknown'));
    await click('Replace');
    const [bucket, file, key, options] = api.uploadObject.mock.lastCall ?? [];
    expect([bucket, file?.type, key]).toEqual(['files', 'text/css', 'a.css']);
    expect(options).toEqual({ overwrite: true, expectedVersion: 'v1' });

    await choose(new File(['y'], 'b.txt', { type: 'text/plain' }));
    await click('Replace');
    expect(api.uploadObject.mock.lastCall?.[1].type).toBe('text/plain');
    expect(api.uploadObject.mock.lastCall?.[3]).toMatchObject({ expectedVersion: 'v2' });
  });

  it.each([
    ['refused', changed(), 'This file was changed meanwhile'],
    ['unclear', new TypeError('Failed to fetch'), 'You now see what is stored'],
  ])('shows the file as it is after a %s one, and keeps the choice', async (_how, error, text) => {
    api.uploadObject.mockRejectedValueOnce(error);
    api.getObjectMeta.mockResolvedValue({ ...stored, version: 'v2' });
    await openFile();
    await replaceFile();
    expect(notice()).toContain(text);
    api.uploadObject.mockResolvedValueOnce({ ...stored, version: 'v3' });
    await click('Replace');
    expect(api.uploadObject.mock.lastCall?.[3]).toMatchObject({ expectedVersion: 'v2' });
  });

  it('drops an earlier choice when the next file is over the limit', async () => {
    await openFile();
    await choose(new File(['x'], 'small.css'));
    expect(button('Replace')?.disabled).toBe(false);
    const huge = new File(['x'], 'huge.css');
    Object.defineProperty(huge, 'size', { value: 101 * 1024 * 1024 });
    await choose(huge);
    expect(toasts.error).toHaveBeenLastCalledWith('File exceeds 100MB limit');
    expect(button('Replace')?.disabled).toBe(true);
  });
});

describe('the note', () => {
  it('that could not be read is not shown as empty, and can be read again', async () => {
    const { comment: _none, ...rest } = stored;
    api.getObjectMeta.mockResolvedValue(stored);
    await openFile({ ...rest, commentUnreadable: true });
    expect(document.body.querySelector('#edit-comment')).toBeNull();
    expect(button('Save Comment')).toBeUndefined();
    expect(document.body.querySelector('[data-testid="note-unreadable"]')).not.toBeNull();

    await click('Try again');
    expect(field('edit-comment').value).toBe('the note');
  });

  it('that could still not be read leaves the keyboard focus on its button', async () => {
    const { comment: _none, ...rest } = stored;
    await openFile({ ...rest, commentUnreadable: true });
    const reading = Promise.withResolvers<never>();
    api.getObjectMeta.mockClear();
    api.getObjectMeta.mockReturnValueOnce(reading.promise);
    const again = button('Try again');
    again?.focus();
    await click('Try again');
    expect(again?.textContent).toBe('Reading...');
    expect(again?.getAttribute('aria-disabled')).toBe('true');
    // happy-dom leaves the focus on a disabled button; a browser does not
    expect(again?.disabled).toBe(false);
    await click('Reading...');
    expect(api.getObjectMeta).toHaveBeenCalledTimes(1);
    await act(async () => reading.reject(new Error('down')));
    expect(document.activeElement).toBe(again);
    expect(again?.getAttribute('aria-disabled')).toBe('false');
  });

  it('is saved once: the button rests until the text changes again', async () => {
    api.setComment.mockResolvedValue({
      bucket: 'files',
      key: 'a.css',
      comment: 'new',
      commentUpdatedBy: 'u',
      commentUpdatedAt: 1,
    });
    await openFile();
    await type('edit-comment', '  new ');
    await click('Save Comment');
    expect(api.setComment).toHaveBeenCalledWith('files', 'a.css', 'new', 'the note');
    expect(button('Save Comment')?.disabled).toBe(true);
  });
});

describe('a note somebody else changed', () => {
  it('is shown beside what was typed, and replaced only on a second save', async () => {
    api.setComment.mockRejectedValueOnce(refused());
    api.getObjectMeta.mockResolvedValue({ ...stored, comment: 'theirs' });
    await openFile();
    await type('edit-comment', 'mine');
    await click('Save Comment');
    expect(field('edit-comment').value).toBe('mine');
    expect(conflict()).toContain('It now says: “theirs”.');

    api.setComment.mockResolvedValueOnce({
      bucket: 'files',
      key: 'a.css',
      comment: 'mine',
      commentUpdatedBy: 'u',
      commentUpdatedAt: 1,
    });
    await click('Save Comment');
    expect(api.setComment).toHaveBeenLastCalledWith('files', 'a.css', 'mine', 'theirs');
    expect(conflict()).toBeNull();
  });

  it('that was removed is named as removed, and expected as none', async () => {
    api.setComment.mockRejectedValue(refused());
    const { comment: _none, ...rest } = stored;
    api.getObjectMeta.mockResolvedValue(rest);
    await openFile();
    await type('edit-comment', 'mine');
    await click('Save Comment');
    expect(conflict()).toContain('This note was removed meanwhile.');
    await click('Save Comment');
    expect(api.setComment).toHaveBeenLastCalledWith('files', 'a.css', 'mine', null);
  });

  it('keeps what was typed when the current one cannot be read', async () => {
    api.setComment.mockRejectedValue(refused());
    api.getObjectMeta.mockRejectedValue(new TypeError('Failed to fetch'));
    await openFile();
    await type('edit-comment', 'mine');
    await click('Save Comment');
    expect(field('edit-comment').value).toBe('mine');
    expect(conflict()).toBeNull();
    expect(button('Save Comment')?.disabled).toBe(false);
  });
});

describe('a note that changed while something else was saved', () => {
  const theirs = { ...stored, version: 'v2', comment: 'theirs' };
  const mineSaved = {
    bucket: 'files',
    key: 'a.css',
    comment: 'mine',
    commentUpdatedBy: 'u',
    commentUpdatedAt: 1,
  };

  it.each<[string, Error, () => Promise<void>]>([
    ['a refused Save Metadata', changed(), saveSettings],
    ['an unclear Save Metadata', new TypeError('Failed to fetch'), saveSettings],
    ['a refused Replace', changed(), replaceFile],
    ['an unclear Replace', new TypeError('Failed to fetch'), replaceFile],
  ])('is shown after %s before a save can replace it', async (_what, error, write) => {
    api.updateObjectMetadata.mockRejectedValue(error);
    api.uploadObject.mockRejectedValue(error);
    api.getObjectMeta.mockResolvedValue(theirs);
    await openFile();
    await type('edit-comment', 'mine');
    await write();
    expect(field('edit-comment').value).toBe('mine');
    expect(conflict()).toContain('It now says: “theirs”.');

    api.setComment.mockResolvedValue(mineSaved);
    await click('Save Comment');
    expect(api.setComment).toHaveBeenLastCalledWith('files', 'a.css', 'mine', 'theirs');
    expect(conflict()).toBeNull();
  });

  it('is shown after Check again as well', async () => {
    api.updateObjectMetadata.mockRejectedValue(new TypeError('Failed to fetch'));
    api.getObjectMeta.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openFile();
    await type('edit-comment', 'mine');
    await saveSettings();
    expect(conflict()).toBeNull();
    api.getObjectMeta.mockResolvedValue(theirs);
    await click('Check again');
    expect(conflict()).toContain('It now says: “theirs”.');
  });

  it('is left alone when it did not change', async () => {
    api.updateObjectMetadata.mockRejectedValue(changed());
    api.getObjectMeta.mockResolvedValue({ ...stored, version: 'v2' });
    await openFile();
    await type('edit-comment', 'mine');
    await saveSettings();
    expect(conflict()).toBeNull();
  });

  it('stays as it was shown when the new look could not read it', async () => {
    const { comment: _none, ...rest } = stored;
    api.updateObjectMetadata.mockRejectedValue(changed());
    api.getObjectMeta.mockResolvedValue({ ...rest, version: 'v2', commentUnreadable: true });
    await openFile();
    await saveSettings();
    expect(notice()).toContain('This file was changed meanwhile');
    expect(field('edit-comment').value).toBe('the note');
    api.setComment.mockRejectedValue(refused());
    await type('edit-comment', 'mine');
    await click('Save Comment');
    expect(api.setComment).toHaveBeenLastCalledWith('files', 'a.css', 'mine', 'the note');
    // Nor does a refused save of it take the unread one for none
    expect(conflict()).toBeNull();
    await click('Save Comment');
    expect(api.setComment).toHaveBeenLastCalledWith('files', 'a.css', 'mine', 'the note');
  });
});

describe('a note whose file changed', () => {
  it.each([
    ['refused', changed(), 'This file was changed meanwhile'],
    [
      'unclear',
      new ApiError(500, 'x', undefined, { code: 'STORE_WRITE_UNCONFIRMED' }),
      'You now see what is stored',
    ],
  ])('shows the file as it is after a %s save, and keeps the text', async (_how, error, text) => {
    api.setComment.mockRejectedValueOnce(error);
    api.getObjectMeta.mockResolvedValue({ ...stored, version: 'v2', size: 2048 });
    await openFile();
    await type('edit-comment', 'mine');
    await click('Save Comment');
    expect(notice()).toContain(text);
    expect(document.body.textContent).toContain('2.0 KB');
    expect(field('edit-comment').value).toBe('mine');
  });
});

describe('a file that came without a version', () => {
  const { version: _version, ...unversioned } = stored;

  it('is not changed, and the form says why', async () => {
    api.getObjectMeta.mockResolvedValue(unversioned);
    await openFile(unversioned);
    await type('edit-cache-control', 'no-cache');
    await type('edit-comment', 'mine');
    await choose(new File(['x'], 'a.css'));
    expect(notice()).toContain('The server did not say which version of this file it is');
    for (const write of [
      'Save Comment',
      'Save Metadata',
      'Replace',
      'Rename',
      'Move to another bucket',
    ]) {
      expect([write, button(write)?.disabled]).toEqual([write, true]);
    }
    // Still none after another look
    await click('Check again');
    expect(notice()).toContain('The server did not say which version');
    api.getObjectMeta.mockResolvedValue(stored);
    await click('Check again');
    expect(button('Save Metadata')?.disabled).toBe(false);
  });

  it('is not deleted', async () => {
    await openFile(unversioned);
    await closeDialog();
    await click('Delete');
    expect(document.body.querySelector('[data-testid="delete-unversioned"]')).not.toBeNull();
    expect(button('Delete')?.disabled).toBe(true);
  });
});

/** What makes a toast stay until it is closed. */
const stays = { duration: Number.POSITIVE_INFINITY, closeButton: true };

describe('renaming and moving', () => {
  it.each([
    ['another write runs', () => new Promise<never>(() => {})],
    ['what is stored is not known', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('wait while %s', async (_why, outcome) => {
    api.updateObjectMetadata.mockImplementation(outcome);
    api.getObjectMeta.mockRejectedValue(new TypeError('Failed to fetch'));
    await openFile();
    await type('edit-cache-control', 'no-cache');
    await click('Save Metadata');
    await rename();
    expect(api.renameObject).not.toHaveBeenCalled();
    expect(button('Rename')?.disabled).toBe(true);
    expect(button('Move to another bucket')?.disabled).toBe(true);
  });

  it('that did not finish leave their text until it is closed', async () => {
    const text = 'The file was copied to b.css, but the original a.css could not be deleted.';
    api.renameObject.mockRejectedValue(
      new ApiError(500, text, undefined, { code: 'STORE_MOVE_INCOMPLETE' }),
    );
    await openFile();
    await rename();
    expect(toasts.error).toHaveBeenLastCalledWith(text, stays);

    api.renameObject.mockRejectedValue(new ApiError(409, 'Destination already exists'));
    await click('Rename');
    expect(toasts.error).toHaveBeenLastCalledWith(
      'Rename failed: Destination already exists',
      undefined,
    );
  });

  it('say so after a move too', async () => {
    const noteWarning = 'Its note was not carried to the new file. The note was: "the note"';
    api.moveObject.mockResolvedValue({ key: 'a.css', noteWarning });
    await openFile();
    await click('Move to another bucket');
    await click('Move');
    expect(toasts.warning).toHaveBeenLastCalledWith(noteWarning, stays);
  });

  it('say that the note was not carried, until it is closed', async () => {
    const noteWarning = 'Its note was not carried to the new file. The note was: "the note"';
    api.renameObject.mockResolvedValue({ key: 'b.css', noteWarning });
    await openFile();
    await rename();
    expect(toasts.warning).toHaveBeenLastCalledWith(noteWarning, stays);
  });
});

describe('the list', () => {
  it('marks a file whose note could not be read, and only that one', async () => {
    await openFile();
    expect(mark()).toBeNull();
    const { comment: _none, ...rest } = stored;
    api.listObjects.mockResolvedValue(listOf({ ...rest, commentUnreadable: true }));
    await act(async () => queryClient.invalidateQueries({ queryKey: ['storage'] }));
    await settle();
    expect(mark()).not.toBeNull();
  });
});

describe('deleting from the list', () => {
  it('names the version of the row, and starts again from the reloaded list', async () => {
    api.deleteObject.mockRejectedValueOnce(changed());
    await openFile();
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    await settle();
    const reads = api.listObjects.mock.calls.length;
    await click('Delete');
    await click('Delete');
    expect(api.deleteObject).toHaveBeenCalledWith('files', 'a.css', 'v1');
    expect(toasts.error).toHaveBeenLastCalledWith('Delete failed: a.css was changed');
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    expect(api.listObjects.mock.calls.length).toBeGreaterThan(reads);
  });
});

describe('a delete without a clear answer', () => {
  it('closes its question, because the row may be gone', async () => {
    api.deleteObject.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await openFile();
    await closeDialog();
    await click('Delete');
    await click('Delete');
    expect(toasts.error).toHaveBeenLastCalledWith(
      expect.stringContaining('Delete could not be confirmed'),
    );
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

describe('uploading', () => {
  it('refuses a picked name with a hidden character, and starts empty each time', async () => {
    await openFile();
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    await settle();
    await click('Upload');
    await choose(new File(['x'], 'x\u202Egpj.exe'));
    expect(document.body.textContent).toContain(
      'A new R2 key must not contain control or text-direction characters',
    );
    expect(button('Upload')?.disabled).toBe(true);
    await click('Cancel');
    await click('Upload');
    expect(field('upload-key').value).toBe('');
  });

  it('passes on the warning about the note of the new file', async () => {
    const noteWarning = 'The file was stored. It may show the note of an earlier file: check it.';
    api.uploadObject.mockResolvedValue({ key: 'b.css', noteWarning });
    await openFile();
    await closeDialog();
    await click('Upload');
    await choose(new File(['x'], 'b.css'));
    await click('Upload');
    expect(toasts.warning).toHaveBeenLastCalledWith(noteWarning, stays);
  });
});
