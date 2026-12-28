import {
  formatByteSize,
  HIDDEN_KEY_CHARACTER_MESSAGE,
  hasHiddenKeyCharacter,
  normalizeR2Key,
} from '@bifrost/shared';
import {
  ArrowRightLeft,
  ArrowUpRight,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  File,
  Folder,
  Globe,
  HardDrive,
  Info,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import {
  CommentIndicator,
  CommentTextarea,
  CommentUnreadableIndicator,
} from '@/components/comment-field';
import { PaginationControls } from '@/components/pagination-controls';
import { PicturesLeftWarning } from '@/components/pictures-left-warning';
import { PurgeKeyWarning } from '@/components/purge-key-warning';
import { ReadFailure } from '@/components/read-failure';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  useDeleteObject,
  useMoveObject,
  usePurgeCache,
  useRenameObject,
  useRoutesByTarget,
  useSetObjectComment,
  useStorageBuckets,
  useStorageObjects,
  useUpdateObjectMetadata,
  useUploadObject,
} from '@/hooks';
import { useReadError } from '@/hooks/use-read-error';
import { SHOWN_OBJECT_NOTICE, useShownObject } from '@/hooks/use-shown-object';
import { UPLOAD_ANSWER_UNREADABLE } from '@/hooks/use-storage';
import type {
  PurgeCacheResult,
  R2MetadataUpdate,
  R2ObjectInfo,
  StorageListParams,
} from '@/lib/api-client';
import { storageApi } from '@/lib/api-client';
import { ApiError, MalformedAnswerError } from '@/lib/api-error';
import { getPersistedPageSize, getR2ObjectUrl, persistPageSize } from '@/lib/constants';
import { STAYS, showNoteWarning } from '@/lib/note-warning';
import { purgeCacheMessages } from '@/lib/purge-cache-messages';
import {
  isMoveIncompleteError,
  isNoteChangedError,
  isObjectChangedError,
  storageFailureText,
  storageWriteMayHaveLanded,
} from '@/lib/storage-write-outcome';
import { isUnanswered, OFFLINE_READ, waitingText } from '@/lib/unanswered';
import { copyToClipboard } from '@/lib/utils';

const MAX_UPLOAD_SIZE = 100 * 1024 * 1024; // 100MB

function getBasename(key: string): string {
  const parts = key.split('/');
  return parts[parts.length - 1] || key;
}

