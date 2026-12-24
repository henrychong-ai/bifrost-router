import {
  PREVIEW_DESCRIPTION_MAX_LENGTH,
  PREVIEW_IMAGE_KEY_MAX_LENGTH,
  PREVIEW_IMAGE_MAX_KB,
  PREVIEW_TITLE_MAX_LENGTH,
  PREVIEW_VIDEO_DIMENSION_MAX,
  previewImageBuckets,
} from '@bifrost/shared';
import { AutomaticPictureControl, LeavePictureOut } from '@/components/automatic-picture';
import { FieldHint } from '@/components/field-hint';
import { LinkPreviewCard } from '@/components/link-preview-card';
import { PreviewImageMaker } from '@/components/preview-image-maker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { PictureProgress } from '@/hooks/use-automatic-picture';
import type { LivePreviewCard } from '@/lib/live-preview-card';
import {
  previewBackgroundFor,
  previewMakerAvailable,
  previewUploadBuckets,
} from '@/lib/preview-image';
import type { PreviewMakerFile } from '@/lib/preview-image-source';
import type { PreviewFieldErrors, RouteFormValues } from '@/lib/route-patch';

/** The form fields this section edits. */
export type LinkPreviewFieldValues = Pick<
  RouteFormValues,
  | 'previewMode'
  | 'previewTitle'
  | 'previewDescription'
  | 'previewImageBucket'
  | 'previewImageKey'
  | 'previewVideoWidth'
  | 'previewVideoHeight'
>;

/**
 * The "Link preview" section of the r2 route form (v1.48.0): what WhatsApp,
 * LinkedIn, Slack, iMessage and similar show when the link is shared. People
 * who open the link still get the file. Shown only for an r2 route that
 * serves one file (the Worker refuses preview details on a wildcard route).
 *
 * The image buckets offered are the deployment's preview image buckets
 * (`previewImageBuckets()`, the buckets in `R2_BUCKET_CUSTOM_DOMAINS`); a
 * stored bucket no longer among them is still listed, disabled, so it shows.
 * `errors` are the form's field errors (`previewFormErrors`), shown as given.
 * `automatic`: links on this domain have an automatic card (`automaticCardsOn`),
 * so the section also offers no card at all; a stored choice is always shown.
 * `card` is the live card (`livePreviewCard`): what a save now would send.
 * `maker` is the route "Create image from file" works for (v1.49.0), shown
 * only while some bucket can take an uploaded image; when the route's file is
 * itself an image (`fileIsImage`: an image file is never answered with a
 * card, so the file is the preview image) it is shown with both actions
 * disabled and that reason beside them, in place of the section's own note
 * (the live card at the end also says no card is sent); until the form's
 * read of the stored type has answered (`maker.checking`) both wait;
 * `maker.onUploadingChange`
 * reports an upload in flight, so the form holds saving until the image
 * fields are filled. `picture` is the picture of the link's file, on a domain
 * that shows them (`AUTOMATIC_PICTURE_DOMAINS`); absent says nothing of one.
 */
