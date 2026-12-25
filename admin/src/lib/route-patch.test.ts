/**
 * The route edit dialog sends only DIRTY fields (v1.38.0): each final form
 * value is compared with the value the form showed when the dialog opened,
 * never with the stored record and copied server defaults. An untouched field
 * written under older limits is never re-sent, a switch toggled on and off is
 * not dirty, clearing a field that showed a value sends '', and a type change
 * sends every field the new type uses.
 */
import { MAX_ROUTE_TARGET_LENGTH, REDIRECT_TARGET_MESSAGE } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import {
  formAllowsPreview,
  formPicture,
  NEW_ROUTE_FORM_VALUES,
  PREVIEW_DIMENSION_INVALID,
  PREVIEW_IMAGE_INCOMPLETE,
  PREVIEW_TITLE_NEEDED,
  PREVIEW_UPLOAD_PENDING,
  PREVIEW_VIDEO_PAIR_NEEDED,
  parsePreviewDimension,
  pictureFileOf,
  previewCreateFields,
  previewFileIsImage,
  previewFormBlocked,
  previewFormErrors,
  type RouteFormValues,
  routeEditPatch,
  routeFormValues,
  routeTargetProblem,
  toUpdateRouteInput,
  unappliedPatchFields,
  unsupportedPatchFields,
} from './route-patch';
import type { Route, UpdateRouteInput } from './schemas';

const legacy: Route = {
  path: '/legacy',
  type: 'redirect',
  // Written before the target cap: longer than any write accepts today
  target: `https://example.com/?q=${'x'.repeat(MAX_ROUTE_TARGET_LENGTH)}`,
  statusCode: 302,
  preserveQuery: true,
  preservePath: false,
  enabled: true,
  domain: 'links.example.com',
  createdAt: 1,
  updatedAt: 1,
};

/** The dialog opened on `route`, then `edit` applied by the user. */
const edited = (route: Route, edit: Partial<RouteFormValues> = {}) => {
  const opened = routeFormValues(route);
  return routeEditPatch(opened, { ...opened, ...edit });
};

