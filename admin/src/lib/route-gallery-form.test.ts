import { GALLERY_ERRORS } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { useGalleryDomains } from './galleries.fixture';
import {
  formGalleryBlock,
  GALLERY_TITLE_NEEDED,
  type GalleryForm,
  galleryEditPatch,
  galleryFormValues,
  gallerySubmission,
  galleryTitleError,
} from './route-gallery-form';

const domain = 'links.example.com';
useGalleryDomains(domain);
const PRIVATE = 'https://dash.your-tailnet.ts.net/x';
const form = (overrides: Partial<GalleryForm> = {}): GalleryForm => ({
  ...galleryFormValues({ showInGallery: true, galleryTitle: 'Pack' }),
  path: '/pack',
  type: 'redirect',
  target: 'https://example.com/pack',
  ...overrides,
});

describe('gallery fields in the route form', () => {
  it('a new link sends only what was filled in, and nothing when it is not shown', () => {
    expect(gallerySubmission(form(), domain, 'create')).toEqual({
      showInGallery: true,
      galleryTitle: 'Pack',
    });
    expect(gallerySubmission(form({ showInGallery: false }), domain, 'create')).toEqual({});
  });

  it('an edit sends the fields that changed, an emptied one as empty', () => {
    expect(galleryEditPatch(form(), form(), domain)).toEqual({});
    expect(
      galleryEditPatch(
        form({ galleryDescription: 'Old', galleryGroup: 'forms' }),
        form({ galleryTitle: 'New', galleryGroup: 'forms', galleryFeatured: true }),
        domain,
      ),
    ).toEqual({ galleryTitle: 'New', galleryDescription: '', galleryFeatured: true });
  });

  it('switching it off sends the switch alone, and one that is off sends nothing', () => {
    const off = form({ showInGallery: false, galleryTitle: 'Other' });
    expect(galleryEditPatch(form(), off, domain)).toEqual({ showInGallery: false });
    expect(galleryEditPatch(off, off, domain)).toEqual({});
  });

  it.each([
    ['another target', { target: PRIVATE }],
    ['a wildcard', { path: '/x/*' }],
  ])('a link that can no longer be shown is submitted off: %s', (_name, blocked) => {
    expect(gallerySubmission(form(blocked), domain, 'edit')).toEqual({ showInGallery: false });
    // A stored mark on it is still a mark, which the save takes off
    expect(galleryEditPatch(form(blocked), form(blocked), domain)).toEqual({
      showInGallery: false,
    });
  });

  it('has no part on a domain without a gallery', () => {
    expect(gallerySubmission(form(), 'example.com', 'edit')).toEqual({});
    expect(galleryTitleError(form({ galleryTitle: '' }), 'example.com')).toBeNull();
  });

  it('names the reason of the form as it is, also in the middle of typing', () => {
    for (const target of ['', 'https', 'https://', 'https://example.org/new']) {
      expect(formGalleryBlock(form({ target }), domain)).toBeNull();
    }
    // Where typing an ordinary address passes through
    for (const target of [...['e', 'example'].map(typed => `https://${typed}`), PRIVATE]) {
      expect(formGalleryBlock(form({ target }), domain)).toBe(GALLERY_ERRORS.privateTarget);
    }
    expect(formGalleryBlock(form({ target: 'mailto:a@example.com' }), domain)).toBe(
      GALLERY_ERRORS.target,
    );
    expect(formGalleryBlock(form({ path: '/' }), domain)).toBe(GALLERY_ERRORS.root);
  });

  it('asks for a title only while the link is shown', () => {
    expect(galleryTitleError(form(), domain)).toBeNull();
    expect(galleryTitleError(form({ galleryTitle: '  ' }), domain)).toBe(GALLERY_TITLE_NEEDED);
    expect(galleryTitleError(form({ galleryTitle: '', showInGallery: false }), domain)).toBeNull();
    expect(galleryTitleError(form({ galleryTitle: '', path: '/' }), domain)).toBeNull();
  });
});
