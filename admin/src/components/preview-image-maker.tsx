import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { storageKeys } from '@/hooks/use-storage';
import { api } from '@/lib/api-client';
import { ApiError, MalformedAnswerError } from '@/lib/api-error';
import { showNoteWarning } from '@/lib/note-warning';
import {
  defaultPreviewImageBucket,
  momentSeconds,
  PREVIEW_MAKER_TEXT,
  PREVIEW_UPLOAD_TIMEOUT_MS,
  type PreviewMakerText,
  type PreviewSourceKind,
  previewBackgroundFor,
  previewImageKeyFor,
  previewMakerAvailable,
  previewMomentText,
  previewSourceDecision,
  previewUploadBuckets,
  shortContentHash,
} from '@/lib/preview-image';
import { imagePreviewCanvas, previewJpeg } from '@/lib/preview-image-canvas';
import { pdfRendererSupported } from '@/lib/preview-image-pdf-loader';
import {
  downloadFile,
  filmFileFrame,
  makerFailureText,
  type PreviewMakerFile,
  pdfFileCanvas,
  readFileDetails,
} from '@/lib/preview-image-source';
import { knownSize } from '@/lib/stored-values';

/** The Worker's code for an upload whose key is taken (409, v1.48.0). */
const STORE_OBJECT_EXISTS = 'STORE_OBJECT_EXISTS';

/**
 * What an image is drawn from: a film is played from a signed address of the
 * route's file, asked for again for every frame (v1.49.0); an image or a PDF
 * from its downloaded or chosen bytes.
 */
type Source =
  | { kind: 'video'; file: PreviewMakerFile }
  | { kind: Exclude<PreviewSourceKind, 'video'>; blob: Blob };

/**
 * A made image; `duration` is the film's length in seconds (0 for any other
 * source), and `moment` the second it was drawn at (0 for any other source):
 * where the browser's seek landed, which can be short of the moment asked
 * for (v1.51.2). The moment box shows it once drawn, and again when a redraw
 * fails.
 */
type Ready = { source: Source; jpeg: Blob; url: string; duration: number; moment: number };

type State =
  | { status: 'idle' }
  | { status: 'working' }
  | { status: 'ready'; ready: Ready; uploadError?: string; drawError?: string }
  | { status: 'uploading'; ready: Ready }
  // Another moment of a film being drawn: the last made image stays shown
  | { status: 'drawing'; ready: Ready }
  | { status: 'done'; bucket: string; key: string }
  | { status: 'error'; message: string };

/**
 * A state an effect cleanup has abandoned, made usable again. Drawing work
 * ends; a made image is dropped too, because the same cleanup has revoked
 * its preview URL (a kept image would show broken): the operator makes it
 * again.
 */
const abandonTransient = (state: State): State =>
  state.status === 'working' ||
  state.status === 'ready' ||
  state.status === 'uploading' ||
  state.status === 'drawing'
    ? { status: 'idle' }
    : state;

/**
 * "Create image from file" (v1.49.0): makes a 1200 x 630 JPEG
 * preview image in the browser from a chosen moment of the route's film or
 * the first page of its PDF, or from a local image ("Use a local image"); on
 * a route whose file is an
 * image a shared link shows the image itself and no card is sent, so the
 * maker is shown with both actions disabled and that reason (`fileIsImage`);
 * until the form's read of the stored type has answered, both wait
 * (`checking`). It uploads it to a preview image bucket under
 * a `previews/` key with a content hash, and fills the form's image bucket
 * and key. Nothing is saved to the route until the form is saved. The PDF
 * renderer (`@/lib/preview-image-pdf`, with pdf.js) is loaded through a
 * dynamic import (`loadPdfRenderer`) only when a PDF is processed, so it is
 * never start-up code. A film is never downloaded: a `<video>` plays it from
 * a signed same-origin address (`api.storage.mediaAddress`), fresh for every
 * frame drawn, so a moment chosen after any pause, however long, gets an
 * address that is still valid.
 *
 * Work in flight belongs to the source it started from: when the route's
 * file changes, or the form closes, a later result is discarded (never
 * filled into a form that now shows something else).
 *
 * `onUploadingChange` reports an upload in flight (true when it starts,
 * false when it ends or this instance goes away), so the form can hold
 * saving until the image fields are filled.
 */