describe('routeEditPatch', () => {
  it('sends nothing when nothing changed', () => {
    expect(edited(legacy)).toEqual({});
  });

  it('sends only the changed field, never an untouched over-cap target', () => {
    expect(edited(legacy, { statusCode: 301 })).toEqual({ statusCode: 301 });
    expect(edited(legacy, { enabled: false })).toEqual({ enabled: false });
    expect(edited(legacy, { cacheControl: 'no-store' })).toEqual({ cacheControl: 'no-store' });
  });

  it('sends a changed target', () => {
    expect(edited(legacy, { target: 'https://example.com/short' })).toEqual({
      target: 'https://example.com/short',
    });
  });

  it('never sends a field the stored route lacks unless the user changes it', () => {
    const bare: Route = { path: '/bare', type: 'redirect', target: 'https://example.com/' };
    expect(edited(bare)).toEqual({});
    expect(edited(bare, { preserveQuery: false, enabled: false })).toEqual({
      preserveQuery: false,
      enabled: false,
    });
  });

  it('shows a status code or bucket no write accepts as it is: unchanged, never sent', () => {
    const older: Route = {
      path: '/older',
      type: 'redirect',
      target: 'https://example.com/',
      statusCode: 303,
    };
    expect(routeFormValues(older).statusCode).toBe(303);
    expect(edited(older)).toEqual({});
    expect(edited(older, { enabled: false })).toEqual({ enabled: false });
    const file: Route = { path: '/f', type: 'r2', target: 'a.pdf', bucket: 'retired-bucket' };
    expect(routeFormValues(file).bucket).toBe('retired-bucket');
    expect(edited(file)).toEqual({});
  });

  it('choosing the supported default over an unsupported stored value IS a change, and is sent', () => {
    const older: Route = {
      path: '/older',
      type: 'redirect',
      target: 'https://example.com/',
      statusCode: 303,
    };
    expect(edited(older, { statusCode: 302 })).toEqual({ statusCode: 302 });
    const file: Route = { path: '/f', type: 'r2', target: 'a.pdf', bucket: 'retired-bucket' };
    expect(edited(file, { bucket: 'files' })).toEqual({ bucket: 'files' });
  });

  it('an unsupported value the patch would send is named, and never becomes an update', () => {
    // A proxy stored with an old status code, converted to a redirect: the
    // type change sends the status code the form shows
    const proxy: Route = {
      path: '/p',
      type: 'proxy',
      target: 'https://example.com/',
      statusCode: 303,
    };
    const patch = edited(proxy, { type: 'redirect' });
    expect(patch).toMatchObject({ type: 'redirect', statusCode: 303 });
    expect(unsupportedPatchFields(patch)).toEqual(['statusCode']);
    expect(toUpdateRouteInput(patch)).toBeNull();
    expect(unsupportedPatchFields({ bucket: 'retired-bucket' })).toEqual(['bucket']);
    expect(toUpdateRouteInput({ bucket: 'retired-bucket' })).toBeNull();
    expect(toUpdateRouteInput({ statusCode: 301, bucket: 'assets', enabled: false })).toEqual({
      statusCode: 301,
      bucket: 'assets',
      enabled: false,
    });
  });

  describe('R2 routes stored without forceDownload or bucket', () => {
    const file: Route = { path: '/brochure', type: 'r2', target: 'docs/brochure.pdf' };

    it('sends nothing for an unchanged save: an unset Force Download stays unset', () => {
      expect(edited(file)).toEqual({});
    });

    it('a Force Download switched on and off again is not dirty', () => {
      const opened = routeFormValues(file);
      const on = { ...opened, forceDownload: true };
      expect(routeEditPatch(opened, on)).toEqual({ forceDownload: true });
      expect(routeEditPatch(opened, { ...on, forceDownload: false })).toEqual({});
    });

    it('shows a missing bucket as the default bucket, and sends another one', () => {
      expect(edited(file, { bucket: 'assets' })).toEqual({ bucket: 'assets' });
      expect(edited({ ...file, bucket: 'assets' }, { bucket: 'files' })).toEqual({
        bucket: 'files',
      });
    });
  });

  it('sends an empty string when a shown Cache-Control or Host header is cleared', () => {
    const proxied: Route = {
      ...legacy,
      type: 'proxy',
      target: 'https://origin.example.com/',
      cacheControl: 'max-age=60',
      hostHeader: 'origin.example.com',
    };
    expect(edited(proxied)).toEqual({});
    expect(edited(proxied, { cacheControl: '', hostHeader: '' })).toEqual({
      cacheControl: '',
      hostHeader: '',
    });
    // Nothing shown and nothing typed: nothing sent
    expect(edited({ ...proxied, cacheControl: undefined }, { cacheControl: '' })).toEqual({});
  });

  it('a type change sends every field the new type uses, and none it does not', () => {
    expect(edited(legacy, { type: 'proxy', hostHeader: 'origin.example.com' })).toEqual({
      type: 'proxy',
      target: legacy.target,
      preserveQuery: true,
      hostHeader: 'origin.example.com',
    });
  });

  it('a redirect or proxy converted to R2 sends the bucket and Force Download explicitly', () => {
    for (const type of ['redirect', 'proxy'] as const) {
      const route: Route = { path: '/doc', type, target: 'https://example.com/' };
      expect(edited(route, { type: 'r2', target: 'docs/a.pdf' })).toEqual({
        type: 'r2',
        target: 'docs/a.pdf',
        bucket: 'files',
        forceDownload: false,
      });
    }
  });
});

describe('routeTargetProblem: the target checked for the type it will serve (v1.38.0)', () => {
  it('a redirect needs an absolute URL, a mailto or tel link included', () => {
    for (const target of ['https://example.com/', 'mailto:team@example.com', 'tel:+15550100']) {
      expect(routeTargetProblem('redirect', target)).toBeNull();
    }
    expect(routeTargetProblem('redirect', 'docs/a.pdf')).toMatch(/absolute target URL/);
  });

  it('a redirect to any other scheme is refused, as the Worker refuses it', () => {
    for (const target of [
      'ms-word:ofe|u|https://example.com/a.docx',
      'data:,a',
      'https:example.com',
    ]) {
      expect(routeTargetProblem('redirect', target)).toBe(REDIRECT_TARGET_MESSAGE);
    }
  });

  it('a proxy needs an absolute http(s) URL', () => {
    expect(routeTargetProblem('proxy', 'https://origin.example.com/')).toBeNull();
    expect(routeTargetProblem('proxy', 'mailto:team@example.com')).toMatch(/http or https/);
    expect(routeTargetProblem('proxy', 'docs/a.pdf')).toMatch(/absolute target URL/);
  });

  it('an r2 route needs an object key the Worker serves as it is, never a URL', () => {
    expect(routeTargetProblem('r2', 'docs/a.pdf')).toBeNull();
    for (const target of ['https://example.com/a.pdf', '/docs/a.pdf', '', 'a/../b']) {
      expect(routeTargetProblem('r2', target)).toMatch(/R2 object key/);
    }
  });
});