function getContentTypeLabel(contentType?: string): string {
  if (!contentType) return '-';
  const map: Record<string, string> = {
    'application/pdf': 'PDF',
    'application/json': 'JSON',
    'text/html': 'HTML',
    'text/css': 'CSS',
    'text/plain': 'Text',
    'image/png': 'PNG',
    'image/jpeg': 'JPEG',
    'image/gif': 'GIF',
    'image/svg+xml': 'SVG',
    'image/webp': 'WebP',
    'video/mp4': 'MP4',
    'application/zip': 'ZIP',
    'application/javascript': 'JS',
    'text/javascript': 'JS',
  };
  return map[contentType] || contentType.split('/').pop() || contentType;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function validateObjectKey(key: string): string | null {
  if (!key) return 'Key is required';
  if (key.includes('//')) return 'Key must not contain double slashes';
  if (key.startsWith('/')) return 'Key must not start with a slash';
  if (key.endsWith('/')) return 'Key must not end with a slash';
  if (!/^[a-zA-Z0-9/_\-.]+$/.test(key))
    return 'Key may only contain letters, numbers, /, -, _, and .';
  return null;
}

/**
 * The refusal of a new key as typed or picked, before it is cleaned: the
 * cleaning would drop a hidden character without a word. The Worker's rule and
 * text.
 */
const newKeyError = (raw: string, normalized: string): string | null => {
  if (hasHiddenKeyCharacter(raw)) return HIDDEN_KEY_CHARACTER_MESSAGE;
  return normalized ? validateObjectKey(normalized) : 'Key is empty after normalization';
};

/**
 * The file just chosen in `input`, or null: none, or one over the limit, which
 * also empties the field, so an earlier choice is never sent under the name of a
 * refused one.
 */
function chosenFile(input: HTMLInputElement): globalThis.File | null {
  const selected = input.files?.[0];
  if (!selected) return null;
  if (selected.size <= MAX_UPLOAD_SIZE) return selected;
  toast.error('File exceeds 100MB limit');
  input.value = '';
  return null;
}

/** The toast of a failed rename or move: one that did not finish says what is where. */
const showMoveFailure = (action: string, error: unknown) =>
  toast.error(storageFailureText(action, error), isMoveIncompleteError(error) ? STAYS : undefined);

/** The toast of a failed upload or Replace. */
const uploadFailureText = (action: string, error: unknown): string =>
  error instanceof MalformedAnswerError
    ? UPLOAD_ANSWER_UNREADABLE
    : storageFailureText(action, error);

/** The three settings of a file as the edit form shows them: a missing one is blank. */
const shownSettings = ({ httpMetadata }: R2ObjectInfo) => ({
  contentType: httpMetadata?.contentType ?? '',
  cacheControl: httpMetadata?.cacheControl ?? '',
  contentDisposition: httpMetadata?.contentDisposition ?? '',
});

function showPurgeCacheToast(result: PurgeCacheResult) {
  for (const message of purgeCacheMessages(result)) toast[message.kind](message.text);
}

// =============================================================================
// Upload Dialog
// =============================================================================

function UploadDialog({
  onOpenChange,
  bucket,
  prefix,
}: {
  onOpenChange: (open: boolean) => void;
  bucket: string;
  prefix: string;
}) {
  const upload = useUploadObject();
  const [file, setFile] = useState<File | null>(null);
  const [key, setKey] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Normalize to lowercase-kebab (v1.27.0). The dashboard always submits the
  // normalized key (the live "Saved as" preview shows it), so dashboard uploads
  // are clean on every environment; the server R2_KEY_NORMALIZE flag governs
  // programmatic callers. Validate the normalized form (what's actually sent).
  const normalizedKey = key ? normalizeR2Key(key) : '';
  const keyError = key ? newKeyError(key, normalizedKey) : null;

  const isSubmitDisabled = !file || !key || !!keyError || upload.isPending;

  const disabledReason = upload.isPending
    ? 'Upload in progress'
    : !file
      ? 'No file selected'
      : !key
        ? 'Object key is required'
        : keyError
          ? keyError
          : null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = chosenFile(e.target);
    setFile(selected);
    if (!selected) return;
    if (!key || hasHiddenKeyCharacter(key)) {
      // Clean the OS filename (caps + spaces) at the source. One with a hidden
      // character goes in as it is, so that the field refuses it
      const picked = prefix + selected.name;
      setKey(hasHiddenKeyCharacter(picked) ? picked : normalizeR2Key(picked));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file || !key) return;

    try {
      const stored = await upload.mutateAsync({
        bucket,
        file,
        key: normalizedKey,
        options: { overwrite },
      });
      toast.success(`Uploaded ${getBasename(normalizedKey)}`);
      showNoteWarning(stored);
      onOpenChange(false);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      if (status === 413) {
        toast.error('File too large for upload');
      } else if (status === 400) {
        toast.error(`Validation error: ${err instanceof Error ? err.message : 'Unknown error'}`);
      } else {
        toast.error(uploadFailureText('Upload', err));
      }
    }
  };

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-inter font-semibold text-blue-950">Upload File</DialogTitle>
          <DialogDescription className="font-inter">
            Upload a file to <code className="font-mono text-blue-600">{bucket}</code>
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={e => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <Label className="font-inter font-medium text-charcoal-700">File</Label>
            <Input
              ref={fileInputRef}
              type="file"
              onChange={handleFileChange}
              className="font-inter"
            />
            {file && (
              <p className="font-inter text-tiny text-muted-foreground">
                {file.name} ({formatByteSize(file.size)})
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="upload-key" className="font-inter font-medium text-charcoal-700">
                Object Key
              </Label>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Info className="h-3.5 w-3.5 cursor-help text-charcoal-400" />
                </TooltipTrigger>
                <TooltipContent side="right" className="max-w-64">
                  The full path to the object within the bucket. Use forward slashes for folders,
                  e.g. images/logos/logo.png
                </TooltipContent>
              </Tooltip>
            </div>
            <Input
              id="upload-key"
              value={key}
              onChange={e => setKey(e.target.value)}
              placeholder={`${prefix}my-file.ext`}
              required
              className="font-mono"
            />
            {keyError ? (
              <p className="font-inter text-tiny text-destructive">{keyError}</p>
            ) : key && normalizedKey !== key ? (
              <p className="font-inter text-tiny text-muted-foreground">
                Saved as <code className="font-mono text-blue-600">{normalizedKey}</code>
              </p>
            ) : (
              <p className="font-inter text-tiny text-muted-foreground">
                lowercase, hyphens not spaces; use / for folders
              </p>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border p-3">
            <div className="space-y-0.5">
              <Label htmlFor="overwrite" className="font-inter font-medium text-charcoal-700">
                Overwrite
              </Label>
              <p className="font-inter text-tiny text-muted-foreground">
                Replace existing file if it exists
              </p>
            </div>
            <Switch id="overwrite" checked={overwrite} onCheckedChange={setOverwrite} />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="font-inter"
            >
              Cancel
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex">
                  <Button
                    type="submit"
                    disabled={isSubmitDisabled}
                    className="bg-blue-950 font-inter hover:bg-blue-900"
                  >
                    {upload.isPending ? 'Uploading...' : 'Upload'}
                  </Button>
                </span>
              </TooltipTrigger>
              {disabledReason && <TooltipContent>{disabledReason}</TooltipContent>}
            </Tooltip>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// =============================================================================
// Storage Edit Dialog (unified rename + metadata + replace + associated routes)
// =============================================================================

/** That some stored routes could not be read, so a file's list of routes may be short. */
function UnreadableRoutesNote({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="block font-inter text-tiny text-amber-800">
      {count === 1
        ? '1 stored route could not be read, so it may use this file too. The Routes page flags it.'
        : `${count} stored routes could not be read, so they may use this file too. The Routes page flags them.`}
    </span>
  );
}

/**
 * Which routes lose the file when it goes from its address, as far as they can
 * be read: a delete, a rename and a move change no route. The place is always
 * there, out of the layout while `show` is false, so that a screen reader can
 * announce what appears in it.
 */
function RoutesLosingFile({
  bucket,
  objectKey,
  action,
  show = true,
}: {
  bucket: string;
  objectKey: string;
  action: 'delete' | 'rename' | 'move';
  show?: boolean;
}) {
  const { data, unreadable, error, isFetching, isPaused } = useRoutesByTarget(bucket, objectKey);
  const routes = data ?? [];
  // Paused: offline, so an earlier answer is all there is, without an error
  const notRead = error !== null || data === undefined || isPaused;
  const names = routes.slice(0, 5).map(route => `${route.domain}${route.path}`);
  if (!show) return <output className="absolute" />;
  return (
    // A status, so that what arrives after the dialog opened is read out
    <output className="block space-y-1 font-inter text-tiny break-words text-amber-800">
      {/* Also over an earlier answer: a list read before is not proof of now */}
      {isFetching ? (
        <span className="block text-muted-foreground">Looking for routes that use it...</span>
      ) : (
        notRead && (
          <span className="block">
            The routes that use this file could not be read, so it is not known{' '}
            {routes.length > 0 ? 'which do now.' : 'whether any does.'}
          </span>
        )
      )}
      {routes.length > 0 && (
        <span className="block">
          {notRead && 'When last read: '}
          {routes.length === 1 ? '1 route uses' : `${routes.length} routes use`} this file:{' '}
          {names.join(', ')}
          {routes.length > names.length ? ', ... ' : '. '}
          {routes.length === 1 ? 'It loses' : 'They lose'} the file when you {action} it.
        </span>
      )}
      <UnreadableRoutesNote count={unreadable} />
      {!isFetching && (
        <span className="block text-muted-foreground">
          Routes that end in /* are not listed, though one may serve this file.
        </span>
      )}
    </output>
  );
}

function StorageEditDialog({
  open,
  onOpenChange,
  bucket,
  object,
  readOnly,
  allowedBuckets,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bucket: string;
  object: R2ObjectInfo;
  readOnly: boolean;
  allowedBuckets: string[];
}) {
  const navigate = useNavigate();
  const rename = useRenameObject();
  const updateMeta = useUpdateObjectMetadata();
  const upload = useUploadObject();
  const setNote = useSetObjectComment();
  const purgeCacheMutation = usePurgeCache();
  // The version on show, which every write below names
  const { shown, notice, checking, blocked, recheck, showStored } = useShownObject(bucket, object);

  // File preview
  const fileUrl = getR2ObjectUrl(bucket, object.key);
  const objectContentType = shown.httpMetadata?.contentType;
  const isImage = objectContentType?.startsWith('image/');
  const isPdf = objectContentType === 'application/pdf';

  // Rename state. The dashboard renames to the NORMALIZED key (v1.27.0); the
  // live "Saved as" preview shows it. `keyChanged` compares the RAW field to the
  // current key so merely opening the dialog never auto-renames a mixed-case
  // object — only an actual edit does.
  const [newKey, setNewKey] = useState(object.key);
  // One write of the version on show at a time: a second one would name a
  // version, or a place, the first has just replaced
  const writing = updateMeta.isPending || upload.isPending || rename.isPending || setNote.isPending;
  const onHold = writing || blocked;
  const holdReason = rename.isPending
    ? 'Rename in progress'
    : writing
      ? 'Another change is being saved'
      : 'What is stored now is not known';
  const normalizedNewKey = newKey ? normalizeR2Key(newKey) : '';
  const keyChanged = newKey !== object.key;
  // An unchanged name is no new one: an object may hold a hidden character already
  const keyError = newKey && keyChanged ? newKeyError(newKey, normalizedNewKey) : null;
  // Mirror the upload dialog: the Rename button must always explain why it is
  // disabled instead of going silently dead — the dominant case is caps/spaces
  // that normalize back to the current key (a genuine no-op rename).
  const renameDisabled =
    !keyChanged || !!keyError || !normalizedNewKey || normalizedNewKey === object.key || onHold;
  const renameDisabledReason = onHold
    ? holdReason
    : !keyChanged
      ? 'Edit the name to rename'
      : keyError
        ? keyError
        : !normalizedNewKey
          ? 'Object key is required'
          : normalizedNewKey === object.key
            ? 'Normalized name matches the current name'
            : null;

  // Metadata state. `savedSettings` are the values last shown or saved: a save
  // sends only what differs from them
  const [settings, setSettings] = useState(() => shownSettings(object));
  const [savedSettings, setSavedSettings] = useState(settings);
  const editSetting = (name: keyof typeof settings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setSettings({ ...settings, [name]: e.target.value });

  // Comment state. A note that could not be read is null: none is shown or
  // edited, or a save would replace one nobody saw
  const [savedComment, setSavedComment] = useState<string | null>(
    object.commentUnreadable ? null : (object.comment ?? ''),
  );
  const [comment, setComment] = useState(savedComment ?? '');
  const commentChanged = savedComment !== null && comment !== savedComment;
  // Somebody changed the note since this form showed it
  const [noteConflict, setNoteConflict] = useState(false);

  // Replace file state
  const [replaceFile, setReplaceFile] = useState<File | null>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  // Move state
  const [moveOpen, setMoveOpen] = useState(false);

  // Associated routes
  const {
    data: associatedRoutes,
    unreadable: unreadableRoutes,
    isPending: routesLoading,
    refetch: refetchRoutes,
    isFetching: routesFetching,
    isPaused: routesPaused,
    error: routesQueryError,
  } = useRoutesByTarget(bucket, object.key);
  const routesError = useReadError(
    { error: routesQueryError, isFetching: routesFetching },
    `${bucket}/${object.key}`,
  );
  // A route shows this object as its link-preview image (v1.48.0), also one
  // that serves it too (`previewImage`, whose usage is 'file')
  const usedAsPreviewImage =
    associatedRoutes?.some(
      route => route.usage === 'preview-image' || route.previewImage === true,
    ) ?? false;

  const handleRename = async () => {
    // Skip when nothing changed, on error, or when the normalized target equals
    // the current key (renaming to itself).
    if (!keyChanged || keyError || !normalizedNewKey || normalizedNewKey === object.key) return;
    try {
      const stored = await rename.mutateAsync({
        bucket,
        oldKey: object.key,
        newKey: normalizedNewKey,
      });
      toast.success(`Renamed to ${getBasename(normalizedNewKey)}`);
      showNoteWarning(stored);
      onOpenChange(false);
    } catch (err) {
      showMoveFailure('Rename', err);
    }
  };

  /**
   * Take the settings of the version now on show. A field takes its current
   * value only while it still holds `untouched`, its value when the write was
   * sent: the fields stay open meanwhile, and what was typed stays.
   */
  const takeSettings = (now: R2ObjectInfo, untouched: typeof settings) => {
    const current = shownSettings(now);
    setSettings(held => ({
      contentType:
        held.contentType === untouched.contentType ? current.contentType : held.contentType,
      cacheControl:
        held.cacheControl === untouched.cacheControl ? current.cacheControl : held.cacheControl,
      contentDisposition:
        held.contentDisposition === untouched.contentDisposition
          ? current.contentDisposition
          : held.contentDisposition,
    }));
    setSavedSettings(current);
  };

  /** Show what is stored now; what was typed or chosen stays. */
  const showCurrent = async (reason: 'changed' | 'reread') => {
    const now = await recheck(reason);
    if (!now) return;
    takeSettings(now, savedSettings);
    // A note read before stays when this read of it failed
    if (now.commentUnreadable) return;
    const note = now.comment ?? '';
    setComment(held => (held === (savedComment ?? '') ? note : held));
    // Another note than the one shown so far: it is shown beside what was typed
    // before a save can replace it
    if (note !== (savedComment ?? '')) setNoteConflict(true);
    setSavedComment(note);
  };

  /** After a failed Replace, Save Metadata or Save Comment: look at what is there now, if it may differ. */
  const settleFailedWrite = async (error: unknown) => {
    if (isObjectChangedError(error)) await showCurrent('changed');
    else if (storageWriteMayHaveLanded(error)) await showCurrent('reread');
  };

  const handleMetadataSave = async () => {
    // Only the fields that were edited: an emptied one is sent as '' and clears
    // the setting
    const metadata: R2MetadataUpdate = Object.fromEntries(
      Object.entries(settings).filter(
        ([name, value]) => value !== savedSettings[name as keyof typeof settings],
      ),
    );
    if (Object.keys(metadata).length === 0) {
      toast.success('No changes to save');
      return;
    }
    const sent = settings;
    try {
      const stored = await updateMeta.mutateAsync({
        bucket,
        key: object.key,
        metadata: { ...metadata, expectedVersion: shown.version },
      });
      takeSettings(
        showStored({ httpMetadata: { ...shown.httpMetadata, ...metadata }, ...stored }),
        sent,
      );
      toast.success('Metadata updated');
    } catch (err) {
      toast.error(storageFailureText('Update', err));
      await settleFailedWrite(err);
    }
  };

  const [noteLoading, setNoteLoading] = useState(false);
  /** Read a note that could not be read; nothing else on show changes. */
  const rereadNote = async () => {
    setNoteLoading(true);
    try {
      const now = await storageApi.getObjectMeta(bucket, object.key);
      if (now.commentUnreadable) throw new Error('unreadable');
      setComment(now.comment ?? '');
      setSavedComment(now.comment ?? '');
    } catch {
      toast.error('The note could still not be read. Try again in a moment.');
    } finally {
      setNoteLoading(false);
    }
  };

  /**
   * After a save that was refused because the note had changed: show
   * the current one beside what was typed, which stays. Unread, nothing changes,
   * and the next save is refused again.
   */
  const showCurrentNote = async () => {
    try {
      const now = await storageApi.getObjectMeta(bucket, object.key);
      if (now.commentUnreadable) return;
      setSavedComment(now.comment ?? '');
      setNoteConflict(true);
    } catch {
      // The toast has said that nothing was saved
    }
  };

  const handleCommentSave = async () => {
    try {
      const saved = await setNote.mutateAsync({
        bucket,
        key: object.key,
        comment: comment.trim() || null,
        expectedComment: savedComment || null,
      });
      const note = saved.comment ?? '';
      setComment(note);
      setSavedComment(note);
      setNoteConflict(false);
      toast.success(note ? 'Comment saved' : 'Comment cleared');
    } catch (err) {
      toast.error(storageFailureText('Comment save', err));
      if (isNoteChangedError(err)) await showCurrentNote();
      else await settleFailedWrite(err);
    }
  };

  const handleReplace = async () => {
    if (!replaceFile) return;
    // The browser sends a file whose type it does not know as
    // application/octet-stream, which would replace the stored type.
    // `File` alone is the icon here
    const file =
      replaceFile.type === '' && objectContentType
        ? new globalThis.File([replaceFile], replaceFile.name, { type: objectContentType })
        : replaceFile;
    try {
      const stored = await upload.mutateAsync({
        bucket,
        file,
        key: object.key,
        options: { overwrite: true, expectedVersion: shown.version },
      });
      takeSettings(showStored(stored), savedSettings);
      toast.success(`Replaced ${getBasename(object.key)}`);
      // Only the file that was sent: another may have been chosen meanwhile
      setReplaceFile(held => (held === replaceFile ? null : held));
      const chooser = replaceInputRef.current;
      if (chooser?.files?.[0] === replaceFile) chooser.value = '';
    } catch (err) {
      toast.error(uploadFailureText('Replace', err));
      await settleFailedWrite(err);
    }
  };

  const handleReplaceFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setReplaceFile(chosenFile(e.target));
  };

  const handlePurgeCache = async () => {
    try {
      const result = await purgeCacheMutation.mutateAsync({ bucket, key: object.key });
      showPurgeCacheToast(result);
    } catch (err) {
      toast.error(`Purge failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const targetBuckets = allowedBuckets.filter(b => b !== bucket);

  return (
    <>
      <Dialog open={open && !moveOpen} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl lg:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="font-inter font-semibold text-blue-950">
              Edit Object
            </DialogTitle>
            <DialogDescription className="font-inter">
              <code className="font-mono text-blue-600">{getBasename(object.key)}</code> in{' '}
              <code className="font-mono text-blue-600">{bucket}</code>
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-6">
            {notice && (
              <output
                data-testid="shown-object-notice"
                className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 font-inter text-small text-amber-800"
              >
                <span className="flex-1">{SHOWN_OBJECT_NOTICE[notice]}</span>
                {(notice === 'gone' || notice === 'unknown' || notice === 'unversioned') && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void showCurrent('reread')}
                    disabled={checking || writing}
                    className="font-inter"
                  >
                    {checking ? 'Checking...' : 'Check again'}
                  </Button>
                )}
              </output>
            )}

            {/* File Preview */}
            {isImage && fileUrl && (
              <div className="rounded-lg border border-charcoal-100 overflow-hidden bg-muted/30">
                <img
                  src={fileUrl}
                  alt={getBasename(object.key)}
                  className="max-h-[200px] w-full object-contain"
                  onError={e => {
                    e.currentTarget.parentElement!.style.display = 'none';
                  }}
                />
              </div>
            )}
            {isPdf && fileUrl && (
              <div className="rounded-lg border border-charcoal-100 overflow-hidden bg-muted/30">
                <object
                  data={fileUrl}
                  type="application/pdf"
                  title={getBasename(object.key)}
                  className="h-[250px] w-full"
                >
                  <p className="p-4 text-center text-sm text-muted-foreground">
                    Unable to preview PDF.{' '}
                    <a
                      href={fileUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 underline"
                    >
                      Open in browser
                    </a>
                  </p>
                </object>
              </div>
            )}

            {fileUrl && (
              <div className="flex items-center gap-1.5">
                <a
                  href={fileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-blue-600"
                >
                  <ExternalLink className="size-3 shrink-0" />
                  <span className="truncate font-mono">{fileUrl.replace('https://', '')}</span>
                </a>
                <button
                  type="button"
                  onClick={() => void copyToClipboard(fileUrl)}
                  className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-blue-50 hover:text-blue-600"
                  title="Copy link"
                >
                  <Copy className="size-3" />
                </button>
              </div>
            )}

            {/* Object Info */}
            <div className="space-y-2">
              <h4 className="font-inter text-small font-semibold text-charcoal-700">Object Info</h4>
              <div className="rounded-lg border border-charcoal-100 bg-charcoal-50/50 p-3">
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 font-inter text-tiny">
                  <dt className="text-charcoal-500">Key</dt>
                  <dd className="truncate font-mono text-charcoal-700">{object.key}</dd>
                  <dt className="text-charcoal-500">Bucket</dt>
                  <dd className="font-mono text-charcoal-700">{bucket}</dd>
                  <dt className="text-charcoal-500">Size</dt>
                  <dd className="text-charcoal-700">{formatByteSize(shown.size)}</dd>
                  <dt className="text-charcoal-500">Content-Type</dt>
                  <dd className="font-mono text-charcoal-700">{objectContentType || '-'}</dd>
                  <dt className="text-charcoal-500">Cache-Control</dt>
                  <dd className="font-mono text-charcoal-700">
                    {shown.httpMetadata?.cacheControl || '-'}
                  </dd>
                  <dt className="text-charcoal-500">Content-Disposition</dt>
                  <dd className="font-mono break-words text-charcoal-700">
                    {shown.httpMetadata?.contentDisposition || '-'}
                  </dd>
                  <dt className="text-charcoal-500">Uploaded</dt>
                  <dd className="text-charcoal-700">{formatDate(shown.uploaded)}</dd>
                  <dt className="text-charcoal-500">ETag</dt>
                  <dd className="truncate font-mono text-charcoal-700">{shown.etag}</dd>
                </dl>
              </div>
            </div>

            <div className="border-t border-charcoal-100" />

            {/* Associated Routes */}
            <div className="space-y-2">
              <h4 className="font-inter text-small font-semibold text-charcoal-700">
                Associated Routes
              </h4>
              {routesError && (
                <ReadFailure
                  what="The routes that use this file"
                  error={routesError}
                  onRetry={() => void refetchRoutes()}
                  retrying={routesFetching}
                />
              )}
              {routesPaused && !routesError && (
                <p className="font-inter text-tiny text-amber-800">
                  You are offline, so it is not known which routes use this file
                  {associatedRoutes?.length ? ' now. When last read:' : '.'}
                </p>
              )}
              {(routesError || routesPaused) && !associatedRoutes?.length ? null : routesLoading ? (
                <Skeleton className="h-8 w-full" />
              ) : associatedRoutes && associatedRoutes.length > 0 ? (
                <div className="space-y-1.5">
                  {associatedRoutes.map(route => (
                    <button
                      type="button"
                      key={`${route.domain}:${route.path}`}
                      onClick={() => {
                        onOpenChange(false);
                        void navigate('/routes', { state: { editRoute: route } });
                      }}
                      className="flex w-full items-center gap-2 rounded-md border border-charcoal-100 bg-charcoal-50/50 px-3 py-2 transition-colors hover:border-blue-200 hover:bg-blue-50/50"
                    >
                      <Globe className="h-3.5 w-3.5 text-charcoal-400" />
                      <Badge variant="outline" className="font-mono text-tiny">
                        {route.domain}
                      </Badge>
                      <span className="font-mono text-tiny text-charcoal-700">{route.path}</span>
                      <Badge variant="secondary" className="ml-auto font-inter text-tiny">
                        {route.usage === 'preview-image' ? 'preview image' : route.type}
                      </Badge>
                      <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-blue-700" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="font-inter text-tiny text-muted-foreground">
                  {unreadableRoutes > 0
                    ? 'No route that could be read uses this file'
                    : 'No routes use this file'}
                </p>
              )}
              <UnreadableRoutesNote count={unreadableRoutes} />
              {!readOnly && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handlePurgeCache()}
                  disabled={purgeCacheMutation.isPending}
                  className="font-inter"
                >
                  <RotateCcw className="mr-2 h-3.5 w-3.5" />
                  {purgeCacheMutation.isPending ? 'Purging...' : 'Purge Cache'}
                </Button>
              )}
            </div>

            {!readOnly && (
              <>
                <div className="border-t border-charcoal-100" />

                {/* Comment / Note */}
                <div className="space-y-2">
                  <h4 className="font-inter text-small font-semibold text-charcoal-700">
                    Comment / Note
                  </h4>
                  {savedComment === null ? (
                    <div className="flex flex-wrap items-center gap-3 font-inter text-tiny text-amber-700">
                      <output data-testid="note-unreadable">
                        The note of this file could not be read, so it cannot be edited now. That
                        does not mean there is none.
                      </output>
                      <Button
                        size="sm"
                        variant="outline"
                        className="font-inter aria-disabled:opacity-50"
                        // Not `disabled`, which would take the keyboard focus away from it
                        aria-disabled={noteLoading}
                        onClick={() => {
                          if (!noteLoading) void rereadNote();
                        }}
                      >
                        {noteLoading ? 'Reading...' : 'Try again'}
                      </Button>
                    </div>
                  ) : (
                    <>
                      <CommentTextarea
                        id="edit-comment"
                        value={comment}
                        onChange={setComment}
                        disabled={setNote.isPending}
                        label=""
                      />
                      {noteConflict && commentChanged && (
                        <output
                          data-testid="note-conflict"
                          className="block font-inter text-tiny whitespace-pre-wrap text-amber-700"
                        >
                          {savedComment === ''
                            ? 'This note was removed meanwhile. Save again to store yours.'
                            : `This note was changed meanwhile. It now says: “${savedComment}”. Save again to replace it with yours.`}
                        </output>
                      )}
                      <Button
                        size="sm"
                        onClick={() => void handleCommentSave()}
                        disabled={
                          !commentChanged || writing || checking || notice === 'unversioned'
                        }
                        className="bg-blue-950 font-inter hover:bg-blue-900"
                      >
                        {setNote.isPending ? 'Saving...' : 'Save Comment'}
                      </Button>
                    </>
                  )}
                </div>

                <div className="border-t border-charcoal-100" />

                {/* Replace File */}
                <div className="space-y-2">
                  <h4 className="font-inter text-small font-semibold text-charcoal-700">
                    Replace File
                  </h4>
                  <p className="font-inter text-tiny text-muted-foreground">
                    Upload a new file keeping the same key. The URL will remain the same.
                  </p>
                  {/* v1.48.0: warn before a file is picked; the server's refusal
                      (STORE_PREVIEW_IMAGE_IN_USE) stays the final word */}
                  {usedAsPreviewImage && (
                    <p
                      role="note"
                      data-testid="replace-preview-image-warning"
                      className="font-inter text-tiny text-amber-700"
                    >
                      A route uses this file as its link-preview image, so it cannot be replaced.
                      Upload the new image under a new key and point the route at it.
                    </p>
                  )}
                  <Input
                    ref={replaceInputRef}
                    type="file"
                    onChange={handleReplaceFileChange}
                    className="font-inter"
                  />
                  {replaceFile && (
                    <p className="font-inter text-tiny text-charcoal-600">
                      {replaceFile.name} ({formatByteSize(replaceFile.size)})
                    </p>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleReplace()}
                    disabled={!replaceFile || writing || blocked}
                    className="font-inter"
                  >
                    <RefreshCw className="mr-2 h-3.5 w-3.5" />
                    {upload.isPending ? 'Replacing...' : 'Replace'}
                  </Button>
                </div>

                <div className="border-t border-charcoal-100" />

                {/* Rename */}
                <div className="space-y-2">
                  <h4 className="font-inter text-small font-semibold text-charcoal-700">Rename</h4>
                  <Input
                    value={newKey}
                    onChange={e => setNewKey(e.target.value)}
                    className="font-mono"
                  />
                  {/* Always-on feedback (mirrors the upload dialog) so caps/spaces
                      never fail silently. Order matters: untouched/empty input is
                      checked first (so a cleared field shows the neutral hint, not a
                      contradictory "to ``" amber line beside a disabled button), then
                      the no-op case before "Saved as" so a name that normalizes back
                      to the current key shows the no-op hint, not "Saved as". By the
                      final amber branch the key is a genuine, non-empty rename. */}
                  {keyError ? (
                    <p className="font-inter text-tiny text-destructive">{keyError}</p>
                  ) : !keyChanged || !normalizedNewKey ? (
                    <p className="font-inter text-tiny text-muted-foreground">
                      lowercase, hyphens not spaces; use / for folders
                    </p>
                  ) : normalizedNewKey === object.key ? (
                    <p className="font-inter text-tiny text-muted-foreground">
                      Normalizes to the current name{' '}
                      <code className="font-mono text-blue-600">{getBasename(object.key)}</code> —
                      nothing to rename
                    </p>
                  ) : normalizedNewKey !== newKey ? (
                    <p className="font-inter text-tiny text-muted-foreground">
                      Saved as <code className="font-mono text-blue-600">{normalizedNewKey}</code>
                    </p>
                  ) : (
                    <p className="font-inter text-tiny text-amber-600">
                      Key will change from{' '}
                      <code className="font-mono">{getBasename(object.key)}</code> to{' '}
                      <code className="font-mono">{getBasename(normalizedNewKey)}</code>
                    </p>
                  )}
                  <RoutesLosingFile
                    bucket={bucket}
                    objectKey={object.key}
                    action="rename"
                    show={!renameDisabled || rename.isPending}
                  />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex">
                        <Button
                          size="sm"
                          onClick={() => void handleRename()}
                          disabled={renameDisabled}
                          className="bg-blue-950 font-inter hover:bg-blue-900"
                        >
                          {rename.isPending ? 'Renaming...' : 'Rename'}
                        </Button>
                      </span>
                    </TooltipTrigger>
                    {renameDisabledReason && (
                      <TooltipContent>{renameDisabledReason}</TooltipContent>
                    )}
                  </Tooltip>
                </div>

                {/* Move to Bucket */}
                {targetBuckets.length > 0 && (
                  <>
                    <div className="border-t border-charcoal-100" />
                    <div className="space-y-2">
                      <h4 className="font-inter text-small font-semibold text-charcoal-700">
                        Move to Bucket
                      </h4>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setMoveOpen(true)}
                        disabled={onHold}
                        className="font-inter"
                      >
                        <ArrowRightLeft className="mr-2 h-3.5 w-3.5" />
                        Move to another bucket
                      </Button>
                    </div>
                  </>
                )}

                <div className="border-t border-charcoal-100" />

                {/* HTTP Metadata */}
                <div className="space-y-3">
                  <h4 className="font-inter text-small font-semibold text-charcoal-700">
                    HTTP Metadata
                  </h4>
                  <div className="space-y-2">
                    <Label
                      htmlFor="edit-content-type"
                      className="font-inter text-tiny font-medium text-charcoal-600"
                    >
                      Content-Type
                    </Label>
                    <Input
                      id="edit-content-type"
                      value={settings.contentType}
                      onChange={editSetting('contentType')}
                      placeholder="application/pdf"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label
                      htmlFor="edit-cache-control"
                      className="font-inter text-tiny font-medium text-charcoal-600"
                    >
                      Cache-Control
                    </Label>
                    <Input
                      id="edit-cache-control"
                      value={settings.cacheControl}
                      onChange={editSetting('cacheControl')}
                      placeholder="max-age=3600"
                      className="font-mono"
                    />
                  </div>
                  <div className="space-y-2">
                    <Label
                      htmlFor="edit-content-disposition"
                      className="font-inter text-tiny font-medium text-charcoal-600"
                    >
                      Content-Disposition
                    </Label>
                    <Input
                      id="edit-content-disposition"
                      value={settings.contentDisposition}
                      onChange={editSetting('contentDisposition')}
                      placeholder="attachment; filename=file.pdf"
                      className="font-mono"
                    />
                  </div>
                  <Button
                    size="sm"
                    onClick={() => void handleMetadataSave()}
                    disabled={writing || blocked}
                    className="bg-blue-950 font-inter hover:bg-blue-900"
                  >
                    {updateMeta.isPending ? 'Saving...' : 'Save Metadata'}
                  </Button>
                </div>
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* Move Dialog (opened from within edit dialog) */}
      {moveOpen && (
        <MoveDialog
          open={moveOpen}
          onOpenChange={isOpen => {
            setMoveOpen(isOpen);
            if (!isOpen) onOpenChange(false);
          }}
          bucket={bucket}
          objectKey={object.key}
          allowedBuckets={allowedBuckets}
        />
      )}
    </>
  );
}

// =============================================================================
// Move Dialog
// =============================================================================

function MoveDialog({
  open,
  onOpenChange,
  bucket,
  objectKey,
  allowedBuckets,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  bucket: string;
  objectKey: string;
  allowedBuckets: string[];
}) {
  const move = useMoveObject();
  const targetBuckets = allowedBuckets.filter(b => b !== bucket);
  const [destinationBucket, setDestinationBucket] = useState(targetBuckets[0] || '');
  const [destinationKey, setDestinationKey] = useState(objectKey);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!destinationBucket) return;

    try {
      const stored = await move.mutateAsync({
        bucket,
        key: objectKey,
        destinationBucket,
        destinationKey: destinationKey !== objectKey ? destinationKey : undefined,
      });
      toast.success(`Moved to ${destinationBucket}`);
      showNoteWarning(stored);
      onOpenChange(false);
    } catch (err) {
      showMoveFailure('Move', err);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-inter font-semibold text-blue-950">
            Move to Bucket
          </DialogTitle>
          <DialogDescription className="font-inter">
            Move <code className="font-mono text-blue-600">{getBasename(objectKey)}</code> from{' '}
            <code className="font-mono text-blue-600">{bucket}</code> to another bucket.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={e => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="dest-bucket" className="font-inter font-medium text-charcoal-700">
              Destination Bucket
            </Label>
            <Select value={destinationBucket} onValueChange={setDestinationBucket}>
              <SelectTrigger id="dest-bucket" className="font-mono">
                <SelectValue placeholder="Select bucket" />
              </SelectTrigger>
              <SelectContent>
                {targetBuckets.map(b => (
                  <SelectItem key={b} value={b} className="font-mono">
                    {b}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label htmlFor="dest-key" className="font-inter font-medium text-charcoal-700">
              Destination Key
            </Label>
            <Input
              id="dest-key"
              value={destinationKey}
              onChange={e => setDestinationKey(e.target.value)}
              required
              className="font-mono"
            />
            <p className="font-inter text-tiny text-muted-foreground">
              Optionally change the key in the destination bucket.
            </p>
          </div>
          <RoutesLosingFile bucket={bucket} objectKey={objectKey} action="move" />
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="font-inter"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!destinationBucket || move.isPending}
              className="bg-blue-950 font-inter hover:bg-blue-900"
            >
              {move.isPending ? 'Moving...' : 'Move'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A listed file with the bucket its row was read from (v1.51.7). An open
 * dialog keeps both, so what it does never follows a later change of the
 * selected bucket (the browser's Back, a link from another page).
 */
interface BucketObject {
  bucket: string;
  object: R2ObjectInfo;
}

// =============================================================================
// Storage Page
// =============================================================================

export function StoragePage() {
  const bucketList = useStorageBuckets();
  const { data: buckets, isPending: bucketsPending, isPaused: bucketsPaused } = bucketList;
  const bucketsError = useReadError(bucketList, 'buckets');
  const [selectedBucket, setSelectedBucket] = useState('');
  const [prefix, setPrefix] = useState('');

  // URL search params for cross-page navigation (e.g., routes "View in Storage")
  const [searchParams, setSearchParams] = useSearchParams();
  const openBucket = searchParams.get('bucket');
  const openKey = searchParams.get('open');
  const openConsumed = useRef(false);

  // Set default bucket once loaded (URL param takes priority)
  if (openBucket && buckets?.some(b => b.name === openBucket)) {
    if (selectedBucket !== openBucket) setSelectedBucket(openBucket);
  } else if (buckets && buckets.length > 0 && !selectedBucket) {
    // The length check on the line above bounds index 0.
    setSelectedBucket(buckets[0]!.name);
  }

  const isReadOnly = (bucket: string) =>
    buckets?.find(b => b.name === bucket)?.access === 'read-only';
  const readOnly = isReadOnly(selectedBucket);
  const writableBuckets = (buckets || []).filter(b => b.access !== 'read-only').map(b => b.name);

  // Offset pagination, mirroring the Routes tab (server materialises the
  // folder-scoped listing → total → slice; we reuse the shared PaginationControls).
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(() => getPersistedPageSize());

  const params: StorageListParams = {
    prefix: prefix || undefined,
    delimiter: '/',
    limit,
    offset,
  };

  // Pending, not loading: a read that waits for a connection has no answer yet,
  // and must not look like an empty folder (v1.51.7)
  const listing = useStorageObjects(selectedBucket, params);
  const { isPaused } = listing;
  const error = useReadError(listing, JSON.stringify([selectedBucket, params]));
  const isPending = isUnanswered(listing);
  const data = isPending ? undefined : listing.data;
  const deleteObject = useDeleteObject();
  const meta = data?.meta;
  // How many entries this folder had when it was last read: a page that cannot be read
  // keeps the paging, which is the way back from it. Rows that stay while another folder
  // loads say nothing about that one.
  const scope = JSON.stringify([selectedBucket, prefix]);
  const [lastRead, setLastRead] = useState({ scope, total: 0 });
  if (
    meta &&
    !listing.isPlaceholderData &&
    (lastRead.scope !== scope || lastRead.total !== meta.total)
  ) {
    setLastRead({ scope, total: meta.total });
  }
  const knownTotal = lastRead.scope === scope ? lastRead.total : 0;
  const paging =
    meta ??
    (!data && knownTotal > 0
      ? { total: knownTotal, hasMore: offset + limit < knownTotal }
      : undefined);
  // The folder holds more direct entries than one listing materialises, so
  // `meta.total` is a floor and paging stops at it. `capped` is the older
  // signal, kept so a server without `meta.totalIsExact` still shows the notice.
  const beyondCap = meta?.totalIsExact === false || data?.capped === true;
  const shownCount = (
    meta?.total ?? (data?.delimitedPrefixes.length ?? 0) + (data?.objects.length ?? 0)
  ).toLocaleString('en-GB');

  const handleLimitChange = (newLimit: number) => {
    setLimit(newLimit);
    setOffset(0);
    persistPageSize(newLimit);
  };

  // Reset to the first page whenever the listing scope changes (bucket switch or
  // prefix navigation), mirroring the Routes tab's offset reset on filter change.
  const [offsetScope, setOffsetScope] = useState({ bucket: selectedBucket, prefix });
  if (offsetScope.bucket !== selectedBucket || offsetScope.prefix !== prefix) {
    setOffsetScope({ bucket: selectedBucket, prefix });
    setOffset(0);
  }

  // Auto-clamp the offset when it falls out of range (e.g. items deleted on a
  // high page). PaginationControls also clamps in render, but it early-returns at
  // total===0 before doing so; this is the robust path.
  const metaTotal = meta?.total;
  if (metaTotal !== undefined && offset >= metaTotal && metaTotal > 0) {
    setOffset(Math.max(0, Math.floor((metaTotal - 1) / limit) * limit));
  }

  // The bucket and folder the upload dialog was opened with (v1.51.7)
  const [uploadTarget, setUploadTarget] = useState<{ bucket: string; prefix: string } | null>(null);
  const openUpload = useCallback(
    () => setUploadTarget({ bucket: selectedBucket, prefix }),
    [selectedBucket, prefix],
  );
  const [deleteTarget, setDeleteTarget] = useState<BucketObject | null>(null);
  const [editTarget, setEditTarget] = useState<BucketObject | null>(null);
  const [prefixSearch, setPrefixSearch] = useState('');
  const prefixInputRef = useRef<HTMLInputElement>(null);

  const handlePrefixSearch = useCallback(() => {
    setPrefix(prefixSearch);
  }, [prefixSearch]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isInputFocused =
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable;
      const isDialogOpen = !!uploadTarget || !!deleteTarget || !!editTarget;

      if (isInputFocused || isDialogOpen) return;

      if (e.key === 'u' && !readOnly) {
        e.preventDefault();
        openUpload();
      }

      if (e.key === '/') {
        e.preventDefault();
        prefixInputRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [uploadTarget, openUpload, deleteTarget, editTarget, readOnly]);

  const navigateToPrefix = (newPrefix: string) => {
    setPrefix(newPrefix);
    setPrefixSearch(newPrefix);
  };

  // Set prefix from URL param so the correct directory is listed
  useEffect(() => {
    if (!openKey || openConsumed.current) return;
    const keyPrefix = openKey.includes('/')
      ? openKey.substring(0, openKey.lastIndexOf('/') + 1)
      : '';
    setPrefix(keyPrefix);
    setPrefixSearch(keyPrefix);
  }, [openKey]);

  // Auto-open object edit dialog from URL search params (cross-page deep links).
  // Fetch the object's metadata DIRECTLY rather than scanning the current page —
  // with pagination the target may live on a later page, so a page-scoped search
  // would falsely report "not found" and consume the link.
  useEffect(() => {
    if (!openKey || openConsumed.current) return undefined;
    // Wait for the correct bucket to be selected before resolving.
    if (openBucket && selectedBucket !== openBucket) return undefined;
    openConsumed.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const obj = await storageApi.getObjectMeta(selectedBucket, openKey);
        if (cancelled) return;
        // An answer about another file opens nothing
        if (obj.key !== openKey) throw new Error('another file');
        setEditTarget({ bucket: selectedBucket, object: obj });
        setSearchParams({}, { replace: true });
      } catch {
        if (cancelled) return;
        toast.error(`Object "${openKey}" not found in storage`);
        setSearchParams({}, { replace: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [openKey, openBucket, selectedBucket, setSearchParams]);

  const handleDownload = async (obj: R2ObjectInfo) => {
    try {
      const response = await storageApi.downloadObject(selectedBucket, obj.key);
      const url = URL.createObjectURL(response);
      const a = document.createElement('a');
      a.href = url;
      a.download = getBasename(obj.key);
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(`Download failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const handleRowPurgeCache = async (obj: R2ObjectInfo) => {
    try {
      const result = await storageApi.purgeCache(selectedBucket, obj.key);
      showPurgeCacheToast(result);
    } catch (err) {
      toast.error(`Purge failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  // The question closes itself on either button, so no answer has to close it
  const handleDelete = async () => {
    const version = deleteTarget?.object.version;
    if (!deleteTarget || version === undefined) return;
    try {
      await deleteObject.mutateAsync({
        bucket: deleteTarget.bucket,
        key: deleteTarget.object.key,
        // The version the row showed
        expectedVersion: version,
      });
      toast.success(`Deleted ${getBasename(deleteTarget.object.key)}`);
    } catch (err) {
      toast.error(storageFailureText('Delete', err));
    }
  };

  // Build breadcrumb segments from prefix
  const breadcrumbs = prefix
    ? prefix
        .split('/')
        .filter(Boolean)
        .map((segment, i, arr) => ({
          label: segment,
          prefix: arr.slice(0, i + 1).join('/') + '/',
        }))
    : [];

  if (bucketsError && !buckets) {
    return (
      <div className="space-y-6">
        <h1 className="font-inter text-huge font-bold text-blue-950">Storage</h1>
        <ReadFailure
          what="The list of buckets"
          error={bucketsError}
          onRetry={() => void bucketList.refetch()}
          retrying={bucketList.isFetching}
        />
      </div>
    );
  }

  if (bucketsPending) {
    return (
      <div className="space-y-6">
        <h1 className="font-inter text-huge font-bold text-blue-950">Storage</h1>
        {bucketsPaused && <p className="font-inter text-muted-foreground">{OFFLINE_READ}</p>}
        <div className="space-y-2">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      </div>
    );
  }

  if (!buckets || buckets.length === 0) {
    return (
      <div className="space-y-6">
        <h1 className="font-inter text-huge font-bold text-blue-950">Storage</h1>
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col items-center gap-3 py-8 text-muted-foreground">
              <ShieldAlert className="h-10 w-10" />
              <p className="font-inter">No storage buckets available.</p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="animate-fade-in flex items-center justify-between">
        <div className="flex flex-1 items-center gap-4">
          <h1 className="font-inter text-huge font-bold text-blue-950">Storage</h1>
          <div className="gradient-accent-bar h-1 flex-1 rounded-full opacity-30" />
        </div>
        {!readOnly && (
          <Button onClick={openUpload} className="ml-4 bg-blue-950 font-inter hover:bg-blue-900">
            <Upload className="mr-2 h-4 w-4" />
            Upload
          </Button>
        )}
      </div>

      <PicturesLeftWarning />
      <PurgeKeyWarning />

      {/* Bucket selector + read-only badge */}
      <div className="animate-stagger-init animate-fade-in-up stagger-1 flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="storage-bucket" className="font-inter text-small text-charcoal-600">
            Bucket
          </label>
          <Select
            value={selectedBucket}
            onValueChange={v => {
              setSelectedBucket(v);
              setPrefix('');
              setPrefixSearch('');
            }}
          >
            <SelectTrigger id="storage-bucket" className="w-56 font-mono">
              <SelectValue placeholder="Select bucket" />
            </SelectTrigger>
            <SelectContent>
              {buckets.map(b => (
                <SelectItem key={b.name} value={b.name} className="font-mono text-small">
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="font-inter text-small text-charcoal-600">
            Prefix filter{' '}
            <kbd className="ml-1 rounded-sm border border-charcoal-200 bg-charcoal-50 px-1 font-mono text-tiny text-charcoal-500">
              /
            </kbd>
          </label>
          <form
            className="flex gap-1.5"
            onSubmit={e => {
              e.preventDefault();
              handlePrefixSearch();
            }}
          >
            <Input
              ref={prefixInputRef}
              value={prefixSearch}
              onChange={e => setPrefixSearch(e.target.value)}
              placeholder="e.g. images/logos/"
              className="w-56 font-mono"
            />
            <Button type="submit" variant="outline" size="sm" className="font-inter">
              Go
            </Button>
          </form>
        </div>
        {readOnly && (
          <Badge
            variant="outline"
            className="border-amber-300 bg-amber-50 font-inter text-amber-700"
          >
            <ShieldAlert className="mr-1 h-3 w-3" />
            Read-only
          </Badge>
        )}
      </div>

      {/* Breadcrumb nav */}
      <div className="animate-stagger-init animate-fade-in-up stagger-2 flex items-center gap-1 font-inter text-small text-charcoal-600">
        <button
          onClick={() => navigateToPrefix('')}
          className="flex items-center gap-1 transition-colors hover:text-blue-600"
        >
          <HardDrive className="size-3.5" />
          {selectedBucket}
        </button>
        {breadcrumbs.map(crumb => (
          <span key={crumb.prefix} className="flex items-center gap-1">
            <ChevronRight className="h-3.5 w-3.5 text-charcoal-400" />
            <button
              onClick={() => navigateToPrefix(crumb.prefix)}
              className="transition-colors hover:text-blue-600"
            >
              {crumb.label}
            </button>
          </span>
        ))}
      </div>

      {/* In the page, never instead of it: a dialog with typed text may be open */}
      {error && (
        <ReadFailure
          what="The files"
          error={error}
          onRetry={() => void listing.refetch()}
          retrying={listing.isFetching}
          stale={!!data}
        />
      )}

      {/* File table */}
      <Card className="animate-stagger-init animate-fade-in-up stagger-3 border-border/50">
        <CardHeader>
          <CardTitle className="font-inter font-semibold text-blue-950">Objects</CardTitle>
          <CardDescription className="font-inter">
            {isPending
              ? waitingText(isPaused)
              : !data
                ? 'Not loaded'
                : `${meta?.total ?? (data?.delimitedPrefixes.length ?? 0) + (data?.objects.length ?? 0)}${beyondCap ? '+' : ''} items${prefix ? ` in ${prefix}` : ''}`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isPending ? (
            <div className="space-y-2">
              {Array.from({ length: 5 }, (_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : !data ? null : (
            <Table>
              <TableHeader>
                <TableRow className="border-charcoal-100 bg-muted/30">
                  <TableHead className="font-inter font-semibold text-charcoal-700">Name</TableHead>
                  <TableHead className="font-inter font-semibold text-charcoal-700">Size</TableHead>
                  <TableHead className="font-inter font-semibold text-charcoal-700">Type</TableHead>
                  <TableHead className="font-inter font-semibold text-charcoal-700">
                    Uploaded
                  </TableHead>
                  <TableHead className="w-[70px]" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {/* Folder rows */}
                {data?.delimitedPrefixes.map(folderPrefix => {
                  const folderName = folderPrefix.replace(prefix, '').replace(/\/$/, '');
                  return (
                    <TableRow
                      key={folderPrefix}
                      className="cursor-pointer transition-colors hover:bg-gold-50/50"
                      onClick={() => navigateToPrefix(folderPrefix)}
                    >
                      <TableCell className="font-inter text-small font-medium text-blue-600">
                        <span className="flex items-center gap-2">
                          <Folder className="h-4 w-4 text-gold-500" />
                          {folderName}/
                        </span>
                      </TableCell>
                      <TableCell className="text-small text-charcoal-400">-</TableCell>
                      <TableCell className="text-small text-charcoal-400">Folder</TableCell>
                      <TableCell className="text-small text-charcoal-400">-</TableCell>
                      <TableCell />
                    </TableRow>
                  );
                })}

                {/* File rows */}
                {data?.objects.map(obj => (
                  <TableRow
                    key={obj.key}
                    className="cursor-pointer transition-colors hover:bg-gold-50/50"
                    onClick={() => setEditTarget({ bucket: selectedBucket, object: obj })}
                  >
                    <TableCell className="font-mono text-small font-medium text-charcoal-700">
                      <span className="flex items-center gap-2">
                        <File className="h-4 w-4 text-charcoal-400" />
                        {getBasename(obj.key)}
                        {obj.commentUnreadable && <CommentUnreadableIndicator />}
                        {obj.comment && (
                          <CommentIndicator
                            comment={obj.comment}
                            updatedBy={obj.commentUpdatedBy}
                            updatedAt={obj.commentUpdatedAt}
                          />
                        )}
                      </span>
                    </TableCell>
                    <TableCell className="font-mono text-small text-charcoal-600">
                      {formatByteSize(obj.size)}
                    </TableCell>
                    <TableCell className="font-inter text-small text-charcoal-600">
                      {getContentTypeLabel(obj.httpMetadata?.contentType)}
                    </TableCell>
                    <TableCell className="font-inter text-small text-charcoal-600">
                      {formatDate(obj.uploaded)}
                    </TableCell>
                    <TableCell onClick={e => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="hover:bg-blue-50">
                            <MoreHorizontal className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {getR2ObjectUrl(selectedBucket, obj.key) && (
                            <DropdownMenuItem
                              onClick={() =>
                                void copyToClipboard(getR2ObjectUrl(selectedBucket, obj.key)!)
                              }
                              className="font-inter"
                            >
                              <Copy className="mr-2 size-4" />
                              Copy Link
                            </DropdownMenuItem>
                          )}
                          {getR2ObjectUrl(selectedBucket, obj.key) && (
                            <DropdownMenuItem asChild className="font-inter">
                              <a
                                href={getR2ObjectUrl(selectedBucket, obj.key)!}
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <ExternalLink className="mr-2 h-4 w-4" />
                                Open in Browser
                              </a>
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            className="font-inter"
                            onClick={() => void handleDownload(obj)}
                          >
                            <Download className="mr-2 h-4 w-4" />
                            Download
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() => setEditTarget({ bucket: selectedBucket, object: obj })}
                            className="font-inter"
                          >
                            <Pencil className="mr-2 h-4 w-4" />
                            Edit
                          </DropdownMenuItem>
                          {!readOnly && (
                            <DropdownMenuItem
                              className="font-inter"
                              onClick={() => void handleRowPurgeCache(obj)}
                            >
                              <RotateCcw className="mr-2 h-4 w-4" />
                              Purge Cache
                            </DropdownMenuItem>
                          )}
                          {!readOnly && (
                            <DropdownMenuItem
                              onClick={() =>
                                setDeleteTarget({ bucket: selectedBucket, object: obj })
                              }
                              className="font-inter text-destructive"
                            >
                              <Trash2 className="mr-2 h-4 w-4" />
                              Delete
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))}

                {/* Empty state */}
                {data?.delimitedPrefixes.length === 0 && data?.objects.length === 0 && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-12 text-center">
                      <div className="flex flex-col items-center gap-3 text-muted-foreground">
                        <HardDrive className="h-10 w-10" />
                        <p className="font-inter">No objects in this location</p>
                        {!readOnly && (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={openUpload}
                            className="font-inter"
                          >
                            <Upload className="mr-2 h-4 w-4" />
                            Upload a file
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}

          {paging && (
            <PaginationControls
              offset={offset}
              limit={limit}
              total={paging.total}
              hasMore={paging.hasMore}
              onOffsetChange={setOffset}
              onLimitChange={handleLimitChange}
            />
          )}

          {beyondCap && (
            <output
              data-testid="storage-beyond-cap"
              className="mt-4 flex flex-col items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-center font-inter text-small text-amber-800 sm:flex-row sm:justify-center"
            >
              <span>
                <strong className="font-semibold">More beyond the first {shownCount}.</strong> This
                folder holds more than {shownCount} entries and paging stops there. Narrow the
                prefix to reach the rest.
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="font-inter"
                onClick={() => {
                  setPrefixSearch(prefix);
                  prefixInputRef.current?.focus();
                }}
              >
                Narrow prefix
              </Button>
            </output>
          )}
        </CardContent>
      </Card>

      {/* Upload Dialog */}
      {/* Mounted only while open, so each opening starts empty */}
      {uploadTarget && (
        <UploadDialog
          onOpenChange={() => setUploadTarget(shown => (shown === uploadTarget ? null : shown))}
          bucket={uploadTarget.bucket}
          prefix={uploadTarget.prefix}
        />
      )}

      {/* Storage Edit Dialog */}
      {editTarget && (
        <StorageEditDialog
          // The fields are those of one file
          key={`${editTarget.bucket}/${editTarget.object.key}`}
          open={!!editTarget}
          onOpenChange={() => setEditTarget(shown => (shown === editTarget ? null : shown))}
          bucket={editTarget.bucket}
          object={editTarget.object}
          readOnly={isReadOnly(editTarget.bucket)}
          allowedBuckets={writableBuckets}
        />
      )}

      {/* Delete Confirmation */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-inter font-semibold text-blue-950">
              Delete Object
            </AlertDialogTitle>
            <AlertDialogDescription className="font-inter">
              Are you sure you want to delete{' '}
              <code className="font-mono text-blue-600">{deleteTarget?.object.key}</code> from{' '}
              <code className="font-mono text-blue-600">{deleteTarget?.bucket}</code>? This action
              cannot be undone.
            </AlertDialogDescription>
            {deleteTarget && deleteTarget.object.version === undefined && (
              <p data-testid="delete-unversioned" className="font-inter text-small text-amber-700">
                {SHOWN_OBJECT_NOTICE.unversioned}
              </p>
            )}
          </AlertDialogHeader>
          {deleteTarget && (
            <RoutesLosingFile
              bucket={deleteTarget.bucket}
              objectKey={deleteTarget.object.key}
              action="delete"
            />
          )}
          <AlertDialogFooter>
            <AlertDialogCancel className="font-inter">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleDelete()}
              disabled={deleteObject.isPending || deleteTarget?.object.version === undefined}
              className="bg-destructive font-inter text-white hover:bg-destructive/90"
            >
              {deleteObject.isPending ? 'Deleting...' : 'Delete'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
