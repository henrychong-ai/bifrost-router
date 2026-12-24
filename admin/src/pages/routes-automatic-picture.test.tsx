// @vitest-environment happy-dom

/**
 * The picture of a link's file in the route dialog: when it is drawn, the question
 * before it becomes public, that one question takes one answer, and what is written.
 * Drawing and storing it are stubbed (`automatic-picture.test.ts` has them), as are the
 * data hooks.
 */
import {
  automaticPictureKey,
  PREVIEW_DEFAULT_IMAGES,
  type PreviewDefaultImages,
} from '@bifrost/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as QuestionModule from '@/components/save-with-picture-dialog';
import type * as DebounceModule from '@/hooks/use-debounce';
import type * as ApiClientModule from '@/lib/api-client';
import { ApiError } from '@/lib/api-error';
import type * as AutomaticPictureModule from '@/lib/automatic-picture';
import type { Route } from '@/lib/schemas';

const mock = vi.hoisted(() => () => vi.fn<(...args: unknown[]) => unknown>());
const state = vi.hoisted(() => ({
  /** What the form's read of its file answers, or none yet. */
  objectMeta: undefined as { etag?: string; httpMetadata?: { contentType?: string } } | undefined,
  /** Renders the page again, as an answer of the network does. */
  rerender: () => {},
  realDebounce: false,
  route: undefined as Route | undefined,
  make: mock(),
  store: mock(),
  removed: mock(),
  create: mock(),
  update: mock(),
  migrate: mock(),
  toast: { success: mock(), error: mock(), warning: mock(), info: mock() },
  // The question's latest props: a dialog that is closing can still call them
  question: undefined as
    | React.ComponentProps<typeof QuestionModule.SaveWithPictureDialog>
    | undefined,
}));

const write = vi.hoisted(() => (mutateAsync: unknown) => () => ({ mutateAsync, isPending: false }));

vi.mock('@/lib/automatic-picture', async original => ({
  ...(await original<typeof AutomaticPictureModule>()),
  makeAutomaticPicture: state.make,
}));
vi.mock('@/env', () => ({ env: { API_ORIGIN: 'https://api.example.test' } }));
// What storing answers: the stored picture, or null for a refusal
vi.mock('@/lib/api-client', async original => {
  const real = await original<typeof ApiClientModule>();
  const storage = {
    ...real.storageApi,
    uploadObject: async (
      bucket: string,
      _file: File,
      key: string,
      { pictureOf, signal }: { pictureOf: string; signal: AbortSignal },
    ) => {
      const answer = await state.store({ of: pictureOf, bucket, key }, signal);
      const stored = answer as { version?: string } | null;
      if (stored?.version) return { key, version: stored.version };
      const code = stored ? 'STORE_OBJECT_EXISTS' : 'STORE_OBJECT_CHANGED';
      throw new ApiError(409, code, undefined, { code });
    },
    deleteObject: state.removed,
  };
  return { ...real, storageApi: storage, api: { ...real.api, storage } };
});
vi.mock('@/components/save-with-picture-dialog', async original => {
  const real = await original<typeof QuestionModule>();
  return {
    ...real,
    SaveWithPictureDialog: (
      props: React.ComponentProps<typeof QuestionModule.SaveWithPictureDialog>,
    ) => {
      state.question = props;
      return <real.SaveWithPictureDialog {...props} />;
    },
  };
});
vi.mock('@/hooks', async () => {
  const { useDebounce } = await vi.importActual<typeof DebounceModule>('@/hooks/use-debounce');
  return {
    routeKeys: { list: (...args: unknown[]) => ['routes', ...args] },
    useRoutes: () => ({
      data: { routes: [], invalidRoutes: [], total: 0, offset: 0, hasMore: false },
      isLoading: false,
    }),
    useCreateRoute: write(state.create),
    useUpdateRoute: write(state.update),
    useMigrateRoute: write(state.migrate),
    useDeleteRoute: write(undefined),
    useToggleRoute: write(undefined),
    useTransferRoute: write(undefined),
    useCreateQr: write(undefined),
    useQrCodes: () => ({ data: undefined }),
    useObjectMeta: (bucket: string, key: string) => ({
      data: bucket && key ? state.objectMeta : undefined,
      error: null,
    }),
    useDebounce: (value: unknown, ms: number) => {
      const settled = useDebounce(value, ms);
      return state.realDebounce ? settled : value;
    },
    usePrefetchAllDomainRoutes: () => undefined,
    usePendingRouteView: () => ({
      version: 0,
      project: (list: unknown) => list,
      projectRows: (rows: unknown) => rows,
    }),
    usePendingRouteAdmission: () => ({ version: 0, isPending: () => false }),
  };
});
vi.mock('@/context', () => ({
  SUPPORTED_DOMAINS: ['example.com', 'links.example.com'],
  useRoutesFilters: () => ({ filters: {}, setFilters: () => {} }),
}));
vi.mock('@/components/link-preview', () => ({ LinkPreview: () => null }));
vi.mock('@/components/preview-image-maker', () => ({ PreviewImageMaker: () => null }));
vi.mock('sonner', () => ({ toast: state.toast }));

