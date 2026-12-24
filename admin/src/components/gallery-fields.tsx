import {
  deriveGalleryKind,
  GALLERY_DESCRIPTION_MAX_LENGTH,
  GALLERY_GROUP_LABELS,
  GALLERY_GROUPS,
  GALLERY_KIND_LABELS,
  GALLERY_KINDS,
  GALLERY_TITLE_MAX_LENGTH,
} from '@bifrost/shared';
import { FieldHint } from '@/components/field-hint';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { GalleryForm, GalleryFormValues } from '@/lib/route-gallery-form';

/** The select's value for "read it from the link" (a select has no empty value). */
const AUTOMATIC = 'automatic';

/**
 * The "Link gallery" section of the route form, for a link on a
 * domain that can have a gallery: whether the link is on the public page at
 * the domain's root, and what the page says about it. `block` is why the link
 * as the form shows it now cannot be listed: it is said, and keeps the switch
 * from being turned on, but never turns it off.
 */
export function GalleryFields({
  values,
  onChange,
  domain,
  isRoot,
  block,
  titleError,
  route,
  disabled,
}: {
  values: GalleryFormValues;
  onChange: (patch: Partial<GalleryFormValues>) => void;
  domain: string;
  /** The link is the domain's root, where the page itself is. */
  isRoot: boolean;
  block: string | null;
  titleError: string | null;
  route: Pick<GalleryForm, 'type' | 'target'>;
  disabled: boolean;
}) {
  const { showInGallery } = values;
  return (
    <fieldset className="space-y-3 rounded-lg border border-charcoal-200 p-3">
      <legend className="sr-only">Link gallery</legend>
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <Label htmlFor="showInGallery" className="font-inter font-medium text-charcoal-700">
            Show in the link gallery
          </Label>
          <p id="showInGallery-help" className="font-inter text-tiny text-muted-foreground">
            {isRoot
              ? `While this link is enabled, visitors to ${domain} get it instead of the gallery page.`
              : block !== null
                ? `${block}.`
                : `The public page at ${domain}. Anyone can find this link there, also through a search engine if you allow it.`}
            {block !== null && showInGallery && ' Saved like this, the link is not in the gallery.'}
          </p>
        </div>
        <Switch
          id="showInGallery"
          aria-describedby="showInGallery-help"
          checked={showInGallery}
          disabled={disabled || (block !== null && !showInGallery)}
          onCheckedChange={checked => onChange({ showInGallery: checked })}
        />
      </div>
      {showInGallery && (
        <>
          <div className="space-y-2">
            <FieldHint
              htmlFor="galleryTitle"
              label="Gallery title"
              hint={`What visitors read on the page, up to ${GALLERY_TITLE_MAX_LENGTH} characters. Never a private note.`}
            />
            <Input
              id="galleryTitle"
              value={values.galleryTitle}
              maxLength={GALLERY_TITLE_MAX_LENGTH}
              onChange={e => onChange({ galleryTitle: e.target.value })}
              aria-invalid={titleError !== null}
              aria-describedby={titleError !== null ? 'galleryTitle-error' : undefined}
              disabled={disabled}
            />
            {titleError !== null && (
              <p
                id="galleryTitle-error"
                role="alert"
                className="font-inter text-tiny text-destructive"
              >
                {titleError}
              </p>
            )}
          </div>
          <div className="space-y-2">
            <FieldHint
              htmlFor="galleryDescription"
              label="Gallery description (optional)"
              hint={`One line under the title, up to ${GALLERY_DESCRIPTION_MAX_LENGTH} characters. Public, like the title.`}
            />
            <Input
              id="galleryDescription"
              value={values.galleryDescription}
              maxLength={GALLERY_DESCRIPTION_MAX_LENGTH}
              onChange={e => onChange({ galleryDescription: e.target.value })}
              disabled={disabled}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="galleryGroup">Group</Label>
              <Select
                value={values.galleryGroup || 'other'}
                onValueChange={galleryGroup => onChange({ galleryGroup })}
                disabled={disabled}
              >
                <SelectTrigger id="galleryGroup" className="w-full font-inter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {GALLERY_GROUPS.map(group => (
                    <SelectItem key={group} value={group} className="font-inter">
                      {GALLERY_GROUP_LABELS[group]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="galleryKind">What it opens</Label>
              <Select
                value={values.galleryKind || AUTOMATIC}
                onValueChange={kind => onChange({ galleryKind: kind === AUTOMATIC ? '' : kind })}
                disabled={disabled}
              >
                <SelectTrigger id="galleryKind" className="w-full font-inter">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTOMATIC} className="font-inter">
                    Automatic ({GALLERY_KIND_LABELS[deriveGalleryKind(route)]})
                  </SelectItem>
                  {GALLERY_KINDS.map(kind => (
                    <SelectItem key={kind} value={kind} className="font-inter">
                      {GALLERY_KIND_LABELS[kind]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="galleryFeatured">Show first, as "Start here"</Label>
              <p id="galleryFeatured-help" className="font-inter text-tiny text-muted-foreground">
                One link per page. If several are set, the one saved last is shown first.
              </p>
            </div>
            <Switch
              id="galleryFeatured"
              aria-describedby="galleryFeatured-help"
              checked={values.galleryFeatured}
              disabled={disabled}
              onCheckedChange={galleryFeatured => onChange({ galleryFeatured })}
            />
          </div>
        </>
      )}
    </fieldset>
  );
}