describe('unappliedPatchFields: a migrate answer that ignored the patch (v1.38.0)', () => {
  const moved: Route = {
    path: '/b',
    type: 'redirect',
    target: 'https://example.com/',
    statusCode: 302,
  };
  it('names the fields the moved route does not show', () => {
    expect(unappliedPatchFields({ statusCode: 301, cacheControl: 'no-store' }, moved)).toEqual([
      'statusCode',
      'cacheControl',
    ]);
  });
  it('counts an applied patch, and a cleared field the route no longer holds, as applied', () => {
    expect(unappliedPatchFields({ statusCode: 302, cacheControl: '' }, moved)).toEqual([]);
    expect(unappliedPatchFields({ cacheControl: '' }, { ...moved, cacheControl: '' })).toEqual([]);
  });
});

const previewFile: Route = {
  path: '/report',
  type: 'r2',
  target: 'docs/report.pdf',
  bucket: 'files',
  enabled: true,
  domain: 'links.example.com',
  createdAt: 1,
  updatedAt: 1,
};
const withPreview: Route = {
  ...previewFile,
  previewTitle: 'Title',
  previewDescription: 'Description',
  previewImageBucket: 'assets',
  previewImageKey: 'previews/a.png',
  previewImageWidth: 1200,
  previewImageHeight: 630,
  previewVideoWidth: 1920,
  previewVideoHeight: 1080,
};
/** The update a dialog opened on `route` sends after `edit` (and a new `path`). */
const sent = (route: Route, edit: Partial<RouteFormValues> = {}, path = route.path) => {
  const opened = routeFormValues(route);
  const final = { ...opened, ...edit };
  return toUpdateRouteInput(
    routeEditPatch(opened, final, formAllowsPreview({ type: final.type, path })),
  );
};
const errorsOf = (route: Route | undefined, edit: Partial<RouteFormValues>) => {
  const opened = route ? routeFormValues(route) : { ...NEW_ROUTE_FORM_VALUES, type: 'r2' as const };
  const current = { ...opened, ...edit };
  const allowed = formAllowsPreview({ type: current.type, path: route?.path ?? '/new' });
  return {
    errors: previewFormErrors(opened, current, allowed),
    blocked: previewFormBlocked(opened, current, allowed),
  };
};