import { QUESTION_STILL_MS } from '@/components/save-with-picture-dialog';
import {
  useAutomaticCards,
  useAutomaticPictures,
  usePreviewBuckets,
} from '@/lib/preview-buckets.fixture';
import { PREVIEW_MAKER_TEXT, PreviewMakerError } from '@/lib/preview-image';
import { RoutesPage } from './routes';

const DOMAINS = ['example.com', 'links.example.com'];
usePreviewBuckets();
const showCards = useAutomaticCards();
const allowPictures = useAutomaticPictures();
const images = PREVIEW_DEFAULT_IMAGES as Record<string, PreviewDefaultImages[string]>;
const shipped = { ...images };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  for (const each of [
    state.make,
    state.store,
    state.removed,
    state.create,
    state.update,
    state.migrate,
    ...Object.values(state.toast),
  ]) {
    each.mockReset();
  }
  state.create.mockResolvedValue({});
  state.removed.mockResolvedValue(undefined);
  state.update.mockResolvedValue({});
  // The Worker answers the moved route with the edit applied (one write)
  state.migrate.mockImplementation(async sent => {
    const { newPath, updates } = sent as { newPath: string; updates: object };
    return { ...state.route, path: newPath, ...updates };
  });
  state.realDebounce = false;
  state.question = undefined;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  for (const host of DOMAINS) Reflect.deleteProperty(images, host);
  Object.assign(images, shipped);
});

function Page() {
  const [, setCount] = useState(0);
  useEffect(() => {
    Object.assign(state, { rerender: () => setCount(count => count + 1) });
  }, []);
  return <RoutesPage />;
}

async function render(entry: { pathname: string; state?: unknown } = { pathname: '/routes' }) {
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[entry]}>
          <Page />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

/** The page with the edit dialog open on the route (navigation hand-off). */
const openEdit = () => render({ pathname: '/routes', state: { editRoute: state.route } });

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    each => each.textContent?.trim() === label,
  );
const click = (label: string) => act(async () => button(label)?.click());
const submit = () =>
  act(async () => document.querySelector<HTMLFormElement>('[role="dialog"] form')?.requestSubmit());

async function typeInto(id: string, value: string) {
  const element = document.querySelector<HTMLInputElement>(`#${id}`);
  expect(element, `input ${id}`).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(element, value);
    element?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Pick an option in the open dialog's Radix select labelled `label`. */
async function pick(label: string, option: string) {
  const dialog = document.querySelector('[role="dialog"]');
  const labelNode = [...(dialog?.querySelectorAll('label') ?? [])].find(
    node => node.textContent?.trim() === label,
  );
  const trigger = labelNode?.parentElement?.querySelector<HTMLElement>('[role="combobox"]');
  expect(trigger, `select ${label}`).not.toBeNull();
  await act(async () =>
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    ),
  );
  const item = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    node => node.textContent?.trim() === option,
  );
  expect(item, `option ${option}`).toBeDefined();
  await act(async () => item?.click());
}

const pdf = () => ({ etag: 'e1', httpMetadata: { contentType: 'application/pdf' } });

/** Whether the question before a save with a picture is there. */
const asks = () => document.body.textContent?.includes('This picture becomes public') ?? false;

const large = () => document.querySelector<HTMLImageElement>('img[alt^="For the card"]');

/** The question has stood still: that time is none here. */
const standStill = () => act(() => new Promise(resolve => setTimeout(resolve, 2)));

/** Answers it: with the picture once that has loaded, or without. */
const saveWith = async (label = 'Save with this picture') => {
  await act(async () => large()?.dispatchEvent(new Event('load')));
  await standStill();
  await click(label);
};

const saveWithout = async (label = 'Save without it') => {
  await standStill();
  await click(label);
};

/** The picture is on the form's own card: the way to take it off is there. */
const strip = () => button('Leave the picture out') ?? null;

const choose = (id: string, value: string) =>
  act(async () => {
    const element = document.getElementById(id) as HTMLSelectElement;
    element.value = value;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });

/** A create dialog on a PDF, as somebody fills it in. */
async function openCreate() {
  await render();
  await click('New Route');
  await pick('Type', 'R2');
  await typeInto('path', '/new-briefing');
  await typeInto('target', 'docs/new.pdf');
}

const created = () => state.create.mock.calls.map(([call]) => (call as { data: object }).data);

const updated = () => state.update.mock.calls.map(([call]) => (call as { data: object }).data);

/** A drawing that ends when told. */
const drawing = () => {
  let end: { give: (made: object) => void; fail: (error: Error) => void } | undefined;
  state.make.mockReturnValue(
    new Promise((give, fail) => {
      end = { give, fail };
    }),
  );
  return () => end!;
};

/** A storing that ends when told, with what it stored. */
function storing() {
  const { promise, resolve } = Promise.withResolvers<object>();
  state.store.mockReturnValue(promise);
  return resolve;
}

/** An edit to another path and another file, up to the one question. */
async function askToMove() {
  await openEdit();
  await typeInto('path', '/new-link');
  await typeInto('target', 'docs/other.pdf');
  await submit();
}

const moved = () => state.migrate.mock.calls.map(([call]) => (call as { updates: object }).updates);

const times = (text: string) => (document.body.textContent ?? '').split(text).length - 1;

const changedElsewhere = () =>
  new ApiError(409, 'Changed', undefined, { code: 'ROUTE_SOURCE_CHANGED' });