export function PreviewImageMaker({
  file,
  targetUnreadable = false,
  fileIsImage = false,
  checking = false,
  routePath,
  host,
  onCreated,
  onUploadingChange,
  disabled = false,
}: {
  file: PreviewMakerFile | null;
  /** No file because the typed target is one the storage API would not read (its own hint). */
  targetUnreadable?: boolean;
  /**
   * The route's file is itself an image: the file is the card image, so the
   * maker is shown with both actions disabled and the reason under them.
   */
  fileIsImage?: boolean;
  /**
   * The form's read of the file's stored type has not answered yet: both
   * actions wait (`checkingFile`), so the file is never judged by its key
   * alone.
   */
  checking?: boolean;
  routePath: string;
  host: string;
  onCreated: (bucket: string, key: string) => void;
  onUploadingChange?: (uploading: boolean) => void;
  disabled?: boolean;
}): React.ReactElement {
  const [state, setState] = useState<State>({ status: 'idle' });
  // The line under the actions that says why both are off, when they are
  const reasonId = useId();
  const offered = previewUploadBuckets();
  const [chosenBucket, setBucket] = useState<string | null>(null);
  // The film moment to draw, in seconds, as typed
  const [seconds, setSeconds] = useState('0');
  const wanted = chosenBucket ?? (file && defaultPreviewImageBucket(file.bucket)) ?? '';
  const bucket = offered.includes(wanted) ? wanted : '';
  const localInput = useRef<HTMLInputElement>(null);
  const background = previewBackgroundFor(host);
  // A stored image is in the Storage lists at once, not after their refetch
  const queryClient = useQueryClient();

  // The parent keys this component by its source, so a new file is a new
  // instance; the unmount ends this one's generation, and any async result
  // that finishes later is dropped (never filled into the form)
  const generation = useRef(0);
  // Work in flight is also stopped when this instance goes away: a PDF's
  // pdf.js document and worker are destroyed, and an image upload is aborted.
  // The controller is dropped with it: an effect cleanup that
  // keeps the instance (Fast Refresh, a hidden Activity) must not leave every
  // later attempt refused at once
  const stopped = useRef<AbortController | null>(null);
  const stopSignal = () => (stopped.current ??= new AbortController()).signal;
  useEffect(
    () => () => {
      generation.current += 1;
      stopped.current?.abort();
      stopped.current = null;
      // Work this ends never reports back, so a kept instance must not stay
      // busy or show a revoked image: it returns to idle
      setState(abandonTransient);
    },
    [],
  );
  const current = (mine: number) => generation.current === mine;

  // An upload in flight is reported to the form; its end, or this instance
  // going away, reports it over. The latest callback is read when it fires
  const uploading = state.status === 'uploading';
  const reportUploading = useRef(onUploadingChange);
  useEffect(() => {
    reportUploading.current = onUploadingChange;
  });
  useEffect(() => {
    if (!uploading) return undefined;
    reportUploading.current?.(true);
    return () => reportUploading.current?.(false);
  }, [uploading]);

  // The preview's blob URL is released when it is replaced or the form closes
  // (kept while another moment of the film is drawn)
  const readyUrl =
    state.status === 'ready' || state.status === 'uploading' || state.status === 'drawing'
      ? state.ready.url
      : null;
  useEffect(() => {
    if (!readyUrl) return undefined;
    return () => URL.revokeObjectURL(readyUrl);
  }, [readyUrl]);

  /**
   * Draw `source` (at `at` seconds for a film) and show the made image.
   * `kept` is the image shown while another moment of the same film is drawn
   * (Use this moment): it stays shown, with the moment control, and a failure
   * is shown beside it (`drawError`) instead of replacing it.
   */
  async function render(source: Source, at: number, mine: number, kept?: Ready) {
    setState(kept ? { status: 'drawing', ready: kept } : { status: 'working' });
    const fail = (message: PreviewMakerText) => {
      // The image kept is the one that will be uploaded: the box shows its
      // moment again, never the moment that failed
      if (kept) setSeconds(previewMomentText(kept.moment));
      setState(
        kept ? { status: 'ready', ready: kept, drawError: message } : { status: 'error', message },
      );
    };
    const stop = stopSignal();
    try {
      const drawn =
        source.kind === 'video'
          ? await filmFileFrame(source.file, at, background, stop)
          : {
              canvas:
                source.kind === 'pdf'
                  ? await pdfFileCanvas(source.blob, background, stop)
                  : await imagePreviewCanvas(source.blob, background, stop),
              duration: 0,
              at: 0,
            };
      // Drawn after the source changed or the form closed: not encoded
      if (!current(mine)) return;
      const encoded = await previewJpeg(drawn.canvas);
      // Finished after the source changed or the form closed: no blob URL
      if (!current(mine)) return;
      if (!encoded) {
        fail(PREVIEW_MAKER_TEXT.tooLargeImage);
        return;
      }
      // The box shows the moment really drawn, not the one typed
      if (source.kind === 'video') setSeconds(previewMomentText(drawn.at));
      setState({
        status: 'ready',
        ready: {
          source,
          jpeg: encoded.blob,
          url: URL.createObjectURL(encoded.blob),
          duration: drawn.duration,
          moment: source.kind === 'video' ? drawn.at : 0,
        },
      });
    } catch (error) {
      if (current(mine)) fail(makerFailureText(error, 'source'));
    }
  }

  async function fromRouteFile() {
    if (!file || fileIsImage || checking) return;
    const mine = generation.current;
    setState({ status: 'working' });
    try {
      const stop = stopSignal();
      const meta = await readFileDetails(file, stop);
      if (!current(mine)) return;
      // Kind first, then size: the stored type and size are unvalidated data;
      // a film past the limit is refused too
      const decision = previewSourceDecision(meta.httpMetadata?.contentType, file.key, meta.size);
      if ('refusal' in decision) {
        setState({ status: 'error', message: decision.refusal });
        return;
      }
      const { kind } = decision;
      // A film is not downloaded into a blob: the element loads it by range.
      // A new Create always draws moment 0, and the box shows it
      if (kind === 'video') {
        setSeconds('0');
        await render({ kind, file }, 0, mine);
        return;
      }
      // A browser that cannot draw PDFs is told before the file is downloaded
      if (kind === 'pdf' && !pdfRendererSupported()) {
        setState({ status: 'error', message: PREVIEW_MAKER_TEXT.pdfUnsupportedBrowser });
        return;
      }
      const blob = await downloadFile(file, kind, meta, stop);
      if (!current(mine)) return;
      await render({ kind, blob }, 0, mine);
    } catch (error) {
      if (current(mine)) setState({ status: 'error', message: makerFailureText(error, 'source') });
    }
  }

  async function fromLocalFile(chosen: File | undefined) {
    if (!chosen || fileIsImage || checking) return;
    // The same decision as a route's file: kind first, then size
    const decision = previewSourceDecision(chosen.type, chosen.name, chosen.size, { local: true });
    if ('refusal' in decision) {
      setState({ status: 'error', message: decision.refusal });
      return;
    }
    // A film is refused as a local file by the decision above
    if (decision.kind === 'video') return;
    await render({ kind: decision.kind, blob: chosen }, 0, generation.current);
  }

  async function upload(ready: Ready) {
    if (!bucket) return;
    const mine = generation.current;
    const target = bucket;
    setState({ status: 'uploading', ready });
    // A failure keeps the made image so the operator can retry or pick another bucket
    const keepWith = (uploadError: string) => {
      if (current(mine)) setState({ status: 'ready', ready, uploadError });
    };
    const finish = (key: string) => {
      if (!current(mine)) return;
      // The image is stored: the Storage lists show it without waiting
      void queryClient.invalidateQueries({ queryKey: storageKeys.all });
      onCreated(target, key);
      setState({ status: 'done', bucket: target, key });
    };
    // An upload that never settles (a black-holed connection) is given up
    // after a fixed limit: the made image is kept for a retry, the form's
    // Save is released, and moving to a new generation makes a late answer
    // to the abandoned request fill nothing. The request itself is left to
    // end on its own then; it is aborted only when this instance goes away,
    // through the same stop signal as the rest of its work
    const limit = setTimeout(() => {
      if (!current(mine)) return;
      generation.current += 1;
      setState({ status: 'ready', ready, uploadError: PREVIEW_MAKER_TEXT.uploadTimedOut });
    }, PREVIEW_UPLOAD_TIMEOUT_MS);
    let key = '';
    try {
      key = previewImageKeyFor(routePath, await shortContentHash(await ready.jpeg.arrayBuffer()));
      // Closed while hashing: nothing is sent
      if (!current(mine)) return;
      const image = new File([ready.jpeg], key.split('/').pop() ?? 'preview.jpg', {
        type: 'image/jpeg',
      });
      const stored = await api.storage.uploadObject(target, image, key, { signal: stopSignal() });
      // The answer must name the key asked for (`previewImageKeyFor` gives
      // the server's normalised form): another key fills nothing, and the
      // image is kept for another upload
      const storedKey: unknown = stored?.key;
      if (storedKey !== key) {
        keepWith(PREVIEW_MAKER_TEXT.uploadAnswerUnreadable);
        return;
      }
      // The image may show the note of an earlier file at its key
      showNoteWarning(stored);
      finish(key);
    } catch (error) {
      // A success with no stored object is an unreadable answer, not a refusal
      if (error instanceof MalformedAnswerError) {
        keepWith(PREVIEW_MAKER_TEXT.uploadAnswerUnreadable);
        return;
      }
      // Only the "object exists" conflict (STORE_OBJECT_EXISTS) can mean the
      // image is already stored: any other 409, such as a refused replacement
      // of a route's preview image (STORE_PREVIEW_IMAGE_IN_USE), is shown
      // with its fixed text, whatever the stored object's size
      if (
        !(
          key &&
          error instanceof ApiError &&
          error.status === 409 &&
          error.code === STORE_OBJECT_EXISTS
        )
      ) {
        keepWith(makerFailureText(error, 'upload'));
        return;
      }
      // The key carries the image's hash: an object there of the same byte
      // length is this very image, uploaded before, and is used as it is.
      // Anything else at that key is another file: never taken for it
      if (!current(mine)) return;
      try {
        const existing: { size: unknown } = await api.storage.getObjectMeta(
          target,
          key,
          stopSignal(),
        );
        if (knownSize(existing.size) && existing.size === ready.jpeg.size) {
          finish(key);
          return;
        }
        keepWith(PREVIEW_MAKER_TEXT.conflict);
      } catch {
        // The read-back of the object at the image's key: no refusal of it
        // describes the operator's request, so the generic text
        keepWith(PREVIEW_MAKER_TEXT.failed);
      }
    } finally {
      clearTimeout(limit);
    }
  }

  // Without a secure context there is no SHA-256 for the upload key: say so
  // up front instead of making an image that cannot be uploaded
  if (!previewMakerAvailable()) {
    return (
      <div className="space-y-2 rounded-md border border-dashed border-charcoal-200 p-2">
        <p role="note" className="text-xs text-muted-foreground">
          {PREVIEW_MAKER_TEXT.insecureContext}
        </p>
      </div>
    );
  }

  const busy =
    disabled ||
    fileIsImage ||
    checking ||
    state.status === 'working' ||
    state.status === 'uploading' ||
    state.status === 'drawing';
  // The one line that says why both actions are off, if they are
  const reason = fileIsImage
    ? PREVIEW_MAKER_TEXT.fileIsImage
    : checking
      ? PREVIEW_MAKER_TEXT.checkingFile
      : null;
  const missingFileText = targetUnreadable
    ? PREVIEW_MAKER_TEXT.targetUnreadable
    : PREVIEW_MAKER_TEXT.targetFirst;

  const ready =
    state.status === 'ready' || state.status === 'uploading' || state.status === 'drawing'
      ? state.ready
      : null;
  const uploadError = state.status === 'ready' ? state.uploadError : undefined;
  const drawError = state.status === 'ready' ? state.drawError : undefined;

  return (
    <div className="space-y-2 rounded-md border border-dashed border-charcoal-200 p-2">
      <div className="flex flex-wrap items-center gap-2">
        {/* The hover text is on a wrapper: a disabled Button has
            pointer-events: none, so its own title would never show */}
        <span title={reason ?? (file ? undefined : missingFileText)}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !file}
            aria-describedby={reason ? reasonId : undefined}
            onClick={() => void fromRouteFile()}
          >
            Create image from file
          </Button>
        </span>
        <span title={reason ?? undefined}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            aria-describedby={reason ? reasonId : undefined}
            onClick={() => localInput.current?.click()}
          >
            Use a local image
          </Button>
        </span>
        <input
          ref={localInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          aria-label="Local image"
          disabled={fileIsImage || checking}
          className="hidden"
          onChange={e => {
            const input = e.currentTarget;
            const chosen = input.files?.[0];
            // Cleared at once, so choosing the same file again (after a
            // refusal or a failed upload) is a new change
            input.value = '';
            void fromLocalFile(chosen);
          }}
        />
        {state.status === 'working' && (
          <output className="text-xs text-muted-foreground">Making the image…</output>
        )}
      </div>

      {reason && (
        <p id={reasonId} className="text-xs text-muted-foreground">
          {reason}
        </p>
      )}

      {state.status === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      )}

      {ready && (
        <div className="space-y-2">
          <img
            src={ready.url}
            alt="Card to upload"
            width={300}
            height={158}
            className="rounded-sm border"
          />
          {ready.source.kind === 'video' && (
            <div className="flex items-center gap-2">
              <label htmlFor="previewFrameSeconds" className="text-xs text-charcoal-700">
                Moment (seconds{ready.duration > 0 ? `, up to ${Math.floor(ready.duration)}` : ''})
              </label>
              <Input
                id="previewFrameSeconds"
                inputMode="decimal"
                value={seconds}
                onChange={e => setSeconds(e.target.value)}
                className="h-8 w-24"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void render(ready.source, momentSeconds(seconds), generation.current, ready)
                }
              >
                {state.status === 'drawing' ? 'Drawing…' : 'Use this moment'}
              </Button>
            </div>
          )}
          {drawError && (
            <p role="alert" className="text-sm text-destructive">
              {drawError}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="previewMakerBucket" className="text-xs text-charcoal-700">
              Upload to
            </label>
            <select
              id="previewMakerBucket"
              value={bucket}
              disabled={busy}
              onChange={e => setBucket(e.target.value)}
              className="h-8 rounded-md border border-input bg-transparent px-2 font-mono text-sm"
            >
              <option value="">Choose a bucket</option>
              {offered.map(name => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <Button
              type="button"
              size="sm"
              disabled={busy || !bucket}
              onClick={() => void upload(ready)}
            >
              {state.status === 'uploading' ? 'Uploading…' : 'Upload image'}
            </Button>
          </div>
          {!bucket && (
            <p className="text-xs text-muted-foreground">{PREVIEW_MAKER_TEXT.chooseBucket}</p>
          )}
          {uploadError && (
            <p role="alert" className="text-sm text-destructive">
              {uploadError}
            </p>
          )}
        </div>
      )}

      {state.status === 'done' && (
        <output className="block text-xs text-muted-foreground">
          Uploaded as {state.bucket}/{state.key}. Save the route to use it.
        </output>
      )}
    </div>
  );
}