describe('link-preview fields in the route form (v1.48.0)', () => {
  it('an image upload in flight blocks saving, even with no field error (v1.49.0)', () => {
    const opened = routeFormValues(withPreview);
    const allowed = formAllowsPreview({ type: 'r2', path: withPreview.path });
    expect(previewFormBlocked(opened, opened, allowed)).toBe(false);
    expect(previewFormBlocked(opened, opened, allowed, true)).toBe(true);
    expect(previewFormBlocked(opened, opened, allowed, false)).toBe(false);
    expect(PREVIEW_UPLOAD_PENDING).toBe(
      'The preview image is still uploading. Save once it has finished.',
    );
  });

  it('the form shows the stored fields, sizes as text; a new form has them blank', () => {
    expect(routeFormValues(withPreview)).toMatchObject({
      previewTitle: 'Title',
      previewImageBucket: 'assets',
      previewVideoWidth: '1920',
      previewVideoHeight: '1080',
    });
    expect(NEW_ROUTE_FORM_VALUES).toMatchObject({ previewTitle: '', previewVideoWidth: '' });
  });

  it('an untouched edit sends no preview field', () => {
    expect(sent(withPreview)).toEqual({});
  });

  it('an edit sends only the changed field; a cleared field as empty text or null', () => {
    expect(sent(withPreview, { previewDescription: '' })).toEqual({ previewDescription: '' });
    expect(sent(withPreview, { previewVideoWidth: '', previewVideoHeight: '' })).toEqual({
      previewVideoWidth: null,
      previewVideoHeight: null,
    });
    expect(sent(withPreview, { previewVideoWidth: '1280' })).toEqual({ previewVideoWidth: 1280 });
    expect(sent(previewFile, { previewTitle: 'New' })).toEqual({ previewTitle: 'New' });
  });

  it('a route that can no longer carry its preview clears it with an empty title', () => {
    expect(sent(withPreview, { type: 'redirect', target: 'https://example.com' })).toMatchObject({
      previewTitle: '',
    });
    expect(sent(withPreview, {}, '/reports/*')).toMatchObject({ previewTitle: '' });
    // A route that never had a preview sends nothing for it
    expect(
      sent(previewFile, { type: 'redirect', target: 'https://example.com' }),
    ).not.toHaveProperty('previewTitle');
  });

  it('blanking the stored title sends only the empty title, and is always allowed', () => {
    expect(sent(withPreview, { previewTitle: '  ', previewDescription: 'kept?' })).toEqual({
      previewTitle: '',
    });
    expect(errorsOf(withPreview, { previewTitle: '' }).blocked).toBe(false);
  });

  it('only a single-file r2 form can carry a preview; sizes parse as whole numbers', () => {
    expect(formAllowsPreview({ type: 'r2', path: '/a' })).toBe(true);
    expect(formAllowsPreview({ type: 'r2', path: '/docs/*' })).toBe(false);
    // A percent-encoded wildcard is stored, and judged, as the wildcard
    expect(formAllowsPreview({ type: 'r2', path: '/docs/%2A' })).toBe(false);
    expect(formAllowsPreview({ type: 'redirect', path: '/a' })).toBe(false);
    expect(parsePreviewDimension(' 640 ')).toBe(640);
    for (const text of ['', '0', '1.5', '-3', '1e3', '99999']) {
      expect(parsePreviewDimension(text)).toBeNull();
    }
  });

  it('a create sends only the fields that hold a value, and nothing without a title', () => {
    const form: RouteFormValues = {
      ...NEW_ROUTE_FORM_VALUES,
      type: 'r2',
      target: 'docs/report.pdf',
      previewTitle: 'Report',
      previewImageBucket: 'assets',
      previewImageKey: 'previews/r.png',
      previewVideoWidth: '640',
      previewVideoHeight: '360',
    };
    expect(previewCreateFields(form, true)).toEqual({
      previewTitle: 'Report',
      previewImageBucket: 'assets',
      previewImageKey: 'previews/r.png',
      previewVideoWidth: 640,
      previewVideoHeight: 360,
    });
    expect(previewCreateFields({ ...form, previewTitle: ' ' }, true)).toEqual({});
    expect(previewCreateFields(form, false)).toEqual({});
  });

  it('field errors block saving; stored values left as they were never do', () => {
    expect(errorsOf(undefined, { previewDescription: 'Words' }).errors.title).toBe(
      PREVIEW_TITLE_NEEDED,
    );
    expect(
      errorsOf(undefined, { previewTitle: 'T', previewImageBucket: 'assets' }).errors.image,
    ).toBe(PREVIEW_IMAGE_INCOMPLETE);
    const halfVideo = errorsOf(undefined, { previewTitle: 'T', previewVideoWidth: '640' });
    expect(halfVideo.errors).toMatchObject({
      videoWidth: null,
      videoHeight: PREVIEW_VIDEO_PAIR_NEEDED,
    });
    expect(halfVideo.blocked).toBe(true);
    expect(
      errorsOf(undefined, { previewTitle: 'T', previewVideoWidth: 'wide', previewVideoHeight: '1' })
        .errors.videoWidth,
    ).toBe(PREVIEW_DIMENSION_INVALID);
    // An off-shape stored preview, untouched: no error, nothing sent
    const offShape: Route = { ...previewFile, previewDescription: 'orphan text' };
    expect(errorsOf(offShape, { cacheControl: 'no-store' }).blocked).toBe(false);
    expect(sent(offShape, { cacheControl: 'no-store' })).toEqual({ cacheControl: 'no-store' });
  });

  it('erasing the image key keeps the bucket, and is the image error until a key is typed', () => {
    expect(errorsOf(withPreview, { previewImageKey: '' }).errors.image).toBe(
      PREVIEW_IMAGE_INCOMPLETE,
    );
    expect(sent(withPreview, { previewImageKey: 'previews/b.png' })).toEqual({
      previewImageKey: 'previews/b.png',
    });
  });

  it('the file is judged an image by its stored type first, else by its name', () => {
    const form = { type: 'r2', path: '/a', target: 'docs/a' };
    expect(previewFileIsImage(form, 'image/png')).toBe(true);
    expect(previewFileIsImage({ ...form, target: 'docs/a.png' }, 'video/mp4')).toBe(false);
    expect(previewFileIsImage({ ...form, target: 'docs/a.png' }, undefined)).toBe(true);
    // A stored type that is not a non-empty string falls back to the name
    expect(previewFileIsImage({ ...form, target: 'docs/a.png' }, 42)).toBe(true);
    // A route refused a card for another reason is not called an image
    expect(previewFileIsImage({ ...form, path: '/a/*', target: 'docs/a.png' }, undefined)).toBe(
      false,
    );
  });

  it('a migrate answer that cleared the preview counts the cleared title as applied', () => {
    expect(unappliedPatchFields({ previewTitle: '' }, previewFile)).toEqual([]);
    expect(unappliedPatchFields({ previewTitle: '' }, withPreview)).toEqual(['previewTitle']);
    expect(unappliedPatchFields({ previewTitle: ' Title ' }, withPreview)).toEqual([]);
    expect(unappliedPatchFields({ previewVideoWidth: null }, previewFile)).toEqual([]);
  });
});