describe('the picture of the file in the route dialog', () => {
  const KEY = 'previews/auto/v2-0123456789abcdef-fafafa-0123456789abcdef.jpg';
  const IMAGE = { previewImageBucket: 'files', previewImageKey: KEY };
  const PLAIN = {
    path: '/report-link',
    type: 'r2',
    target: 'docs/report-link.pdf',
    bucket: 'files',
    enabled: true,
    domain: 'example.com',
    createdAt: 1,
    updatedAt: 1,
  } as Route;
  const picture = {
    of: 'docs/new.pdf',
    bucket: 'files',
    key: KEY,
    image: new Blob(['jpeg']),
  };
  const STORED = { bucket: 'files', key: KEY, version: 'v1' };

  beforeEach(() => {
    state.objectMeta = pdf();
    state.route = PLAIN;
    // An automatic card needs a default image on its domain
    for (const host of DOMAINS) {
      images[host] = { bucket: 'assets', key: 'previews/default.png', width: 1200, height: 630 };
      showCards(host);
      allowPictures(host);
    }
    state.make.mockResolvedValue(picture);
    state.store.mockResolvedValue(STORED);
    const timer = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((run, ms = 0) => {
      // The limits and later removals never come here
      if (ms >= 2000) return timer(() => {}, 0);
      return timer(run, ms === QUESTION_STILL_MS ? 0 : ms);
    });
    let made = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:picture-${(made += 1)}`);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('a new link: drawn, asked about on Save, stored, then named in the one write', async () => {
    await openCreate();
    expect(button('Leave the picture out')).toBeTruthy();
    await submit();
    expect(asks()).toBe(true);
    expect(large()?.src).toMatch(/^blob:picture-/);
    expect(state.store).not.toHaveBeenCalled();
    expect(state.create).not.toHaveBeenCalled();
    // Again, by Enter or a second press: nothing more
    await submit();
    expect(state.create).not.toHaveBeenCalled();
    await saveWith();
    const { of, bucket, key } = picture;
    expect(state.store).toHaveBeenCalledWith({ of, bucket, key }, expect.any(AbortSignal));
    expect(created()).toEqual([expect.objectContaining(IMAGE)]);
    expect(created()[0]).not.toHaveProperty('previewTitle', expect.any(String));
    expect(asks()).toBe(false);
    expect(state.toast.warning).not.toHaveBeenCalled();
  });

  it('without it: at once, nothing is stored', async () => {
    await openCreate();
    await submit();
    await saveWithout();
    expect(created()).toHaveLength(1);
    expect(created()[0]).not.toHaveProperty('previewImageKey', expect.any(String));
    expect(state.store).not.toHaveBeenCalled();
    expect(state.toast.warning).not.toHaveBeenCalled();
  });

  it('left out in the form, no question comes', async () => {
    await openCreate();
    await click('Leave the picture out');
    await submit();
    expect(asks()).toBe(false);
    expect(created()).toHaveLength(1);
  });

  it('closed with the form, nothing is stored; the drawing ends', async () => {
    state.make.mockReturnValue(new Promise(() => {}));
    await openCreate();
    const signal = state.make.mock.calls.at(-1)?.[2] as AbortSignal;
    await click('Cancel');
    expect(signal.aborted).toBe(true);
    expect(state.store).not.toHaveBeenCalled();
  });

  describe('saved before the picture is there', () => {
    it('is asked while it is drawn; without it works at once', async () => {
      drawing();
      await openCreate();
      await submit();
      expect(document.body.textContent).toContain('Drawing the picture…');
      expect(button('Save with this picture')?.getAttribute('aria-disabled')).toBe('true');
      await saveWithout();
      expect(created()).toHaveLength(1);
    });

    it('comes into the open question', async () => {
      const end = drawing();
      await openCreate();
      await submit();
      await act(async () => end().give(picture));
      expect(state.create).not.toHaveBeenCalled();
      await saveWith();
      expect(created()).toEqual([expect.objectContaining(IMAGE)]);
    });

    it('fails: saved without, and said', async () => {
      const end = drawing();
      await openCreate();
      await submit();
      await act(async () => end().fail(new PreviewMakerError(PREVIEW_MAKER_TEXT.pageBlank)));
      expect(created()).toHaveLength(1);
      expect(created()[0]).not.toHaveProperty('previewImageKey', expect.any(String));
      expect(state.toast.warning).toHaveBeenCalledTimes(1);
      expect(asks()).toBe(false);
    });

    it.each<[string, string, object, boolean, number]>([
      ['a PDF by its name', 'docs/new.pdf', pdf(), true, 0],
      ['no kind by its name, a PDF as stored', 'docs/new', pdf(), true, 0],
      ['no kind by its name, another as stored', 'docs/new', { httpMetadata: {} }, false, 1],
    ])('while the details are read: %s', async (_label, target, meta, comes, saved) => {
      state.objectMeta = undefined;
      await openCreate();
      await typeInto('target', target);
      await submit();
      expect(document.body.textContent).toContain('Drawing the picture…');
      expect(state.create).not.toHaveBeenCalled();
      state.objectMeta = meta;
      // The page reads it: any render does here
      await act(async () => state.rerender());
      expect(asks()).toBe(comes);
      expect(created()).toHaveLength(saved);
      expect(state.toast.warning).not.toHaveBeenCalled();
    });

    it('a file that is another kind by its name is not waited for', async () => {
      state.objectMeta = undefined;
      await openCreate();
      await typeInto('target', 'docs/new.zip');
      await submit();
      expect(asks()).toBe(false);
      expect(created()).toHaveLength(1);
    });
  });

  it('one that could not be made: saved without, and said', async () => {
    state.make.mockRejectedValue(new PreviewMakerError(PREVIEW_MAKER_TEXT.pageBlank));
    await openCreate();
    expect(document.body.textContent).toContain(PREVIEW_MAKER_TEXT.pageBlank);
    await submit();
    expect(created()).toHaveLength(1);
    expect(state.toast.warning).toHaveBeenCalledTimes(1);
  });

  it('not stored in time: the link is saved without it', async () => {
    state.store.mockResolvedValue(null);
    await openCreate();
    await submit();
    await saveWith();
    expect(created()).toHaveLength(1);
    expect(created()[0]).not.toHaveProperty('previewImageKey', expect.any(String));
    expect(state.toast.warning).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Promise<void>, string[]]>([
    ['the form', () => click('Cancel'), []],
    [
      'the file',
      async () => {
        state.objectMeta = { ...pdf(), etag: 'e2' };
        await act(async () => state.rerender());
      },
      ['The file or the link changed meanwhile, so nothing was saved.'],
    ],
  ])('%s gone or changed while it is stored: nothing is written', async (_label, change, says) => {
    const done = storing();
    await openCreate();
    await submit();
    await saveWith();
    expect(document.body.textContent).toContain('Storing the picture…');
    const signal = state.store.mock.calls[0]?.[1] as AbortSignal;
    await change();
    expect(signal.aborted).toBe(true);
    expect(asks()).toBe(false);
    await act(async () => done(STORED));
    expect(state.create).not.toHaveBeenCalled();
    expect(state.toast.info.mock.calls.flat()).toEqual(says);
  });

  it('closed while it is stored: that ends at once, and nothing is written', async () => {
    const done = storing();
    await openCreate();
    await submit();
    await saveWith();
    const signal = state.store.mock.calls[0]?.[1] as AbortSignal;
    await act(async () => state.question?.onClose());
    expect(signal.aborted).toBe(true);
    await act(async () => done(STORED));
    expect(asks()).toBe(false);
    expect(state.create).not.toHaveBeenCalled();
  });

  describe('one question takes one answer, also while it closes', () => {
    type Question = NonNullable<typeof state.question>;
    const withIt = (question: Question) => question.onWith(picture);
    const withoutIt = (question: Question) => question.onWithout();
    const close = (question: Question) => question.onClose();
    it.each<[string, (question: Question) => void, (question: Question) => void, number, number]>([
      ['closed, then with', close, withIt, 0, 0],
      ['closed, then without', close, withoutIt, 0, 0],
      ['without, then with', withoutIt, withIt, 0, 1],
      ['with twice', withIt, withIt, 1, 1],
      ['with, then without', withIt, withoutIt, 1, 1],
      ['without twice', withoutIt, withoutIt, 0, 1],
    ])('%s', async (_label, first, second, stored, written) => {
      await openCreate();
      await submit();
      const question = state.question!;
      await act(async () => {
        first(question);
        second(question);
      });
      await act(async () => second(state.question!));
      expect(state.store).toHaveBeenCalledTimes(stored);
      expect(created()).toHaveLength(written);
    });

    it('nor when the file changed under it', async () => {
      await openCreate();
      await submit();
      state.objectMeta = { ...pdf(), etag: 'e2' };
      await act(async () => state.rerender());
      await act(async () => {
        withIt(state.question!);
        withoutIt(state.question!);
      });
      expect([state.store.mock.calls, state.create.mock.calls]).toEqual([[], []]);
    });
  });

  it('refused with it and then saved without: what the first try stored goes again', async () => {
    state.create.mockRejectedValueOnce(new ApiError(409, 'address taken'));
    await openCreate();
    await submit();
    await saveWith();
    expect(state.removed).not.toHaveBeenCalled();
    await submit();
    await saveWithout();
    expect(created()).toHaveLength(2);
    expect(state.removed.mock.calls).toEqual([['files', KEY, 'v1']]);
  });

  it('refused with it, and then the form is closed: it goes', async () => {
    state.create.mockRejectedValueOnce(new ApiError(409, 'address taken'));
    await openCreate();
    await submit();
    await saveWith();
    expect(state.removed).not.toHaveBeenCalled();
    await click('Cancel');
    expect(state.removed.mock.calls).toEqual([['files', KEY, 'v1']]);
  });

  it('saved with it, it stays when the form closes', async () => {
    await openCreate();
    await submit();
    await saveWith();
    expect(document.querySelector('#target')).toBeNull();
    expect(state.removed).not.toHaveBeenCalled();
  });

  describe('the form is closed while the link is being written with it', () => {
    const writes: [string, typeof state.create, () => Promise<void>][] = [
      [
        'a new link',
        state.create,
        async () => {
          await openCreate();
          await submit();
          await saveWith();
        },
      ],
      [
        'an edit',
        state.update,
        async () => {
          await openEdit();
          await typeInto('target', 'docs/other.pdf');
          await submit();
          await saveWith();
        },
      ],
      [
        'a move',
        state.migrate,
        async () => {
          await askToMove();
          await saveWith('Migrate with this picture');
        },
      ],
    ];
    const closings: [string, () => Promise<void>][] = [
      ['Cancel', () => click('Cancel')],
      [
        'Escape',
        () =>
          act(async () => {
            const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
            document.dispatchEvent(key);
          }),
      ],
      ['leaving the page', () => act(async () => root.unmount())],
    ];
    const cases = writes.flatMap(([what, sent, save]) =>
      closings.map(([how, close]) => ({ what, how, sent, save, close })),
    );
    const PATHS = { path: '/new-link', ...IMAGE };
    const GONE = [['files', KEY, 'v1']];

    describe.each(cases)('$what, by $how', ({ sent, save, close }) => {
      /** Closed with the write on its way; nothing is removed yet. */
      const closeMeanwhile = async () => {
        const writing = Promise.withResolvers<object>();
        sent.mockReturnValueOnce(writing.promise);
        await save();
        expect(sent).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(sent.mock.calls)).toContain(KEY);
        expect(document.querySelector('#target')).not.toBeNull();
        await close();
        expect(document.querySelector('#target')).toBeNull();
        expect(state.removed).not.toHaveBeenCalled();
        return writing;
      };

      it('written: the link keeps its picture', async () => {
        const writing = await closeMeanwhile();
        await act(async () => writing.resolve(PATHS));
        expect(state.removed).not.toHaveBeenCalled();
      });

      it('refused: the picture goes', async () => {
        const writing = await closeMeanwhile();
        await act(async () => writing.reject(new ApiError(409, 'address taken')));
        expect(state.removed.mock.calls).toEqual(GONE);
      });

      it('refused for the picture, and written without it: it goes', async () => {
        const writing = await closeMeanwhile();
        await act(async () => writing.reject(new ApiError(400, 'The preview image was not found')));
        expect(sent).toHaveBeenCalledTimes(2);
        expect(JSON.stringify(sent.mock.calls[1])).not.toContain(KEY);
        expect(state.removed.mock.calls).toEqual(GONE);
      });

      it.each([
        ['an answer of the server that says nothing', () => new ApiError(503, 'Away')],
        ['a broken line', () => new TypeError('Failed to fetch')],
      ])('nobody knows (%s): the picture stays', async (_label, error) => {
        const writing = await closeMeanwhile();
        await act(async () => writing.reject(error()));
        expect(state.removed).not.toHaveBeenCalled();
      });
    });
  });

  it('one that was there before this form is left alone', async () => {
    state.create.mockRejectedValueOnce(new ApiError(409, 'address taken'));
    state.store.mockResolvedValue({ bucket: 'files', key: KEY });
    await openCreate();
    await submit();
    await saveWith();
    await submit();
    await saveWithout();
    expect(created()).toHaveLength(2);
    expect(state.removed).not.toHaveBeenCalled();
  });

  it('the file changed while it is asked: the question goes, nothing is written', async () => {
    await openCreate();
    await submit();
    expect(asks()).toBe(true);
    state.objectMeta = { ...pdf(), etag: 'e2' };
    await act(async () => state.rerender());
    expect(asks()).toBe(false);
    expect([state.store.mock.calls, state.create.mock.calls]).toEqual([[], []]);
    expect(state.toast.info).toHaveBeenCalledTimes(1);
    // Asked again, it is about the new one
    await submit();
    expect(asks()).toBe(true);
  });

  it('the form changed while it is asked: the question goes, nothing is written', async () => {
    await openCreate();
    await submit();
    expect(asks()).toBe(true);
    await typeInto('path', '/another');
    expect(asks()).toBe(false);
    expect([state.store.mock.calls, state.create.mock.calls]).toEqual([[], []]);
    expect(state.toast.info).toHaveBeenCalledTimes(1);
  });

  it.each<[string, () => Promise<void>, object]>([
    [
      'the link has an image of its own',
      async () => {
        await typeInto('previewTitle', 'T');
        await choose('previewImageBucket', 'assets');
        await typeInto('previewImageKey', 'previews/a.jpg');
      },
      { previewImageBucket: 'assets', previewImageKey: 'previews/a.jpg' },
    ],
  ])('no question comes where %s', async (_label, change, expected) => {
    await openCreate();
    await change();
    expect(button('Add a picture of the file')).toBeUndefined();
    await submit();
    expect(asks()).toBe(false);
    expect(state.store).not.toHaveBeenCalled();
    expect(created()).toEqual([expect.objectContaining(expected)]);
  });

  describe('a refusal that closes the form takes the picture it stored with it', () => {
    it.each<[string, () => void, () => Promise<void>, string]>([
      ['an edit', () => state.update.mockRejectedValueOnce(changedElsewhere()), async () => {}, ''],
      [
        'a move',
        () => state.migrate.mockRejectedValueOnce(changedElsewhere()),
        () => typeInto('path', '/new-link'),
        'Migrate with this picture',
      ],
    ])('%s', async (_label, refuse, change, label) => {
      refuse();
      await openEdit();
      await change();
      await typeInto('target', 'docs/other.pdf');
      await submit();
      await saveWith(label || undefined);
      expect(document.querySelector('#target')).toBeNull();
      expect(state.removed.mock.calls).toEqual([['files', KEY, 'v1']]);
    });

    it('not when nobody knows whether the link was written', async () => {
      state.update.mockRejectedValueOnce(new ApiError(503, 'Away'));
      await openEdit();
      await typeInto('target', 'docs/other.pdf');
      await submit();
      await saveWith();
      expect(document.querySelector('#target')).toBeNull();
      expect(state.removed).not.toHaveBeenCalled();
    });
  });

  it('a save refused for another reason asks again, about the same picture', async () => {
    state.create.mockRejectedValueOnce(new ApiError(409, 'address taken'));
    await openCreate();
    await submit();
    await saveWith();
    expect(asks()).toBe(false);
    await submit();
    await saveWith();
    expect(state.store).toHaveBeenCalledTimes(2);
    expect(state.removed).not.toHaveBeenCalled();
    expect(created()).toHaveLength(2);
    expect(created()[1]).toMatchObject(IMAGE);
  });

  it('a save refused with it is made once more without', async () => {
    const refused = new ApiError(400, 'The preview image was not found in its bucket', undefined, {
      code: 'PREVIEW_IMAGE_NOT_FOUND',
    });
    state.create.mockRejectedValueOnce(refused);
    await openCreate();
    await submit();
    await saveWith();
    expect(created()).toEqual([
      expect.objectContaining(IMAGE),
      expect.objectContaining({ previewImageKey: '' }),
    ]);
    expect(state.toast.warning).toHaveBeenCalledTimes(1);
  });

  it('another file is drawn anew, and the old one is not saved', async () => {
    await openCreate();
    state.make.mockReturnValue(new Promise(() => {}));
    await typeInto('target', 'docs/other.pdf');
    expect(strip()).toBeNull();
    await submit();
    await saveWithout();
    expect(created()[0]).not.toHaveProperty('previewImageKey', expect.any(String));
  });

  it('left out holds for the file while the form is open, whatever else changes', async () => {
    await openCreate();
    await click('Leave the picture out');
    // Another file, then the first again; other bytes; another domain
    await typeInto('target', 'docs/other.pdf');
    expect(strip()).not.toBeNull();
    await click('Leave the picture out');
    await typeInto('target', 'docs/new.pdf');
    expect(strip()).toBeNull();
    state.objectMeta = { ...pdf(), etag: 'e2' };
    await typeInto('path', '/again');
    expect(strip()).toBeNull();
    await pick('Domain', 'links.example.com');
    expect(strip()).toBeNull();
    expect(button('Add a picture of the file')).toBeTruthy();
  });

  it('is drawn again for other bytes under the same key, and for another domain', async () => {
    await openCreate();
    const drawn = state.make.mock.calls.length;
    state.objectMeta = { ...pdf(), etag: 'e2' };
    await typeInto('path', '/again');
    expect(state.make).toHaveBeenCalledTimes(drawn + 1);
    await pick('Domain', 'links.example.com');
    expect(state.make).toHaveBeenCalledTimes(drawn + 2);
    expect(state.make.mock.calls.at(-1)?.[1]).toBe('links.example.com');
  });

  it('is not drawn while the file is not known to be there', async () => {
    state.objectMeta = undefined;
    await openCreate();
    expect(state.make).not.toHaveBeenCalled();
    expect(button('Add a picture of the file')).toBeUndefined();
  });

  it('is drawn only once the key has stopped changing', async () => {
    state.realDebounce = true;
    await openCreate();
    expect(state.make).not.toHaveBeenCalled();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 450));
    });
    expect(state.make).toHaveBeenCalledTimes(1);
  });

  it('left out, it is offered again, and is there at once', async () => {
    await openCreate();
    const drawn = state.make.mock.calls.length;
    await click('Leave the picture out');
    expect(strip()).toBeNull();
    await click('Add a picture of the file');
    expect(strip()).not.toBeNull();
    expect(state.make).toHaveBeenCalledTimes(drawn);
  });

  it('is taken off by one action, directly under the picture in the card', async () => {
    await openCreate();
    const actions = [...document.querySelectorAll('button')].filter(
      each => each.textContent === 'Leave the picture out',
    );
    expect(actions).toHaveLength(1);
    const card = document.querySelector('section[aria-labelledby="link-preview-card-heading"]')!;
    const frame = card.querySelector('img, [aria-hidden]')?.closest('.aspect-1200\\/630');
    expect(frame?.nextElementSibling).toBe(actions[0]!.parentElement);
    await click('Leave the picture out');
    expect(strip()).toBeNull();
  });

  describe('with a move of the link', () => {
    it('asks once, about both', async () => {
      await askToMove();
      expect(times('Confirm Path Change')).toBe(1);
      expect(document.body.textContent).toContain(
        'changing the path from /report-link to /new-link',
      );
      expect(asks()).toBe(true);
      expect(button('Save with this picture')).toBeUndefined();
      await saveWith('Migrate with this picture');
      expect(moved()).toEqual([{ target: 'docs/other.pdf', ...IMAGE }]);
      expect(times('Confirm Path Change')).toBe(0);
    });

    it('refused with it, it is moved without, and what was written is what is said', async () => {
      state.migrate.mockRejectedValueOnce(new ApiError(400, 'The preview image was not found'));
      state.migrate.mockResolvedValueOnce({
        ...PLAIN,
        path: '/new-link',
        target: 'docs/other.pdf',
      });
      await askToMove();
      await saveWith('Migrate with this picture');
      expect(moved()).toHaveLength(2);
      expect(state.toast.error).not.toHaveBeenCalled();
      expect(state.toast.success).toHaveBeenCalledWith(
        'Route migrated from /report-link to /new-link and updated',
      );
    });

    it('without it', async () => {
      await askToMove();
      await saveWithout('Migrate without it');
      expect(state.store).not.toHaveBeenCalled();
      expect(moved()).toEqual([{ target: 'docs/other.pdf' }]);
    });

    it('while it is drawn, and none comes of it: the move is still asked about', async () => {
      const { promise, reject: fail } = Promise.withResolvers<object>();
      state.make.mockReturnValue(promise);
      await askToMove();
      await act(async () => fail(new PreviewMakerError(PREVIEW_MAKER_TEXT.pageBlank)));
      expect(asks()).toBe(false);
      expect(state.toast.warning).toHaveBeenCalledTimes(1);
      expect(state.migrate).not.toHaveBeenCalled();
      expect(times('Confirm Path Change')).toBe(1);
      await act(async () => {
        [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
          .at(-1)
          ?.click();
      });
      expect(moved()).toEqual([{ target: 'docs/other.pdf' }]);
    });

    it('that has no new picture is asked as before', async () => {
      await openEdit();
      await typeInto('path', '/new-link');
      await submit();
      expect(times('Confirm Path Change')).toBe(1);
      expect(asks()).toBe(false);
      expect(state.migrate).not.toHaveBeenCalled();
    });

    it('asked about its target after that, it is moved without storing it twice', async () => {
      state.migrate.mockRejectedValueOnce(
        new ApiError(
          400,
          'The target carries a credential',
          { parameters: ['token'] },
          { code: 'ROUTE_TARGET_CREDENTIAL' },
        ),
      );
      await askToMove();
      await saveWith('Migrate with this picture');
      await act(async () => {
        [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
          .at(-1)
          ?.click();
      });
      expect(state.store).toHaveBeenCalledTimes(1);
      expect(moved()).toEqual([1, 2].map(() => ({ target: 'docs/other.pdf', ...IMAGE })));
    });
  });

  it('a link opened for another edit: nothing is drawn, only offered', async () => {
    await openEdit();
    expect(state.make).not.toHaveBeenCalled();
    await typeInto('cacheControl', 'max-age=5');
    await submit();
    expect(updated()).toEqual([{ cacheControl: 'max-age=5' }]);
    // The dialog closed with the save
    await openEdit();
    await click('Add a picture of the file');
    expect(strip()).not.toBeNull();
    await submit();
    await saveWith();
    expect(updated()[1]).toMatchObject(IMAGE);
  });

  it('an edit to another file draws that one', async () => {
    await openEdit();
    await typeInto('target', 'docs/other.pdf');
    expect(state.make.mock.calls.at(-1)?.[0]).toEqual({ bucket: 'files', key: 'docs/other.pdf' });
    await submit();
    await saveWith();
    expect(updated()).toEqual([{ target: 'docs/other.pdf', ...IMAGE }]);
  });

  it('a stored one of an earlier file: said, and a new one offered', async () => {
    state.route = { ...PLAIN, ...IMAGE, previewImageWidth: 1200, previewImageHeight: 630 };
    await openEdit();
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('has changed since its picture was made'),
    );
    expect(state.make).not.toHaveBeenCalled();
    expect(button('Add a picture of the file')).toBeTruthy();
    expect(button('Leave the picture out')).toBeUndefined();
  });

  it('a stored one that fits is shown and can be left out', async () => {
    const key = await automaticPictureKey('e1', '#FFFFFF', new ArrayBuffer(3));
    const stored = { previewImageBucket: 'files', previewImageKey: key };
    state.route = { ...PLAIN, ...stored, previewImageWidth: 1200, previewImageHeight: 630 };
    await openEdit();
    expect(document.body.textContent).toContain('The picture is the first page of the file');
    await click('Leave the picture out');
    await submit();
    expect(updated()).toEqual([{ previewImageBucket: '', previewImageKey: '' }]);
  });

  it.each<[string, () => void | Promise<void>]>([
    ['no card is chosen', () => choose('previewMode', 'none')],
    ['an image of its own is named', () => typeInto('previewImageKey', 'previews/a.jpg')],
  ])('goes when %s', async (_label, change) => {
    await openCreate();
    await change();
    expect(strip()).toBeNull();
  });

  it.each<[string, () => void]>([
    [
      'the link has no card',
      () => {
        state.route = { ...PLAIN, path: '/all/*' };
      },
    ],
    ['the bucket gives none', () => (state.route = { ...PLAIN, bucket: 'files-user1' })],
    ['the link is off', () => (state.route = { ...PLAIN, enabled: false })],
    [
      'the file is of another kind',
      () => (state.objectMeta = { httpMetadata: { contentType: 'application/zip' } }),
    ],
  ])('is not even offered where %s', async (_label, arrange) => {
    arrange();
    await openEdit();
    expect(button('Add a picture of the file')).toBeUndefined();
    expect(state.make).not.toHaveBeenCalled();
  });
});
