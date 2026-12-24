/**
 * The "Link gallery" section of the route form: its values, what stops a
 * link from being listed, and what a save sends.
 */

import {
  GALLERY_FIELDS,
  galleryBlock,
  isGalleryDomain,
  type RouteGalleryFields,
  sanitizeGalleryTitle,
} from '@bifrost/shared';
import type { Route, UpdateRouteInput } from './schemas';

/** The section's fields as the form holds them; '' means none. */
export interface GalleryFormValues {
  showInGallery: boolean;
  galleryTitle: string;
  galleryDescription: string;
  galleryGroup: string;
  galleryKind: string;
  galleryFeatured: boolean;
}

/** The section and the fields of the form its rules read. */
export type GalleryForm = GalleryFormValues & Pick<Route, 'path' | 'type' | 'target'>;

/** The section as it opens for `route`, or empty for a new link. */
export const galleryFormValues = (route?: RouteGalleryFields): GalleryFormValues => ({
  showInGallery: route?.showInGallery ?? false,
  galleryTitle: route?.galleryTitle ?? '',
  galleryDescription: route?.galleryDescription ?? '',
  galleryGroup: route?.galleryGroup ?? '',
  galleryKind: route?.galleryKind ?? '',
  galleryFeatured: route?.galleryFeatured ?? false,
});

/**
 * Why the form's link, as it is now, cannot be in the gallery of `domain`, or
 * null. A target that is no address at all gives no reason here: the form asks
 * for one anyway. One still being typed often does, as its first letters alone
 * name a private host, so nothing but a save may act on it.
 *
 * Null does not mean that the link will be listed. The Worker decides again and knows
 * more: the Admin API's host, private and reserved addresses, a target with a
 * credential-named parameter, a domain that a website answers, and a page that is
 * full. A page that is switched off shows nothing either way.
 */
export function formGalleryBlock(form: GalleryForm, domain: string): string | null {
  if (form.type !== 'r2' && !URL.canParse(form.target)) return null;
  return galleryBlock(domain, form.path.trim(), { type: form.type, target: form.target });
}

export const GALLERY_TITLE_NEEDED = 'Add the title visitors will read';

/** The gallery title's error, or null: a link shown in the gallery needs one. */
export function galleryTitleError(form: GalleryForm, domain: string): string | null {
  if (!isGalleryDomain(domain) || !form.showInGallery) return null;
  if (formGalleryBlock(form, domain) !== null) return null;
  return sanitizeGalleryTitle(form.galleryTitle) === null ? GALLERY_TITLE_NEEDED : null;
}

type GallerySubmission = Pick<UpdateRouteInput, (typeof GALLERY_FIELDS)[number]>;

/**
 * The gallery fields a state submits for a link on `domain`. While the link is
 * not shown only the switch is sent, so its texts stay stored for the next
 * time; a create that is not shown sends nothing. A marked link that cannot be
 * listed as it is saved submits it off. `opened` is the state an edit is
 * compared with, as stored: a mark on a link that could not be shown is still
 * a mark, which the save must take off.
 */
export function gallerySubmission(
  form: GalleryForm,
  domain: string,
  mode: 'create' | 'edit' | 'opened',
): GallerySubmission {
  if (!isGalleryDomain(domain)) return {};
  const shown =
    form.showInGallery && (mode === 'opened' || formGalleryBlock(form, domain) === null);
  if (!shown) return mode === 'create' ? {} : { showInGallery: false };
  const text = (value: string) => (mode === 'create' ? value.trim() || undefined : value);
  return {
    showInGallery: true,
    galleryTitle: form.galleryTitle,
    galleryDescription: text(form.galleryDescription),
    galleryGroup: text(form.galleryGroup) as GallerySubmission['galleryGroup'],
    galleryKind: text(form.galleryKind) as GallerySubmission['galleryKind'],
    galleryFeatured: mode !== 'create' || form.galleryFeatured ? form.galleryFeatured : undefined,
  };
}

/** The gallery fields an edit changed since the dialog opened with `opened`. */
export function galleryEditPatch(
  opened: GalleryForm,
  final: GalleryForm,
  domain: string,
): GallerySubmission {
  const before = gallerySubmission(opened, domain, 'opened');
  const after = gallerySubmission(final, domain, 'edit');
  return Object.fromEntries(
    GALLERY_FIELDS.filter(field => after[field] !== before[field]).map(field => [
      field,
      after[field],
    ]),
  );
}