export function LinkPreviewFields({
  values,
  onChange,
  errors,
  maker,
  fileIsImage = false,
  automatic = false,
  card,
  picture,
  disabled = false,
}: {
  values: LinkPreviewFieldValues;
  onChange: (patch: Partial<LinkPreviewFieldValues>) => void;
  errors: PreviewFieldErrors;
  /** The route the "Create image from file" action works for; absent hides it. */
  maker?: {
    file: PreviewMakerFile | null;
    targetUnreadable?: boolean;
    /** The read of the file's stored type has not answered: the maker waits. */
    checking?: boolean;
    routePath: string;
    host: string;
    onUploadingChange?: (uploading: boolean) => void;
  };
  /** The route's file is an image: it previews as itself, and no card is sent. */
  fileIsImage?: boolean;
  /** A PDF or film on this domain has a card by itself. */
  automatic?: boolean;
  /** The live card; absent shows none. */
  card?: LivePreviewCard;
  picture?:
    | {
        progress: PictureProgress | null;
        /** The link has one, and whether it is of the file as it is now. */
        stored: boolean;
        fits: boolean | undefined;
        onAsk: () => void;
        onLeaveOut: () => void;
      }
    | undefined;
  disabled?: boolean;
}): React.ReactElement {
  const buckets: readonly string[] = previewImageBuckets();
  const { previewMode } = values;
  const stored = values.previewImageBucket;
  const storedOutside = stored !== '' && !buckets.includes(stored);
  // Nothing to make an image for without a bucket to put it in
  const showMaker = maker !== undefined && previewUploadBuckets().length > 0;
  // One explanation for an image file: the maker's own line when it can show
  // it, else the section's note (no maker, or no secure context)
  const makerExplainsImage = showMaker && previewMakerAvailable();
  // Judged by the stored type once the form's read of it has answered; until
  // then the maker waits, with no image reason
  const makerChecking = maker?.checking === true;
  const makerFileIsImage = fileIsImage && !makerChecking;
  const {
    title: titleError,
    image: imageError,
    videoWidth: widthError,
    videoHeight: heightError,
  } = errors;

  return (
    <section
      aria-labelledby="link-preview-heading"
      className="space-y-3 rounded-lg border border-charcoal-200 p-3"
    >
      <div className="space-y-0.5">
        <h3 id="link-preview-heading" className="font-inter text-sm font-medium text-charcoal-700">
          Link preview
        </h3>
        <p className="font-inter text-tiny text-muted-foreground">
          Optional. The card WhatsApp, LinkedIn, Slack, iMessage and similar apps show when this
          link is shared. People who open the link still get the file.{' '}
          {automatic
            ? 'On this domain a PDF or film has one by itself; with a title you write your own.'
            : 'Leave the title empty for no card.'}{' '}
          Clearing the title clears every field below it.
        </p>
      </div>

      {(automatic || previewMode !== '') && (
        <div className="space-y-1">
          <Label htmlFor="previewMode">Card</Label>
          <select
            id="previewMode"
            value={previewMode}
            disabled={disabled}
            onChange={e => onChange({ previewMode: e.target.value })}
            className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
          >
            <option value="">
              {automatic ? 'Automatic, or the details below' : 'The details below'}
            </option>
            <option value="none">No card: apps get the bare file</option>
            {/* Stored by another version: shown, and kept unless it is changed */}
            {previewMode !== '' && previewMode !== 'none' && (
              <option value={previewMode}>{previewMode} (not supported here)</option>
            )}
          </select>
          {previewMode === 'none' && values.previewTitle.trim() !== '' && (
            <output className="block font-inter text-tiny text-muted-foreground">
              Saving removes the title, text and image this link has now.
            </output>
          )}
        </div>
      )}

      {fileIsImage && !makerExplainsImage && (
        <p role="note" className="font-inter text-tiny text-muted-foreground">
          This file is an image: a shared link already shows the image itself, so these details are
          not sent as a card.
        </p>
      )}

      {previewMode !== 'none' && (
        <>
          <div className="space-y-1">
            <FieldHint
              htmlFor="previewTitle"
              label="Title"
              hint={`Up to ${PREVIEW_TITLE_MAX_LENGTH} characters, on one line. ${automatic ? "Without one, the automatic card takes a title from the link's address." : 'Required for a card.'}`}
            />
            <Input
              id="previewTitle"
              value={values.previewTitle}
              maxLength={PREVIEW_TITLE_MAX_LENGTH}
              disabled={disabled}
              aria-invalid={titleError !== null}
              onChange={e => onChange({ previewTitle: e.target.value })}
              placeholder="Annual report 2026"
            />
            {titleError && (
              <p role="alert" className="text-sm text-destructive">
                {titleError}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <FieldHint
              htmlFor="previewDescription"
              label="Description"
              hint={`Up to ${PREVIEW_DESCRIPTION_MAX_LENGTH} characters. Shown under the title on most platforms.`}
            />
            <Textarea
              id="previewDescription"
              value={values.previewDescription}
              maxLength={PREVIEW_DESCRIPTION_MAX_LENGTH}
              disabled={disabled}
              onChange={e => onChange({ previewDescription: e.target.value })}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <FieldHint
                htmlFor="previewImageBucket"
                label="Image bucket"
                hint="A bucket with its own web address (an R2 custom domain), so platforms can load the image."
              />
              <select
                id="previewImageBucket"
                value={values.previewImageBucket}
                disabled={disabled}
                aria-invalid={imageError !== null}
                onChange={e =>
                  // "No image" is the one choice that clears the key too
                  onChange(
                    e.target.value === ''
                      ? { previewImageBucket: '', previewImageKey: '' }
                      : { previewImageBucket: e.target.value },
                  )
                }
                className="h-9 w-full rounded-md border border-input bg-transparent px-3 font-mono text-sm"
              >
                <option value="">No image</option>
                {storedOutside && (
                  <option value={stored} disabled>
                    {stored} (no custom domain)
                  </option>
                )}
                {buckets.map(bucket => (
                  <option key={bucket} value={bucket}>
                    {bucket}
                  </option>
                ))}
              </select>
              {buckets.length === 0 && (
                <p className="font-inter text-tiny text-muted-foreground">
                  No bucket has a custom domain in this deployment, so a card has no image.
                </p>
              )}
            </div>
            <div className="space-y-1">
              <FieldHint
                htmlFor="previewImageKey"
                label="Image key"
                hint={`A JPEG or PNG of at most ${PREVIEW_IMAGE_MAX_KB} KB, ideally 1200 x 630 pixels. Upload it on the Storage page first, or make one below; its size is read from the file when you save.`}
              />
              <Input
                id="previewImageKey"
                value={values.previewImageKey}
                maxLength={PREVIEW_IMAGE_KEY_MAX_LENGTH}
                disabled={disabled}
                aria-invalid={imageError !== null}
                // The key alone: erasing it keeps the bucket, so a new key replaces the image
                onChange={e => onChange({ previewImageKey: e.target.value })}
                placeholder="previews/annual-report-1200x630.jpg"
                className="font-mono"
              />
            </div>
            {imageError && (
              <p role="alert" className="text-sm text-destructive sm:col-span-2">
                {imageError}
              </p>
            )}
          </div>

          {maker && showMaker && (
            <PreviewImageMaker
              // A new file, or a domain with another background, is a new
              // instance: work for the old one is discarded, so no image drawn on
              // another background is kept (the route path is read when the image
              // is uploaded, so typing in the path field keeps a made image)
              // An image route's disabled maker is its own instance too, so no
              // image made before the file was found to be an image is kept
              key={JSON.stringify([
                maker.file?.bucket ?? '',
                maker.file?.key ?? '',
                previewBackgroundFor(maker.host),
                makerFileIsImage,
              ])}
              fileIsImage={makerFileIsImage}
              checking={makerChecking}
              file={maker.file}
              targetUnreadable={maker.targetUnreadable}
              routePath={maker.routePath}
              host={maker.host}
              onUploadingChange={maker.onUploadingChange}
              disabled={disabled}
              onCreated={(bucket, key) =>
                onChange({ previewImageBucket: bucket, previewImageKey: key })
              }
            />
          )}

          <div className="space-y-1">
            <Label className="font-inter text-small text-charcoal-700">
              Video size (MP4 or WebM files only)
            </Label>
            <p className="font-inter text-tiny text-muted-foreground">
              Optional width and height in pixels (up to {PREVIEW_VIDEO_DIMENSION_MAX}). With both
              set, Discord and iMessage can play the video in the card; other platforms show the
              image.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Input
                id="previewVideoWidth"
                aria-label="Video width"
                inputMode="numeric"
                value={values.previewVideoWidth}
                disabled={disabled}
                aria-invalid={widthError !== null}
                onChange={e => onChange({ previewVideoWidth: e.target.value })}
                placeholder="1920"
              />
              <Input
                id="previewVideoHeight"
                aria-label="Video height"
                inputMode="numeric"
                value={values.previewVideoHeight}
                disabled={disabled}
                aria-invalid={heightError !== null}
                onChange={e => onChange({ previewVideoHeight: e.target.value })}
                placeholder="1080"
              />
            </div>
            {(widthError ?? heightError) && (
              <p role="alert" className="text-sm text-destructive">
                {widthError ?? heightError}
              </p>
            )}
          </div>
        </>
      )}

      {card && (
        <LinkPreviewCard
          decision={card}
          pictureAction={
            picture && <LeavePictureOut onClick={picture.onLeaveOut} disabled={disabled} />
          }
        />
      )}
      {picture && <AutomaticPictureControl {...picture} disabled={disabled} />}
    </section>
  );
}