const link: Route = {
  path: '/report',
  type: 'r2',
  target: 'docs/report.pdf',
  createdAt: 1,
  updatedAt: 1,
};
const patchOf = (route: Route, change: Partial<RouteFormValues>, allowed = true) => {
  const opened = routeFormValues(route);
  return routeEditPatch(opened, { ...opened, ...change }, allowed);
};

describe('the choice of no card in the route form', () => {
  it('is sent when it changed, and clears the details in the same request', () => {
    expect(patchOf(link, { previewMode: 'none' })).toEqual({ previewMode: 'none' });
    expect(patchOf({ ...link, previewTitle: 'Mine' }, { previewMode: 'none' })).toEqual({
      previewMode: 'none',
      previewTitle: '',
    });
    const none = { ...link, previewMode: 'none' };
    expect(patchOf(none, {})).toEqual({});
    expect(patchOf(none, { previewMode: '' })).toEqual({ previewMode: '' });
    expect(patchOf(none, { previewMode: '', previewTitle: 'Mine' })).toEqual({
      previewMode: '',
      previewTitle: 'Mine',
    });
  });

  it('is left alone where no preview may be, and when it is of another version', () => {
    expect(patchOf(link, { previewMode: 'none' }, false)).toEqual({});
    const other = { ...link, previewMode: 'picture' };
    expect(patchOf(other, { enabled: false })).toEqual({ enabled: false });
    expect(toUpdateRouteInput({ previewMode: 'picture' })).toEqual({});
    expect(toUpdateRouteInput({ previewMode: '' })).toEqual({ previewMode: '' });
  });

  it('a create sends it alone, whatever was typed', () => {
    const form = { ...NEW_ROUTE_FORM_VALUES, previewTitle: 'Mine', previewMode: 'none' };
    expect(previewCreateFields(form, true)).toEqual({ previewMode: 'none' });
    expect(previewCreateFields(form, false)).toEqual({});
  });

  it('has no field errors: the details are cleared', () => {
    const opened = { ...NEW_ROUTE_FORM_VALUES };
    const half = { ...opened, previewVideoWidth: 'x', previewImageKey: 'a.png' };
    expect(previewFormBlocked(opened, half, true)).toBe(true);
    expect(previewFormBlocked(opened, { ...half, previewMode: 'none' }, true)).toBe(false);
  });

  it('a migrate that cleared the title and kept the mode applied both', () => {
    const patch = { previewMode: 'none', previewTitle: '' } as const;
    expect(unappliedPatchFields(patch, { ...link, previewMode: 'none' })).toEqual([]);
    expect(unappliedPatchFields(patch, link)).toEqual(['previewMode']);
    expect(unappliedPatchFields({ previewMode: '' }, link)).toEqual([]);
  });
});

describe('unappliedPatchFields with gallery texts', () => {
  const moved: Route = {
    path: '/new',
    type: 'redirect',
    target: 'https://example.com/',
    showInGallery: true,
    galleryTitle: 'Speaker pack',
  };

  it('takes a text as the Worker stores it: one line, trimmed, an empty one as none', () => {
    const patch: UpdateRouteInput = {
      showInGallery: true,
      galleryTitle: ' Speaker\npack ',
      galleryDescription: ' ',
      galleryGroup: '',
    };
    expect(unappliedPatchFields(patch, moved)).toEqual([]);
  });

  it('names a text that is missing from the answer', () => {
    expect(unappliedPatchFields({ galleryTitle: 'Other' }, moved)).toEqual(['galleryTitle']);
    expect(unappliedPatchFields({ galleryDescription: 'New' }, moved)).toEqual([
      'galleryDescription',
    ]);
  });
});

describe('the picture of the file', () => {
  const key = 'previews/auto/v2-0123456789abcdef-fafafa-0123456789abcdef.jpg';
  const target = 'docs/report.pdf';
  const plain: Route = { path: '/report', type: 'r2', target, bucket: 'files' };
  const pictured: Route = { ...plain, previewImageBucket: 'files', previewImageKey: key };
  const image = { previewImageBucket: 'files', previewImageKey: key };
  const own = { previewImageBucket: 'assets', previewImageKey: 'previews/a.png' };
  const gone = { previewImageBucket: '', previewImageKey: '' };
  const automaticPicture = {
    of: pictureFileOf({ bucket: 'files', target }),
    bucket: 'files',
    key,
  };

  it('is no image somebody chose, and an untouched edit leaves it', () => {
    expect(routeFormValues(pictured)).toMatchObject({ ...gone, automaticPicture });
    expect(edited(pictured)).toEqual({});
    expect(edited(pictured, { previewTitle: 'T' })).toEqual({ previewTitle: 'T' });
    // A stored link without a bucket serves from `files`
    const { bucket: _none, ...bare } = pictured;
    expect(formPicture(routeFormValues(bare))).toEqual(automaticPicture);
  });

  it.each<[string, Partial<RouteFormValues>, object]>([
    ['another file', { target: 'docs/other.pdf' }, { target: 'docs/other.pdf', ...gone }],
    ['another bucket', { bucket: 'assets' }, { bucket: 'assets', ...gone }],
    ['left out', { automaticPicture: null }, gone],
    // The Worker takes it off with the mode
    ['no card', { previewMode: 'none' }, { previewMode: 'none' }],
    ['an image chosen instead', { ...own, previewTitle: 'T' }, { ...own, previewTitle: 'T' }],
  ])('goes with %s', (_label, change, patch) => {
    expect(edited(pictured, change)).toEqual(patch);
  });

  it('names nothing of it where no preview may be', () => {
    const opened = routeFormValues(pictured);
    expect(routeEditPatch(opened, opened, false)).toEqual({});
    expect(
      edited(pictured, { type: 'redirect', target: 'https://example.com/' }),
    ).not.toHaveProperty('previewImageKey');
  });

  it('stays when the title is cleared, and can come and go with it', () => {
    const titled = { ...pictured, previewTitle: 'T' };
    // Named again: the request clears every field it does not name
    expect(edited(titled, { previewTitle: '' })).toEqual({ previewTitle: '', ...image });
    expect(edited(titled, { previewTitle: '', automaticPicture: null })).toEqual({
      previewTitle: '',
    });
    const chosen = { ...plain, previewTitle: 'T', ...own };
    // The title takes an image somebody chose with it, as before
    expect(edited(chosen, { previewTitle: '' })).toEqual({ previewTitle: '' });
    expect(edited(chosen, { previewTitle: '', ...gone, automaticPicture })).toEqual({
      previewTitle: '',
      ...image,
    });
    expect(edited(chosen, { ...gone, automaticPicture })).toEqual(image);
  });

  it('a new link sends it, with a title or without', () => {
    const form = { ...routeFormValues(plain), automaticPicture };
    expect(previewCreateFields(form, true)).toEqual(image);
    expect(previewCreateFields({ ...form, previewTitle: 'T' }, true)).toEqual({
      previewTitle: 'T',
      ...image,
    });
    expect(previewCreateFields({ ...form, previewMode: 'none' }, true)).toEqual({
      previewMode: 'none',
    });
    expect(previewCreateFields(form, false)).toEqual({});
  });

  it('asks for no title, and holds no save', () => {
    const form = { ...routeFormValues(plain), automaticPicture };
    expect(previewFormBlocked(routeFormValues(plain), form, true)).toBe(false);
  });

  it('never reaches the request as a field of its own', () => {
    expect(toUpdateRouteInput(edited(pictured, { automaticPicture: null }))).toEqual(gone);
  });

  it('a migration that cleared the title and kept it applied both', () => {
    const patch = { previewTitle: '', ...image };
    expect(unappliedPatchFields(patch, pictured)).toEqual([]);
    expect(unappliedPatchFields(patch, plain)).toEqual(['previewImageBucket', 'previewImageKey']);
  });
});
