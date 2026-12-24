import {
  automaticCardKind,
  automaticCardsOn,
  galleryEntry,
  getContentTypeFromKey,
  hasCardForPicture,
  isGalleryDomain,
  LINK_NAMING_HINT,
  linkNamingIssues,
  normalizeRoutePath,
  QRDesignSchema,
  renderQrSvg,
} from '@bifrost/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  Copy,
  ExternalLink,
  HardDrive,
  Info,
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  PowerOff,
  QrCode,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { CredentialTargetDialog } from '@/components/credential-target-dialog';
import { FieldHint, InfoHint } from '@/components/field-hint';
import { GalleryFields } from '@/components/gallery-fields';
import { LinkNamingWarnings } from '@/components/link-naming-warnings';
import { LinkPreview } from '@/components/link-preview';
import { LinkPreviewFields } from '@/components/link-preview-fields';
import { PaginationControls } from '@/components/pagination-controls';
import { QrPreview } from '@/components/qr-preview';
import { ReadFailure } from '@/components/read-failure';
import { SaveWithPictureDialog } from '@/components/save-with-picture-dialog';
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
  DialogTrigger,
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
import { SUPPORTED_DOMAINS, type SupportedDomain, useRoutesFilters } from '@/context';
import {
  routeKeys,
  useCreateQr,
  useCreateRoute,
  useDebounce,
  useDeleteRoute,
  useMigrateRoute,
  useObjectMeta,
  usePendingRouteAdmission,
  usePendingRouteView,
  usePrefetchAllDomainRoutes,
  useQrCodes,
  useRoutes,
  useToggleRoute,
  useTransferRoute,
  useUpdateRoute,
} from '@/hooks';
import { useAutomaticPicture, usePictureFits } from '@/hooks/use-automatic-picture';
import { useReadError } from '@/hooks/use-read-error';
import { isRouteSourceChanged, isUncertainAnswer } from '@/lib/api-error';
import {
  type AutomaticPicture,
  etagOf,
  removeUnusedPicture,
  type StoredPicture,
  storeAutomaticPicture,
  writeWithPicture,
} from '@/lib/automatic-picture';
import { getPersistedPageSize, getR2ObjectUrl, persistPageSize } from '@/lib/constants';
import { credentialTargetParametersFromError } from '@/lib/credential-target';
import { livePreviewCard, previewFileStatus } from '@/lib/live-preview-card';
import { navEditRoute, useClearNavigationState } from '@/lib/navigation-state';
import { previewMakerAvailable, previewUploadBuckets } from '@/lib/preview-image';
import type { QrPageNavState } from '@/lib/qr-page-domain';
import {
  formGalleryBlock,
  galleryEditPatch,
  galleryFormValues,
  gallerySubmission,
  galleryTitleError,
} from '@/lib/route-gallery-form';
import {
  formAllowsPreview,
  formPicture,
  hasOwnImage,
  NEW_ROUTE_FORM_VALUES,
  PREVIEW_UPLOAD_PENDING,
  pictureFileOf,
  previewCreateFields,
  previewFileContentType,
  previewFileIsImage,
  previewFormBlocked,
  previewFormErrors,
  type RouteFormValues,
  routeEditPatch,
  routeFormValues,
  routeTargetProblem,
  storedContentTypeOf,
  toUpdateRouteInput,
  unappliedPatchFields,
  unsupportedPatchFields,
} from '@/lib/route-patch';
import {
  keyOfInput,
  keyOfStored,
  type PendingRouteAdmissionView,
  pendingRoutes,
  ROUTE_WRITE_PENDING_MESSAGE,
  type RouteList,
} from '@/lib/route-pending';
import { requireWriteDomain, writeDomain } from '@/lib/route-write-domain';
import { routeWriteFailureText } from '@/lib/route-write-outcome';
import type { CreateRouteInput, InvalidRouteRow, Route, UpdateRouteInput } from '@/lib/schemas';
import { isR2BucketName, isRedirectStatusCode, R2_BUCKETS } from '@/lib/schemas';
import { downloadPng, downloadSvg } from '@/lib/svg-to-png';
import { waitingText } from '@/lib/unanswered';
import { copyToClipboard } from '@/lib/utils';
import {
  applyUtm,
  parseUtm,
  UTM_FIELD_HELP,
  UTM_KEYS,
  type UtmKey,
  type UtmValues,
  uppercaseUtmKeys,
} from '@/lib/utm';

/** What the dashboard says when a route changed since its dialog opened (v1.40.0). */
const ROUTE_CHANGED_TOAST =
  'This route changed since you opened it, so nothing was saved. It has been reloaded: open it again to edit.';

/**
 * The toast for a save or migration whose route this session's own write
 * answered with another version (or removed) while its dialog was open
 * (v1.41.1): nothing is sent.
 */
const ROUTE_CHANGED_WHILE_OPEN_TOAST =
  'This route changed while it was open. Reopen it to edit the current version.';

/**
 * Whether `view` holds a write of the route at `domain` (its write domain,
 * `writeDomainOf`; v1.41.2): a readable row is held at its path as a write of
 * it sends it (normalised as the Worker normalises it); `exact`: an
 * unreadable record's row, held by its exact stored key (its recovery
 * delete's). Nothing held: `false` without normalising (it runs for every row
 * on every render).
 */
function heldIn(
  view: PendingRouteAdmissionView,
  domain: string | undefined,
  path: string,
  options?: { exact?: boolean },
): boolean {
  if (view.isEmpty || domain === undefined) return false;
  return view.isPending(options?.exact ? keyOfStored(domain, path) : keyOfInput(domain, path));
}

function RouteTypeBadge({ type }: { type: Route['type'] }) {
  const styles: Record<Route['type'], string> = {
    redirect: 'bg-blue-100 text-blue-700 border-blue-200',
    proxy: 'bg-gold-100 text-gold-700 border-gold-200',
    r2: 'bg-charcoal-100 text-charcoal-700 border-charcoal-200',
  };
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-tiny font-inter font-medium border ${styles[type]}`}
    >
      {type}
    </span>
  );
}

type RouteFormProps =
  | {
      mode: 'create';
      route?: undefined;
      onSubmit: (data: CreateRouteInput, domain: string) => void;
      onCancel: () => void;
      isSubmitting: boolean;
      allDomainRoutes?: Map<string, Route[]>;
    }
  | {
      mode: 'edit';
      route: Route;
      onSubmit: (
        data: UpdateRouteInput,
        pathChanged: boolean,
        newPath?: string,
        picture?: PictureOfSave,
      ) => void;
      onCancel: () => void;
      isSubmitting: boolean;
      allowedDomains?: string[];
      onTransfer?: (toDomain: string) => void;
      allDomainRoutes?: Map<string, Route[]>;
    };

/** What an edit did about the picture of its file before it was sent. */
interface PictureOfSave {
  /** The form asked about the move already, together with the picture. */
  confirmed: boolean;
  /** The picture this form stored, which nothing names if the edit is refused. */
  stored: StoredPicture | null;
}

/** A save that goes without the picture somebody could have expected says so. */
const WITHOUT_PICTURE = 'This save goes without a picture of the file. Edit the link to add one.';

function RouteForm(props: RouteFormProps) {
  const { mode, route, onSubmit, onCancel, isSubmitting } = props;
  const allDomainRoutes = props.allDomainRoutes;
  const onTransfer = mode === 'edit' ? props.onTransfer : undefined;
  const allowedDomains = mode === 'edit' ? (props.allowedDomains ?? []) : [];
  const navigate = useNavigate();

  // What the form shows when it opens (v1.38.0): a stored route's values as
  // displayed (an unset Force Download off, an unset or unknown bucket
  // `files`, an unknown status code 302), else the create defaults. An edit
  // sends only the fields whose final value differs from these
  // (routeEditPatch), so an untouched field is never sent, whatever the
  // stored record holds.
  const [opened] = useState<RouteFormValues>(() =>
    route ? routeFormValues(route) : NEW_ROUTE_FORM_VALUES,
  );
  // The link-gallery section, beside them: it depends on the domain too
  const [openedGallery] = useState(() => galleryFormValues(route));
  const [formData, setFormData] = useState({
    ...opened,
    ...openedGallery,
    path: route?.path || '',
    domain: 'example.com' as SupportedDomain, // Default to example.com
  });

  // UTM tracking (v1.38.0; redirect targets only, dashboard only). A proxy
  // replaces the target's query with the visitor's whenever the visitor sends
  // one, so tags in a proxy target would not reliably reach the upstream; an
  // r2 target is an object key. Overrides survive target edits; untouched
  // values always derive from the current URL.
  const [utmEdits, setUtmEdits] = useState<UtmValues>({});
  const parsedUtm = useMemo(() => parseUtm(formData.target), [formData.target]);
  // Target keys with capitals: applyUtm saves them lowercased, like an edit.
  const convertedUtmKeys = useMemo(() => uppercaseUtmKeys(formData.target), [formData.target]);
  // The target as the user left it: the text changed, a UTM field was
  // edited, or the TYPE changed (v1.38.0: the target then serves another kind
  // of route, so it is checked for it). Only then is the composed target
  // saved and checked; an untouched stored target (capitals in its UTM
  // values included) is never rewritten.
  const targetTouched =
    mode === 'create' ||
    formData.target !== route.target ||
    formData.type !== route.type ||
    Object.keys(utmEdits).length > 0;
  const finalTarget = useMemo(() => {
    // An untouched stored target is saved as it is, so one that is not a URL
    // does not block editing other fields
    if (!targetTouched) return route?.target ?? formData.target;
    if (formData.type === 'r2') return formData.target;
    if (!parsedUtm) return null;
    return formData.type === 'redirect' ? applyUtm(formData.target, utmEdits) : formData.target;
  }, [formData.type, formData.target, parsedUtm, utmEdits, targetTouched, route]);
  // What keeps a touched target from being saved for its type: a redirect
  // needs an absolute URL, a proxy an http(s) URL, an r2 route an object key
  const targetError = !targetTouched
    ? null
    : finalTarget === null
      ? 'Enter a valid absolute target URL before saving.'
      : routeTargetProblem(formData.type, finalTarget);
  // Link preview (v1.48.0): only on an r2 route that serves one file. An
  // edit of a route that had one and can no longer carry it clears it
  const previewAllowed = formAllowsPreview(formData);
  // An edit's dirty fields, and any stored value no write accepts that they
  // would send (a status code or bucket kept through a type change)
  const editPatch =
    mode === 'edit' && finalTarget !== null
      ? routeEditPatch(opened, { ...formData, target: finalTarget }, previewAllowed)
      : {};
  const unsupported = unsupportedPatchFields(editPatch);
  // Keys that will carry a value in the saved target (edited or kept from it).
  const activeUtmKeys = UTM_KEYS.filter(key => (utmEdits[key] ?? parsedUtm?.[key] ?? '').trim());
  const utmFieldStatus = (key: UtmKey) => {
    const edit = utmEdits[key];
    if (edit !== undefined) {
      return edit.trim()
        ? 'Edited: replaces every occurrence of this key in the target.'
        : 'Cleared: removes every occurrence of this key from the target.';
    }
    return convertedUtmKeys.includes(key)
      ? 'Converted to lowercase once you edit the target or a UTM field: then replaces every occurrence of this key.'
      : 'From the target: left byte-identical unless you edit this field.';
  };

  // Advisory link naming (v1.38.0), r2 links only: a redirect or proxy names
  // a destination, while an r2 link stands in for a document whose file changes
  const namingIssues =
    formData.type === 'r2' && formData.path ? linkNamingIssues(formData.path, formData.target) : [];

  // Duplicate target detection across all accessible domains
  const duplicateTargets = useMemo(() => {
    if (!finalTarget || !allDomainRoutes) return [];
    const targetLower = finalTarget.toLowerCase();
    const matches: { domain: string; path: string }[] = [];
    for (const [domain, domainRoutes] of allDomainRoutes) {
      for (const r of domainRoutes) {
        if (r.target.toLowerCase() === targetLower) {
          if (mode === 'edit' && r.path === route?.path && domain === route?.domain) continue;
          matches.push({ domain, path: r.path });
        }
      }
    }
    return matches;
  }, [finalTarget, allDomainRoutes, mode, route]);

  // R2 file preview
  const r2PreviewUrl =
    formData.type === 'r2' && formData.target
      ? getR2ObjectUrl(formData.bucket, formData.target)
      : null;
  const r2ContentType =
    formData.type === 'r2' && formData.target ? getContentTypeFromKey(formData.target) : null;
  const isR2Image = r2ContentType?.startsWith('image/') ?? false;
  const isR2Pdf = r2ContentType === 'application/pdf';

  // Link-preview field errors (v1.48.0), judged only once a preview field
  // changed in this dialog: the Update button and the submit handler share
  // the one decision
  const previewErrors = previewFormErrors(opened, formData, previewAllowed);
  // An image upload in flight holds saving too (v1.49.0): saving would close
  // the form before the upload fills the image fields
  const [previewUploadPending, setPreviewUploadPending] = useState(false);
  const previewBlocked = previewFormBlocked(opened, formData, previewAllowed, previewUploadPending);
  // The file is judged as serving judges it: by its stored content type once
  // read, else by its name. The bucket and key settle together (typing sends
  // no request until both stop changing), the read is made only while the form
  // allows a preview, and once: a missing file is expected while a key is typed
  const previewTargetReadable =
    formData.target !== '' && routeTargetProblem('r2', formData.target) === null;
  const livePreviewFile =
    previewAllowed && previewTargetReadable
      ? JSON.stringify([formData.bucket, formData.target])
      : '';
  const settledPreviewFile = useDebounce(livePreviewFile, 400);
  const previewFileSettled = livePreviewFile !== '' && settledPreviewFile === livePreviewFile;
  const previewFileMeta = useObjectMeta(
    previewFileSettled ? formData.bucket : '',
    previewFileSettled ? formData.target : '',
    { retry: false, refetchOnWindowFocus: false },
  );
  // The read of the file's stored type has not answered yet (or the key is
  // still settling): the image maker waits, so it never judges the file by
  // its key's extension alone and then flips over work in flight. A failed
  // or refused read is an answer: the extension decides then
  const previewFileChecking =
    livePreviewFile !== '' &&
    !(
      previewFileSettled &&
      (previewFileMeta.data !== undefined ||
        (previewFileMeta.error !== null && previewFileMeta.error !== undefined))
    );
  // The read is unvalidated network data: only a non-empty string is a type
  const storedContentType = previewFileSettled
    ? storedContentTypeOf(previewFileMeta.data?.httpMetadata?.contentType)
    : undefined;
  const previewHost = route?.domain ?? formData.domain;
  // The picture of the file, on a domain that shows them: drawn by itself for a file
  // this dialog names, never for a link opened for another edit, where it is offered
  const pictureKind = automaticCardKind(previewFileContentType(formData.target, storedContentType));
  // While the details are being read, the name says whether there may be one
  const mayGivePicture = previewFileChecking
    ? pictureKind !== null || getContentTypeFromKey(formData.target) === null
    : previewFileSettled && previewFileMeta.data !== undefined && pictureKind !== null;
  const pictureFile =
    previewAllowed &&
    previewTargetReadable &&
    formData.enabled &&
    formData.previewMode === '' &&
    !hasOwnImage(formData) &&
    mayGivePicture &&
    // Only where the link has a card to put it on
    hasCardForPicture(
      {
        type: formData.type,
        path: normalizeRoutePath(formData.path),
        bucket: formData.bucket,
        previewTitle: formData.previewTitle.trim(),
      },
      previewHost,
    ) &&
    previewUploadBuckets().includes(formData.bucket) &&
    previewMakerAvailable()
      ? { bucket: formData.bucket, key: formData.target }
      : null;
  const isNewFile =
    mode === 'create' || opened.type !== 'r2' || pictureFileOf(opened) !== pictureFileOf(formData);
  const fileEtag = previewFileSettled ? etagOf(previewFileMeta.data?.etag) : '';
  const picture = useAutomaticPicture(
    pictureFile,
    previewFileChecking ? null : fileEtag,
    previewHost,
    isNewFile,
  );
  const drawn = picture.progress?.status === 'ready' ? picture.progress : null;
  const storedPicture = drawn ? null : formPicture(formData);
  const pictureFits = usePictureFits(storedPicture?.key, fileEtag);
  // The form as a save would send it, with the picture shown in it
  const shownForm = drawn
    ? {
        ...formData,
        automaticPicture: {
          of: pictureFileOf(formData),
          bucket: drawn.picture.bucket,
          key: drawn.picture.key,
        },
      }
    : formData;
  const leavePictureOut = () => {
    picture.leaveOut();
    setFormData(current => ({ ...current, automaticPicture: null }));
  };
  // The live card: what a save now would send, decided as the Worker decides
  const previewCardDecision = livePreviewCard({
    opened,
    current: shownForm,
    pictureFits,
    pictureUrl: drawn?.url,
    path: formData.path,
    stored: mode === 'edit' ? route : undefined,
    host: previewHost,
    storedContentType,
    fileStatus: previewFileStatus({
      settled: previewFileSettled,
      data: previewFileMeta.data,
      error: previewFileMeta.error,
    }),
  });

  // Link gallery. The reason a link cannot be listed is shown while somebody
  // types, and changes nothing: an address passes through forms that cannot be
  // listed on the way to one that can. The save decides (gallerySubmission),
  // and says so
  const galleryForm = { ...formData, target: finalTarget ?? formData.target };
  const galleryBlocked = formGalleryBlock(galleryForm, previewHost);
  const galleryTitleNeeded = galleryTitleError(galleryForm, previewHost);
  /** A marked link that cannot be listed is saved without its mark: say so. */
  const sayIfUnlisted = () => {
    if (isGalleryDomain(previewHost) && formData.showInGallery && galleryBlocked !== null) {
      toast.warning(`${galleryBlocked}. This save goes without the gallery.`);
    }
  };

  /** What a new link sends for `form`. */
  const createInput = (form: typeof formData, target: string): CreateRouteInput => ({
    path: form.path,
    type: form.type,
    target,
    statusCode:
      form.type === 'redirect' && isRedirectStatusCode(form.statusCode)
        ? form.statusCode
        : undefined,
    preserveQuery: form.preserveQuery,
    preservePath: form.preservePath,
    cacheControl: form.cacheControl || undefined,
    hostHeader: form.type === 'proxy' ? form.hostHeader || undefined : undefined,
    forceDownload: form.type === 'r2' ? form.forceDownload : undefined,
    bucket: form.type === 'r2' && isR2BucketName(form.bucket) ? form.bucket : undefined,
    enabled: form.enabled,
    ...previewCreateFields(form, previewAllowed),
    ...gallerySubmission(galleryForm, previewHost, 'create'),
  });

  const isMove = mode === 'edit' && formData.path !== route.path;

  // A save that would put a new picture on the link asks first. The question is about
  // the form as it is, and the file, once its details are read: when either is another
  // it is gone, and nothing was written
  const formNow = JSON.stringify([formData, utmEdits, route]);
  const [asked, setAsked] = useState<{ about: string; etag: string } | null>(null);
  const isAsking = asked?.about === formNow && (!asked.etag || asked.etag === fileEtag);
  const isOutdated = asked !== null && !isAsking;
  // Each question is a dialog of its own: one asked while the last is still closing
  // would not take the focus
  const [questions, setQuestions] = useState(0);
  useEffect(() => {
    if (isOutdated) toast.info('The file or the link changed meanwhile, so nothing was saved.');
  }, [isOutdated]);
  // Storing the picture that was chosen: ended when the question or the form closes
  const [storing, setStoring] = useState(false);
  const store = useRef<AbortController | null>(null);
  // One question, one answer: a dialog that is closing can still be clicked
  const isDecided = useRef(true);
  const decide = () => {
    if (isDecided.current) return false;
    isDecided.current = true;
    return true;
  };
  const stopAsking = () => {
    isDecided.current = true;
    store.current?.abort();
    setAsked(null);
  };
  useEffect(() => {
    if (!isAsking) isDecided.current = true;
    return () => store.current?.abort();
  }, [isAsking]);
  // The picture this form stored for a save that was then refused
  const left = useRef<StoredPicture | null>(null);

  /** Write the form. `confirmed`: a move in it was asked about already. */
  const save = (form: typeof formData, confirmed = false) => {
    if (finalTarget === null) return;
    if (left.current && form.automaticPicture?.key !== left.current.key) {
      removeUnusedPicture(left.current);
      left.current = null;
    }
    if (mode === 'create') {
      sayIfUnlisted();
      onSubmit(createInput(form, finalTarget), form.domain);
      return;
    }
    // Only the fields that changed since the dialog opened (v1.38.0): an
    // untouched field written under older limits (an over-cap target) is
    // never re-sent and refused; a value no write accepts is never sent
    const updates = toUpdateRouteInput(
      routeEditPatch(opened, { ...form, target: finalTarget }, previewAllowed),
    );
    if (updates === null) return;
    const { path, type, target } = route;
    const galleryPatch = galleryEditPatch(
      { ...openedGallery, path, type, target },
      galleryForm,
      previewHost,
    );
    sayIfUnlisted();
    onSubmit({ ...updates, ...galleryPatch }, isMove, isMove ? form.path : undefined, {
      confirmed,
      stored: left.current,
    });
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isAsking) return;
    // A target the type cannot serve: nothing is saved, the alert says why
    if (finalTarget === null || targetError !== null || unsupported.length > 0) return;
    // A link-preview field error holds the save too (v1.48.0)
    if (previewBlocked) return;
    // A link shown in the gallery needs a title
    if (galleryTitleNeeded !== null) return;
    const status = picture.progress?.status;
    if (status === 'waiting' || status === 'drawing' || status === 'ready') {
      isDecided.current = false;
      setQuestions(count => count + 1);
      setAsked({ about: formNow, etag: fileEtag });
      return;
    }
    if (status === 'none') toast.warning(WITHOUT_PICTURE);
    save(formData);
  };

  /** The picture first, for no longer than its limit, then the link in one write. */
  const saveWith = async (chosen: AutomaticPicture) => {
    if (!decide()) return;
    const stop = new AbortController();
    store.current = stop;
    setStoring(true);
    const stored = await storeAutomaticPicture(chosen, stop.signal);
    if (stored?.version) left.current = stored;
    setStoring(false);
    if (stop.signal.aborted) return;
    store.current = null;
    setAsked(null);
    if (!stored) toast.warning(WITHOUT_PICTURE);
    const { bucket, key } = chosen;
    const automaticPicture = { of: pictureFileOf(formData), bucket, key };
    save(stored ? { ...formData, automaticPicture } : formData, true);
  };

  // The question was asked while the picture was still being made, and there is none
  const nonePending =
    isAsking && !['waiting', 'drawing', 'ready'].includes(picture.progress?.status ?? '');
  const saveWithout = () => {
    if (!decide()) return;
    setAsked(null);
    // Nobody answered when no picture came: a move still has to be confirmed
    save(formData, !nonePending);
  };
  const latestSaveWithout = useRef(saveWithout);
  useEffect(() => {
    latestSaveWithout.current = saveWithout;
  });
  useEffect(() => {
    if (!nonePending) return;
    // A file of another kind never had one to miss
    if (pictureKind !== null) toast.warning(WITHOUT_PICTURE);
    latestSaveWithout.current();
  }, [nonePending, pictureKind, latestSaveWithout]);

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Route Preview */}
      {(formData.type === 'redirect' || formData.type === 'proxy') && (
        <LinkPreview url={finalTarget ?? ''} enabled={!!finalTarget} />
      )}
      {isR2Image && r2PreviewUrl && (
        <div className="overflow-hidden rounded-lg border border-charcoal-100 bg-muted/30">
          <img
            src={r2PreviewUrl}
            alt={formData.target}
            className="max-h-[200px] w-full object-contain"
            onError={e => {
              e.currentTarget.parentElement!.style.display = 'none';
            }}
          />
        </div>
      )}
      {isR2Pdf && r2PreviewUrl && (
        <div className="overflow-hidden rounded-lg border border-charcoal-100 bg-muted/30">
          <object
            data={r2PreviewUrl}
            type="application/pdf"
            title={formData.target}
            className="h-[250px] w-full"
          >
            <p className="p-4 text-center text-sm text-muted-foreground">
              Unable to preview PDF.{' '}
              <a
                href={r2PreviewUrl}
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
      {/* Target link */}
      {formData.type === 'r2' && r2PreviewUrl && (
        <div className="flex items-center gap-4">
          <a
            href={r2PreviewUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-blue-600"
          >
            <ExternalLink className="h-3 w-3 shrink-0" />
            <span className="truncate font-mono">{r2PreviewUrl.replace('https://', '')}</span>
          </a>
          <button
            type="button"
            onClick={() => void copyToClipboard(r2PreviewUrl)}
            className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-blue-50 hover:text-blue-600"
            title="Copy file URL"
          >
            <Copy className="size-3" />
          </button>
          <button
            type="button"
            onClick={() => {
              onCancel();
              void navigate(
                `/storage?bucket=${encodeURIComponent(formData.bucket)}&open=${encodeURIComponent(formData.target)}`,
              );
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-inter font-medium text-blue-700 transition-colors hover:bg-blue-100 hover:text-blue-950 whitespace-nowrap"
          >
            <HardDrive className="h-3 w-3 shrink-0" />
            View in Storage
          </button>
        </div>
      )}
      {(formData.type === 'redirect' || formData.type === 'proxy') && formData.target && (
        <div className="flex items-center gap-1.5">
          <a
            href={formData.target}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-blue-600"
          >
            <ExternalLink className="h-3 w-3 shrink-0" />
            <span className="truncate font-mono">
              {formData.target.replace(/^https?:\/\//, '')}
            </span>
          </a>
          <button
            type="button"
            onClick={() => void copyToClipboard(formData.target)}
            className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-blue-50 hover:text-blue-600"
            title="Copy target URL"
          >
            <Copy className="size-3" />
          </button>
        </div>
      )}

      {/* Domain selector - only for create mode */}
      {!route && (
        <div className="space-y-2">
          <Label htmlFor="domain" className="font-inter font-medium text-charcoal-700">
            Domain
          </Label>
          <Select
            value={formData.domain}
            onValueChange={value => setFormData({ ...formData, domain: value as SupportedDomain })}
          >
            <SelectTrigger className="font-mono">
              <SelectValue placeholder="Select domain" />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_DOMAINS.map(domain => (
                <SelectItem key={domain} value={domain} className="font-mono text-small">
                  {domain}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-tiny text-muted-foreground font-inter">
            Domain where this route will be created
          </p>
        </div>
      )}

      {/* Domain display in edit mode */}
      {mode === 'edit' && route?.domain && (
        <div className="space-y-2">
          <Label className="font-inter font-medium text-charcoal-700">Domain</Label>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full border border-charcoal-200 bg-charcoal-50 px-2.5 py-0.5 font-mono text-tiny font-medium text-charcoal-700">
              {route.domain}
            </span>
          </div>
        </div>
      )}

      {/* Transfer to domain dropdown - edit mode only */}
      {mode === 'edit' && route?.domain && allowedDomains.length > 1 && onTransfer && (
        <div className="space-y-2">
          <Label className="font-inter font-medium text-charcoal-700">Transfer to Domain</Label>
          <Select value="" onValueChange={value => onTransfer(value)}>
            <SelectTrigger className="font-mono">
              <SelectValue placeholder="Select domain to transfer..." />
            </SelectTrigger>
            <SelectContent>
              {allowedDomains
                .filter(d => d !== route.domain)
                .map(d => (
                  <SelectItem key={d} value={d} className="font-mono text-small">
                    {d}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <p className="text-tiny text-muted-foreground font-inter">
            Move this route to a different domain (path stays the same)
          </p>
        </div>
      )}

      {/* Path field - shown in both create and edit modes */}
      <div className="space-y-2">
        <Label htmlFor="path" className="font-inter font-medium text-charcoal-700">
          Path
        </Label>
        <Input
          id="path"
          value={formData.path}
          onChange={e => setFormData({ ...formData, path: e.target.value.toLowerCase() })}
          placeholder="/my-route"
          required
          className="font-mono"
        />
        {mode === 'create' && (
          <p className="text-tiny text-muted-foreground font-inter">
            Must start with / — lowercased automatically; use hyphens not spaces (kebab-case)
          </p>
        )}
        {formData.type === 'r2' && (
          <p className="text-tiny text-muted-foreground font-inter">{LINK_NAMING_HINT}</p>
        )}
        {mode === 'edit' && formData.path !== route.path && (
          <p className="text-tiny text-amber-600 font-inter">
            Changing the path will migrate this route
          </p>
        )}
        <LinkNamingWarnings issues={namingIssues} />
      </div>

      <div className="space-y-2">
        <Label htmlFor="type" className="font-inter font-medium text-charcoal-700">
          Type
        </Label>
        <Select
          value={formData.type}
          onValueChange={value => setFormData({ ...formData, type: value as Route['type'] })}
        >
          <SelectTrigger className="font-inter">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="redirect" className="font-inter">
              Redirect
            </SelectItem>
            <SelectItem value="proxy" className="font-inter">
              Proxy
            </SelectItem>
            <SelectItem value="r2" className="font-inter">
              R2
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-2">
        <div className="flex items-center gap-1">
          <Label htmlFor="target" className="font-inter font-medium text-charcoal-700">
            Target
          </Label>
          {formData.type === 'r2' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-xs">
                <p>
                  Enter the file path within the selected R2 bucket. This is the object key — just
                  the filename or folder path, not a URL.
                </p>
                <p className="mt-1 text-muted-foreground">
                  Examples:
                  <br />• <code>bio.pdf</code> — file in bucket root
                  <br />• <code>images/header.jpg</code> — file in subfolder
                </p>
              </TooltipContent>
            </Tooltip>
          )}
        </div>
        <Input
          id="target"
          value={formData.target}
          onChange={e => setFormData({ ...formData, target: e.target.value })}
          placeholder={formData.type === 'r2' ? 'bio.pdf' : 'https://example.com'}
          required
          aria-invalid={!!formData.target && targetError !== null}
          aria-describedby={formData.type === 'redirect' ? 'target-utm-help' : undefined}
          className="font-mono"
        />
        {formData.type === 'redirect' && (
          <p id="target-utm-help" className="text-xs text-muted-foreground">
            Changing the target refreshes untouched UTM fields. Edited fields keep overriding the
            new target until you choose “Reset to target URL's values”.
          </p>
        )}
        {!!formData.target && targetError !== null && (
          <p role="alert" className="text-sm text-destructive">
            {targetError}
            {formData.type === 'redirect' && ' Your UTM edits are kept.'}
          </p>
        )}
        {duplicateTargets.length > 0 && (
          <div className="flex items-start gap-2 rounded-sm bg-blue-50 px-3 py-2">
            <Info className="mt-0.5 size-3.5 shrink-0 text-blue-600" />
            <p className="font-inter text-xs text-charcoal-700">
              Also targets:{' '}
              {duplicateTargets.slice(0, 3).map((m, i) => (
                <span key={`${m.domain}:${m.path}`}>
                  {i > 0 && ', '}
                  <code className="rounded-sm bg-muted px-1 py-0.5 font-mono text-tiny">
                    {m.path}
                  </code>
                  {m.domain !== formData.domain && (
                    <span className="text-charcoal-500"> on {m.domain}</span>
                  )}
                </span>
              ))}
              {duplicateTargets.length > 3 && (
                <span className="text-charcoal-500">, +{duplicateTargets.length - 3} more</span>
              )}
            </p>
          </div>
        )}
      </div>

      {formData.type === 'redirect' && (
        <details className="group rounded-lg border border-charcoal-200">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-lg p-3 [&::-webkit-details-marker]:hidden">
            <div className="space-y-0.5">
              <span className="font-inter text-sm leading-none font-medium text-charcoal-700">
                UTM tracking
              </span>
              <p className="font-inter text-tiny text-muted-foreground">
                {activeUtmKeys.length > 0
                  ? `${activeUtmKeys.length} campaign ${activeUtmKeys.length === 1 ? 'tag' : 'tags'} set: ${activeUtmKeys
                      .map(key => UTM_FIELD_HELP[key].label.toLowerCase())
                      .join(', ')}`
                  : 'Optional campaign tags for analytics (source, medium, campaign)'}
              </p>
            </div>
            <ChevronDown
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="space-y-3 border-t border-charcoal-200 p-3">
            <p className="font-inter text-tiny text-muted-foreground">
              UTM values are saved in lowercase so reports group consistently: typing is lowercased
              automatically, and capitals already in the target are converted. Always use
              kebab-case, lowercase words joined with hyphens, never underscores or spaces:{' '}
              <code className="rounded-sm bg-muted px-1 font-mono whitespace-nowrap">
                spring-launch-2026
              </code>
              , not{' '}
              <code className="rounded-sm bg-muted px-1 font-mono whitespace-nowrap">
                spring_launch_2026
              </code>{' '}
              or{' '}
              <code className="rounded-sm bg-muted px-1 font-mono whitespace-nowrap">
                Spring Launch
              </code>
              .
            </p>
            <p className="font-inter text-tiny text-muted-foreground">
              Values are trimmed. Only the final target below is saved. Parameters in the target win
              over the same names on the incoming short link. Other incoming parameters are
              forwarded only when Preserve Query String is on (the default).
            </p>
            {UTM_KEYS.map(key => (
              <div key={key} className="space-y-1">
                <FieldHint
                  htmlFor={key}
                  label={`${UTM_FIELD_HELP[key].label} (${key})`}
                  hint={UTM_FIELD_HELP[key].hint}
                />
                <Input
                  id={key}
                  value={utmEdits[key] ?? parsedUtm?.[key] ?? ''}
                  onChange={e => setUtmEdits({ ...utmEdits, [key]: e.target.value.toLowerCase() })}
                  aria-describedby={`${key}-help`}
                  className="font-mono"
                />
                <p id={`${key}-help`} className="text-xs text-muted-foreground">
                  {utmFieldStatus(key)}
                </p>
              </div>
            ))}
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="outline" onClick={() => setUtmEdits({})}>
                Reset to target URL's values
              </Button>
              <InfoHint
                label="Reset to target URL's values"
                hint="Clears your edits in the five fields above and shows the UTM tags already in the Target URL again. The saved target then keeps the URL's own tags (in lowercase)."
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="utm-preview">Final target</Label>
              <output
                id="utm-preview"
                className="block font-mono text-xs break-all"
                aria-live="polite"
              >
                {finalTarget ?? 'Enter a valid absolute target URL to preview.'}
              </output>
            </div>
          </div>
        </details>
      )}

      {formData.type === 'redirect' && (
        <>
          <div className="space-y-2">
            <Label htmlFor="statusCode" className="font-inter font-medium text-charcoal-700">
              Status Code
            </Label>
            <Select
              value={String(formData.statusCode)}
              onValueChange={value => setFormData({ ...formData, statusCode: Number(value) })}
            >
              <SelectTrigger id="statusCode" className="font-inter">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* A stored code no write accepts is shown as it is (v1.38.0) */}
                {!isRedirectStatusCode(opened.statusCode) && (
                  <SelectItem value={String(opened.statusCode)} disabled className="font-inter">
                    {opened.statusCode} (not supported — choose another)
                  </SelectItem>
                )}
                <SelectItem value="301" className="font-inter">
                  301 (Permanent)
                </SelectItem>
                <SelectItem value="302" className="font-inter">
                  302 (Temporary)
                </SelectItem>
                <SelectItem value="307" className="font-inter">
                  307 (Temporary, preserve method)
                </SelectItem>
                <SelectItem value="308" className="font-inter">
                  308 (Permanent, preserve method)
                </SelectItem>
              </SelectContent>
            </Select>
            {!isRedirectStatusCode(formData.statusCode) && (
              <p
                role={unsupported.includes('statusCode') ? 'alert' : undefined}
                className={`text-tiny font-inter ${unsupported.includes('statusCode') ? 'text-destructive' : 'text-amber-600'}`}
              >
                Stored as {formData.statusCode}, which is not supported: choose another to change
                it.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-charcoal-200 p-3">
            <div className="space-y-0.5">
              <Label htmlFor="preserveQuery" className="font-inter font-medium text-charcoal-700">
                Preserve Query String
              </Label>
              <p className="text-tiny text-muted-foreground font-inter">
                Pass query parameters to the target URL
              </p>
            </div>
            <Switch
              id="preserveQuery"
              checked={formData.preserveQuery}
              onCheckedChange={checked => setFormData({ ...formData, preserveQuery: checked })}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-charcoal-200 p-3">
            <div className="space-y-0.5">
              <Label htmlFor="preservePath" className="font-inter font-medium text-charcoal-700">
                Preserve Path
              </Label>
              <p className="text-tiny text-muted-foreground font-inter">
                Append the URL path to the target (for wildcard routes)
              </p>
            </div>
            <Switch
              id="preservePath"
              checked={formData.preservePath}
              onCheckedChange={checked => setFormData({ ...formData, preservePath: checked })}
            />
          </div>
        </>
      )}

      {formData.type === 'r2' && (
        <>
          <div className="space-y-2">
            <Label htmlFor="bucket" className="font-inter font-medium text-charcoal-700">
              R2 Bucket
            </Label>
            <Select
              value={formData.bucket}
              onValueChange={value => setFormData({ ...formData, bucket: value })}
            >
              <SelectTrigger id="bucket" className="font-mono">
                <SelectValue placeholder="Select bucket" />
              </SelectTrigger>
              <SelectContent>
                {/* A stored bucket no write accepts is shown as it is (v1.38.0) */}
                {!isR2BucketName(opened.bucket) && (
                  <SelectItem value={opened.bucket} disabled className="font-mono text-small">
                    {opened.bucket} (not supported — choose another)
                  </SelectItem>
                )}
                {R2_BUCKETS.map(bucket => (
                  <SelectItem key={bucket} value={bucket} className="font-mono text-small">
                    {bucket}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-tiny text-muted-foreground font-inter">
              R2 bucket to serve files from
            </p>
            {!isR2BucketName(formData.bucket) && (
              <p
                role={unsupported.includes('bucket') ? 'alert' : undefined}
                className={`text-tiny font-inter ${unsupported.includes('bucket') ? 'text-destructive' : 'text-amber-600'}`}
              >
                Stored as {formData.bucket}, which is not supported: choose another to change it.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-charcoal-200 p-3">
            <div className="space-y-0.5">
              <Label htmlFor="forceDownload" className="font-inter font-medium text-charcoal-700">
                Force Download
              </Label>
              <p className="text-tiny text-muted-foreground font-inter">
                Force browser to download file instead of displaying inline
                {mode === 'edit' &&
                  route.forceDownload === undefined &&
                  !formData.forceDownload &&
                  ' (not set: decided by the file type)'}
              </p>
            </div>
            <Switch
              id="forceDownload"
              checked={formData.forceDownload}
              onCheckedChange={checked => setFormData({ ...formData, forceDownload: checked })}
            />
          </div>

          {/* v1.48.0: link preview (single-file r2 routes only) */}
          {previewAllowed && (
            <LinkPreviewFields
              values={formData}
              // Functional update: never puts back values an earlier render held
              onChange={patch => setFormData(current => ({ ...current, ...patch }))}
              errors={previewErrors}
              fileIsImage={previewFileIsImage(formData, storedContentType)}
              automatic={automaticCardsOn(previewHost)}
              card={previewCardDecision}
              picture={{
                progress: picture.progress,
                stored: storedPicture !== null,
                fits: pictureFits,
                onAsk: picture.ask,
                onLeaveOut: leavePictureOut,
              }}
              maker={{
                // Only a target the storage API would read, as the live card;
                // otherwise the button is off with its hint
                file: previewTargetReadable
                  ? { bucket: formData.bucket, key: formData.target }
                  : null,
                targetUnreadable: formData.target !== '' && !previewTargetReadable,
                checking: previewFileChecking,
                routePath: formData.path,
                host: previewHost,
                onUploadingChange: setPreviewUploadPending,
              }}
              disabled={isSubmitting}
            />
          )}
        </>
      )}

      {formData.type === 'proxy' && (
        <div className="space-y-2">
          <div className="flex items-center gap-1">
            <Label htmlFor="hostHeader" className="font-inter font-medium text-charcoal-700">
              Host Header (optional)
            </Label>
            <Tooltip>
              <TooltipTrigger asChild>
                <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-xs">
                Override the Host header sent to the origin. Use when proxying to CDNs like Webflow
                that use Host-based virtual hosting.
              </TooltipContent>
            </Tooltip>
          </div>
          <Input
            id="hostHeader"
            value={formData.hostHeader}
            onChange={e => setFormData({ ...formData, hostHeader: e.target.value })}
            placeholder="example.com"
            className="font-mono"
          />
        </div>
      )}

      <div className="space-y-2">
        <div className="flex items-center gap-1">
          <Label htmlFor="cacheControl" className="font-inter font-medium text-charcoal-700">
            Cache-Control (optional)
          </Label>
          <Tooltip>
            <TooltipTrigger asChild>
              <Info className="h-3.5 w-3.5 text-muted-foreground cursor-help" />
            </TooltipTrigger>
            <TooltipContent side="top" className="max-w-xs">
              Controls how long browsers remember this content. Leave blank unless you have a
              specific reason to change it.
            </TooltipContent>
          </Tooltip>
        </div>
        <Input
          id="cacheControl"
          value={formData.cacheControl}
          onChange={e => setFormData({ ...formData, cacheControl: e.target.value })}
          placeholder="max-age=3600"
          className="font-mono"
        />
      </div>

      {isGalleryDomain(previewHost) && (
        <GalleryFields
          values={formData}
          onChange={patch => setFormData(current => ({ ...current, ...patch }))}
          domain={previewHost}
          isRoot={formData.path.trim() === '/'}
          block={galleryBlocked}
          titleError={galleryTitleNeeded}
          route={galleryForm}
          disabled={isSubmitting}
        />
      )}

      {previewUploadPending && (
        <output className="block font-inter text-tiny text-muted-foreground">
          {PREVIEW_UPLOAD_PENDING}
        </output>
      )}

      <SaveWithPictureDialog
        key={questions}
        open={isAsking && !nonePending}
        progress={picture.progress}
        kind={pictureKind}
        move={
          isMove
            ? {
                title: MOVE_TITLE,
                question: <MoveQuestion from={route.path} to={formData.path} hasChanges />,
              }
            : undefined
        }
        storing={storing}
        onWith={chosen => void saveWith(chosen)}
        onWithout={saveWithout}
        onClose={stopAsking}
      />

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} className="font-inter">
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={
            isSubmitting ||
            finalTarget === null ||
            targetError !== null ||
            unsupported.length > 0 ||
            previewBlocked ||
            galleryTitleNeeded !== null
          }
          title={previewUploadPending ? PREVIEW_UPLOAD_PENDING : undefined}
          className="font-inter bg-blue-950 hover:bg-blue-900"
        >
          {isSubmitting ? 'Saving...' : route ? 'Update' : 'Create'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** An edit without a picture of its own. */
const NO_PICTURE: PictureOfSave = { confirmed: false, stored: null };

const MOVE_TITLE = 'Confirm Path Change';

/** What a change of a link's path does, before it is done. */
function MoveQuestion({
  from,
  to,
  hasChanges,
}: {
  from: string | undefined;
  to: string | undefined;
  /** Other fields of the link are changed with it. */
  hasChanges: boolean;
}): React.ReactElement {
  const code = 'font-mono text-blue-600 bg-blue-50 px-1 rounded';
  return (
    <div className="space-y-3 text-left">
      <p>
        You are changing the path from <code className={code}>{from}</code> to{' '}
        <code className={code}>{to}</code>
      </p>
      <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-amber-800">
        <p className="font-medium">⚠️ Important:</p>
        <ul className="list-disc list-inside mt-1 text-sm space-y-1">
          <li>
            The old path will <strong>stop working immediately</strong>
          </li>
          <li>Any existing bookmarks or links will break</li>
          <li>The route's creation date and settings will be preserved</li>
          {hasChanges && <li>Your other changes are saved with the move, in the same write</li>}
        </ul>
      </div>
    </div>
  );
}

/** An Escape held down closes the question on top of the form, not the form as well. */
const ignoreHeldKey = (event: KeyboardEvent) => {
  if (event.repeat) event.preventDefault();
};

/** How a write that names a picture of the file meets a refusal (`writeWithPicture`). */
const PICTURE_REFUSED = {
  isOther: (error: unknown) => credentialTargetParametersFromError(error) !== null,
  onWithout: () => toast.warning(WITHOUT_PICTURE),
};

export function RoutesPage() {
  // Filter state from context (persists during navigation)
  const { filters, setFilters } = useRoutesFilters();
  const location = useLocation();
  const debouncedSearch = useDebounce(filters.search || '', 300);

  // Pagination state
  const [pageSize, setPageSize] = useState(getPersistedPageSize);
  const [offset, setOffset] = useState(0);

  // QR dialog (v1.30.0): per-row
  // preview/downloads + optional save-as-QR. Dedup guard: while the dialog is
  // open, look up the domain's url-type QRs for one already linking this
  // route — soft guard only (the API allows duplicates by design).
  const navigate = useNavigate();
  const [qrRoute, setQrRoute] = useState<(Route & { domain?: string }) | null>(null);
  const createQrMutation = useCreateQr();
  // The route's own domain, else the filtered one; never a guessed default.
  // With neither, the dialog says so and saves nothing.
  const qrGuardDomain = qrRoute ? qrRoute.domain || filters.domain : undefined;
  const { data: qrGuardList } = useQrCodes(
    { domain: qrGuardDomain, type: 'url', limit: 1000 },
    { enabled: !!qrRoute && !!qrGuardDomain },
  );
  const existingLinkedQr =
    qrRoute && qrGuardList
      ? qrGuardList.items.find(
          q => q.linkedRoute?.domain === qrGuardDomain && q.linkedRoute?.path === qrRoute.path,
        )
      : undefined;

  // Reset offset when search or filters change
  const handleFilterChange = useCallback(
    (newFilters: typeof filters) => {
      setFilters(newFilters);
      setOffset(0);
    },
    [setFilters],
  );

  // Fetch routes with server-side search and pagination
  const listParams = { search: debouncedSearch || undefined, limit: pageSize, offset };
  const list = useRoutes(filters.domain, listParams);
  const { data, isPending, isPaused } = list;
  const error = useReadError(list, JSON.stringify([filters.domain, listParams]));

  const routes = data?.routes;
  // Records that cannot be read (v1.38.0): listed flagged, Delete only. Their
  // type and state are unknown, so a type or status filter shows none
  const invalidRoutes: InvalidRouteRow[] =
    filters.type || filters.enabled !== undefined ? [] : (data?.invalidRoutes ?? []);
  const total = data?.total ?? 0;
  const hasMore = data?.hasMore ?? false;

  // Prefetch routes for all domains (for duplicate target detection)
  usePrefetchAllDomainRoutes(SUPPORTED_DOMAINS, filters.domain);

  // This session's own route writes (v1.41.1): what they answered is shown in
  // every listing (the entries' view), and a route with a write in flight
  // shows its write actions disabled (the writes in flight, on their own
  // snapshot, so a write starting or settling re-projects no listing). The
  // write hooks themselves refuse a write at a held route.
  const pendingView = usePendingRouteView();
  const admission = usePendingRouteAdmission();
  /**
   * The domain a write of the route targets, resolved exactly as
   * `requireWriteDomain` resolves it (an empty string is no domain), so every
   * check and store read below uses the key the write will hold (v1.41.2).
   */
  const writeDomainOf = useCallback(
    (route: Pick<Route, 'domain'>) => writeDomain(route.domain, filters.domain),
    [filters.domain],
  );
  /**
   * Whether a write of this session at the route is in flight, read through
   * the admission snapshot this render subscribed to (v1.41.2: frozen at its
   * version, so it answers for this render however writes start or settle
   * after; the subscription re-renders the row when they do). For what the
   * render SHOWS (disabled buttons, `aria-busy`); see {@link heldIn}.
   */
  const isWritePending = useCallback(
    (route: Pick<Route, 'path' | 'domain'>, options?: { exact?: boolean }) =>
      heldIn(admission, writeDomainOf(route), route.path, options),
    [admission, writeDomainOf],
  );
  /**
   * The same question at CLICK time (v1.41.2), read from the store's live
   * snapshot so a handler from a render made before a write was acquired
   * still sees it: a held route is refused with the hooks' own message, and
   * `true` returned. The openers and the toggle below are the only entry
   * points of a row's actions, so each checks here.
   */
  const refuseIfHeld = (route: Pick<Route, 'path' | 'domain'>, options?: { exact?: boolean }) => {
    if (!heldIn(pendingRoutes.getAdmissionSnapshot(), writeDomainOf(route), route.path, options)) {
      return false;
    }
    toast.error(ROUTE_WRITE_PENDING_MESSAGE);
    return true;
  };
  /**
   * Whether this session's own write answered at the route, since the
   * version a dialog was opened on, with another version or by removing it
   * (v1.41.1 review): the store's entry for its key is gone, or live with
   * another `updatedAt` (equality only, never order). The dialog then sends
   * nothing. Covers every way an editor opens, the navigation state of
   * Storage's "View in Routes" and the QR page's "View route" included. No
   * entry: the server's own precondition (`expectedUpdatedAt`) decides. The
   * entry is read at the opened route's stored key, and a `gone-unreadable`
   * one (an unreadable record removed by its exact key, which may equal a
   * readable route's) says nothing about a readable route, so it is ignored.
   */
  const changedWhileOpen = (route: Route) => {
    const domain = writeDomainOf(route);
    const answer =
      domain === undefined ? undefined : pendingRoutes.answerAt(keyOfStored(domain, route.path));
    if (answer === undefined || answer.state === 'gone-unreadable') return false;
    return answer.state === 'gone' || answer.route.updatedAt !== route.updatedAt;
  };
  /**
   * The store's generation of a migration's destination key, captured when
   * its confirmation opens and compared at submit (equality only): it moves
   * when an own answer changes that key. The typed path is normalised once,
   * as the Worker will store it, so it is the key the migration's answer
   * bumps. `undefined` when the route has no domain yet (the write itself
   * then refuses).
   */
  const destinationGeneration = (route: Pick<Route, 'domain'>, path: string) => {
    const domain = writeDomainOf(route);
    return domain === undefined ? undefined : pendingRoutes.generation(keyOfInput(domain, path));
  };
  /**
   * The route this session's own write answered at a migration's
   * destination (v1.41.2), read at submit: a create, or another migration or
   * transfer, landed there within the 90 s, possibly before the confirmation
   * opened (which its generation alone misses). The server would refuse the
   * move; the dialog sends nothing instead. A destination at the source's own
   * key (another spelling of the same path) is left to the server, which
   * refuses it as the same path.
   */
  const ownRouteAtDestination = (route: Pick<Route, 'domain' | 'path'>, path: string) => {
    const domain = writeDomainOf(route);
    if (domain === undefined) return undefined;
    const destination = keyOfInput(domain, path);
    if (destination === keyOfInput(domain, route.path)) return undefined;
    const answer = pendingRoutes.answerAt(destination);
    return answer?.state === 'live' ? answer.route : undefined;
  };

  // Build cross-domain routes map from TanStack Query cache: the raw
  // prefetches, each shown through the pending-route store as `useRoutes`
  // shows its own listing
  const queryClient = useQueryClient();
  const allDomainRoutes = useMemo(() => {
    const map = new Map<string, Route[]>();
    for (const domain of SUPPORTED_DOMAINS) {
      const cached = queryClient.getQueryData<RouteList>(routeKeys.list(domain, undefined, 1000));
      if (cached) map.set(domain, pendingView.project(cached, domain).routes);
    }
    const currentRoutes = data?.routes;
    if (filters.domain && currentRoutes && currentRoutes.length > 0 && !map.has(filters.domain)) {
      map.set(filters.domain, currentRoutes);
    }
    return map;
  }, [queryClient, filters.domain, data, pendingView]);

  const createRoute = useCreateRoute();
  const updateRoute = useUpdateRoute();
  const deleteRoute = useDeleteRoute();
  const toggleRoute = useToggleRoute();
  const migrateRoute = useMigrateRoute();
  const transferRoute = useTransferRoute();

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  // The editor's route, as it opened: a save after this session's own write
  // answered another version there since (an editor opened from Storage while
  // that route's toggle ran) sends nothing (v1.41.1)
  const [editRoute, setEditRoute] = useState<Route | null>(null);
  // The route to delete: a readable route, or an unreadable record's row,
  // which is deleted by its EXACT key through the recovery (v1.38.0): its
  // listed path may not round-trip through the ordinary delete's normalising
  // (`/p?x` would delete `/p`, `/Promo` the valid `/promo`)
  const [deleteConfirmRoute, setDeleteConfirmRoute] = useState<{
    path: string;
    domain?: string | undefined;
    unreadable?: boolean;
  } | null>(null);
  // A route write refused because its TARGET carries a credential-named
  // parameter. The retry closes over the original submission and re-sends it
  // with the acknowledgement, so the operator confirms the exact write they
  // already made.
  const [credentialConfirm, setCredentialConfirm] = useState<{
    parameters: string[];
    verb: string;
    retry: () => Promise<void>;
  } | null>(null);
  const [credentialConfirmPending, setCredentialConfirmPending] = useState(false);
  const [transferTarget, setTransferTarget] = useState<{
    path: string;
    fromDomain: string;
    toDomain: string;
  } | null>(null);
  // The migration, with its destination key's generation when its
  // confirmation opened (v1.41.1)
  const [migrationConfirm, setMigrationConfirm] = useState<{
    route: Route;
    newPath: string;
    updates: UpdateRouteInput;
    destinationGeneration: number | undefined;
    /** The picture the form stored for this move. */
    stored: StoredPicture | null;
  } | null>(null);

  // Every way a row's actions start (v1.41.2): each refuses a route a write
  // of this session holds when clicked, with the hooks' own message
  // (`refuseIfHeld`), whatever render the handler came from
  const openEditor = (route: Route) => {
    if (!refuseIfHeld(route)) setEditRoute(route);
  };
  const openDelete = (row: { path: string; domain?: string | undefined; unreadable?: boolean }) => {
    if (!refuseIfHeld(row, row.unreadable ? { exact: true } : undefined)) {
      setDeleteConfirmRoute(row);
    }
  };
  const toggleIfFree = (route: Route) => {
    if (!refuseIfHeld(route)) void handleToggle(route);
  };

  /**
   * One failure path for the dialogs' route writes (v1.41.2). No definite
   * answer (`isUncertainAnswer`): the write may have landed, so `close` runs,
   * any credential confirmation closes, and the toast says it could not be
   * confirmed. Otherwise a refusal over a credential-named target parameter
   * opens the confirmation (`credential`: absent once acknowledged, or for a
   * write that has none); `sourceChanged`: a 409 `ROUTE_SOURCE_CHANGED`
   * closes the dialogs (`close`) and says so; anything else says `failed`
   * and its reason, leaving the dialogs as they are. `stored`: the picture stored for
   * this write, which goes when the route changed: nothing was written, and the form
   * that could have saved again is gone. It stays when nobody knows what was written.
   */
  const onWriteFailure = (
    err: unknown,
    options: {
      close: () => void;
      action: string;
      failed: string;
      credential?: { verb: string; retry: () => Promise<void> } | undefined;
      sourceChanged?: boolean;
      stored?: StoredPicture | null;
    },
  ) => {
    if (isUncertainAnswer(err)) {
      options.close();
      setCredentialConfirm(null);
      toast.error(routeWriteFailureText(err, options.action, options.failed));
      return;
    }
    const parameters = options.credential ? credentialTargetParametersFromError(err) : null;
    if (parameters && options.credential) {
      setCredentialConfirm({ parameters, ...options.credential });
      return;
    }
    setCredentialConfirm(null);
    if (options.sourceChanged && isRouteSourceChanged(err)) {
      if (options.stored) removeUnusedPicture(options.stored);
      options.close();
      toast.error(ROUTE_CHANGED_TOAST);
      return;
    }
    toast.error(routeWriteFailureText(err, options.action, options.failed));
  };

  // Auto-open edit dialog from navigate state (e.g., storage "View in Routes"),
  // once per navigation: opened during render, and the history entry's state
  // cleared through the router after commit so a reload does not reopen it.
  // The state is read as unknown and validated (v1.38.0)
  const navRoute = navEditRoute(location.state);
  const [openedNavState, setOpenedNavState] = useState<unknown>(null);
  if (navRoute && location.state !== openedNavState) {
    setOpenedNavState(location.state);
    setEditRoute(navRoute);
  }
  useClearNavigationState(navRoute !== undefined);

  // Filter and sort routes (client-side for type/enabled, server handles search)
  const filteredRoutes = useMemo(() => {
    if (!routes) return [];

    let result = [...routes];

    // Filter by type (client-side supplement to server)
    if (filters.type) {
      result = result.filter(route => route.type === filters.type);
    }

    // Filter by enabled status (client-side supplement to server)
    if (filters.enabled !== undefined) {
      result = result.filter(route => (route.enabled !== false) === filters.enabled);
    }

    // The server orders a search by relevance (v1.38.0); otherwise newest first
    if (!debouncedSearch) result.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    return result;
  }, [routes, filters.type, filters.enabled, debouncedSearch]);

  // Check if any filters are active
  const hasActiveFilters = !!(
    filters.domain ||
    filters.search ||
    filters.type ||
    filters.enabled !== undefined
  );

  const handleResetFilters = () => {
    handleFilterChange({});
  };

  const handlePageSizeChange = (size: number) => {
    setPageSize(size);
    persistPageSize(size);
    setOffset(0);
  };

  const handleCreate = async (
    input: CreateRouteInput,
    domain: string,
    acknowledgeCredentialTarget?: boolean,
  ) => {
    try {
      await writeWithPicture(
        input,
        sent => createRoute.mutateAsync({ data: sent, domain, acknowledgeCredentialTarget }),
        PICTURE_REFUSED,
      );
      toast.success(`Route created successfully on ${domain}`);
      setCreateDialogOpen(false);
      setCredentialConfirm(null);
    } catch (err) {
      // No definite answer (v1.41.2): the route may have been created, so the
      // dialog closes; a new one reads the refetched list
      onWriteFailure(err, {
        close: () => setCreateDialogOpen(false),
        action: 'new route',
        failed: 'Failed to create route',
        credential: acknowledgeCredentialTarget
          ? undefined
          : { verb: 'Create', retry: () => handleCreate(input, domain, true) },
      });
    }
  };

  /**
   * Close the editor after a refusal that sent nothing: the form that could have saved
   * again is gone, so the picture it stored goes too. The Worker keeps one that another
   * link shows.
   */
  const closeRefusedEdit = (stored: StoredPicture | null) => {
    if (stored) removeUnusedPicture(stored);
    setEditRoute(null);
    setCredentialConfirm(null);
  };

  const handleUpdate = async (
    updates: UpdateRouteInput,
    pathChanged: boolean,
    newPath?: string,
    picture: PictureOfSave = NO_PICTURE,
    acknowledgeCredentialTarget?: boolean,
  ) => {
    if (!editRoute) return;
    // An own write answered at this route since the version the editor
    // opened (v1.41.1): nothing is sent, and the reopen edits the current one
    if (changedWhileOpen(editRoute)) {
      closeRefusedEdit(picture.stored);
      toast.error(ROUTE_CHANGED_WHILE_OPEN_TOAST);
      return;
    }

    // Nothing changed: no request, no audit row, no new updatedAt (v1.38.0)
    if (!pathChanged && Object.keys(updates).length === 0) {
      toast.success('No changes to save');
      setEditRoute(null);
      return;
    }

    if (pathChanged && newPath) {
      const move = {
        route: editRoute,
        newPath,
        updates,
        destinationGeneration: destinationGeneration(editRoute, newPath),
        stored: picture.stored,
      };
      // Asked first, unless the question about the picture asked it too
      if (picture.confirmed) await handleConfirmMigration(move);
      else setMigrationConfirm(move);
      return;
    }

    // Captured before the await: the retry re-sends the SAME write, and
    // `editRoute` may have been cleared by then.
    const target = editRoute;

    // Normal update (no path change)
    try {
      await writeWithPicture(
        updates,
        sent =>
          updateRoute.mutateAsync({
            path: target.path,
            data: sent,
            domain: requireWriteDomain(target.domain, filters.domain),
            acknowledgeCredentialTarget,
            // The version this dialog edited (v1.40.0): a route changed since it
            // was loaded, by anyone, is refused (409) instead of overwritten
            expectedUpdatedAt: target.updatedAt,
          }),
        PICTURE_REFUSED,
      );
      toast.success('Route updated successfully');
      setEditRoute(null);
      setCredentialConfirm(null);
    } catch (err) {
      // No definite answer (v1.41.2): the update may have landed, so the
      // editor closes; the hook dropped what the store knew and refetches,
      // and a reopen reads the refetched route. A 409 ROUTE_SOURCE_CHANGED
      // (v1.40.0): the hook reloads the route, and closing the dialog makes
      // the next edit start from the current version
      onWriteFailure(err, {
        close: () => setEditRoute(null),
        action: 'update',
        failed: 'Failed to update route',
        credential: acknowledgeCredentialTarget
          ? undefined
          : { verb: 'Save', retry: () => handleUpdate(updates, false, undefined, picture, true) },
        sourceChanged: true,
        stored: picture.stored,
      });
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirmRoute) return;
    try {
      // Pass domain from route when in all-domains view to ensure correct mutation
      await deleteRoute.mutateAsync({
        path: deleteConfirmRoute.path,
        domain: requireWriteDomain(deleteConfirmRoute.domain, filters.domain),
        ...(deleteConfirmRoute.unreadable ? { recoverInvalid: true } : {}),
      });
      toast.success('Route deleted successfully');
      setDeleteConfirmRoute(null);
    } catch (err) {
      // No definite answer (v1.41.2): the route may be gone, so the
      // confirmation closes; the list is reloading
      onWriteFailure(err, {
        close: () => setDeleteConfirmRoute(null),
        action: 'delete',
        failed: 'Failed to delete route',
      });
    }
  };

  const handleToggle = async (route: Route, acknowledgeCredentialTarget?: boolean) => {
    // The row menu refuses a click on a held route (`toggleIfFree`, v1.41.2);
    // a write of this route in flight still refuses this one before any
    // request (useToggleRoute: the acknowledged retry), and the toast below
    // says so. A route stored
    // without `enabled` is active (the row says so): its next state is
    // disabled (v1.41.1 review), and the toast and confirmation follow it
    const enabled = route.enabled === false;
    try {
      // Pass domain from route when in all-domains view to ensure correct mutation
      await toggleRoute.mutateAsync({
        path: route.path,
        enabled,
        domain: requireWriteDomain(route.domain, filters.domain),
        acknowledgeCredentialTarget,
      });
      toast.success(`Route ${enabled ? 'enabled' : 'disabled'}`);
      setCredentialConfirm(null);
    } catch (err) {
      const parameters = credentialTargetParametersFromError(err);
      if (parameters && !acknowledgeCredentialTarget) {
        setCredentialConfirm({
          parameters,
          verb: enabled ? 'Enable' : 'Disable',
          retry: () => handleToggle(route, true),
        });
        return;
      }
      setCredentialConfirm(null);
      toast.error(routeWriteFailureText(err, 'change', 'Failed to toggle route'));
    }
  };

  /** Re-send the refused write with the operator's acknowledgement. */
  const handleConfirmCredentialTarget = async () => {
    if (!credentialConfirm) return;
    setCredentialConfirmPending(true);
    try {
      await credentialConfirm.retry();
    } finally {
      setCredentialConfirmPending(false);
    }
  };

  /**
   * A path change confirmed as a migration (v1.38.0): ONE request moves the
   * route and applies the rest of the edit in the same write at the new key
   * (KV takes one write per key per second, so a move and then an update of
   * the new key could lose the update). A credential refusal asks for the
   * confirmation BEFORE anything has moved; cancelling it leaves the route
   * where it was. "Moved, but other changes were not saved" is said only when
   * the server moved the route and its answer does not show the changes (an
   * older Worker that ignores them).
   */
  const handleConfirmMigration = async (
    plan: NonNullable<typeof migrationConfirm> | null = migrationConfirm,
    acknowledgeCredentialTarget?: boolean,
  ) => {
    if (!plan) return;
    const { route, newPath, updates } = plan;
    // An own write answered at the source since the version the editor
    // opened, or at the destination since the confirmation opened (v1.41.1):
    // nothing is sent
    if (
      changedWhileOpen(route) ||
      destinationGeneration(route, newPath) !== plan.destinationGeneration
    ) {
      setMigrationConfirm(null);
      closeRefusedEdit(plan.stored);
      toast.error(ROUTE_CHANGED_WHILE_OPEN_TOAST);
      return;
    }
    // This session's own write answered a route at the destination within
    // the 90 s (v1.41.2: a create KV does not list yet): the server would
    // refuse the move, so nothing is sent
    const existing = ownRouteAtDestination(route, newPath);
    if (existing) {
      setMigrationConfirm(null);
      closeRefusedEdit(plan.stored);
      toast.error(`A route already exists at ${existing.path}. Reopen it to choose another path.`);
      return;
    }

    let domain: string;
    try {
      domain = requireWriteDomain(route.domain, filters.domain);
    } catch (err) {
      setMigrationConfirm(null);
      toast.error(routeWriteFailureText(err, 'migration', 'Failed to migrate route'));
      return;
    }

    let moved: Route;
    // What was written: without the picture when the write with it was refused
    let sent = updates;
    try {
      moved = await writeWithPicture(
        updates,
        changes => {
          sent = changes;
          return migrateRoute.mutateAsync({
            oldPath: route.path,
            newPath,
            domain,
            updates: changes,
            acknowledgeCredentialTarget,
            // The version the dialog edited (v1.40.0), as for an edit
            expectedUpdatedAt: route.updatedAt,
          });
        },
        PICTURE_REFUSED,
      );
    } catch (err) {
      // No definite answer (v1.41.2): the route may have moved, so the
      // confirmation and the editor close; the hook dropped what the store
      // knew and refetches, and a reopen reads the refetched route. A credential
      // refusal: nothing has moved, and the confirmation re-sends the same
      // migration. A 409 ROUTE_SOURCE_CHANGED: nothing moved, the source is
      // reloaded and the dialogs close (v1.40.0). Any other definite refusal
      // (a 4xx answer, or refused before any request): nothing moved, and the
      // dialogs stay as they are
      onWriteFailure(err, {
        close: () => {
          setMigrationConfirm(null);
          setEditRoute(null);
        },
        action: 'migration',
        failed: 'Failed to migrate route',
        credential: acknowledgeCredentialTarget
          ? undefined
          : { verb: 'Migrate', retry: () => handleConfirmMigration(plan, true) },
        sourceChanged: true,
        stored: plan.stored,
      });
      return;
    }

    setCredentialConfirm(null);
    setMigrationConfirm(null);
    setEditRoute(null);
    if (Object.keys(updates).length === 0) {
      toast.success(`Route migrated from ${route.path} to ${moved.path}`);
      return;
    }
    const unapplied = unappliedPatchFields(sent, moved);
    if (unapplied.length === 0) {
      toast.success(`Route migrated from ${route.path} to ${moved.path} and updated`);
    } else {
      toast.error(
        `Route migrated from ${route.path} to ${moved.path}, but its other changes were not saved (${unapplied.join(', ')}): edit the route again to apply them`,
      );
    }
  };

  const handleTransferConfirm = async (acknowledgeCredentialTarget?: boolean) => {
    if (!transferTarget) return;
    const target = transferTarget;
    try {
      await transferRoute.mutateAsync({ ...target, acknowledgeCredentialTarget });
      toast.success(`Route transferred to ${target.toDomain}`);
      setTransferTarget(null);
      setEditRoute(null);
      setCredentialConfirm(null);
    } catch (err) {
      // No definite answer (v1.41.2): the route may have moved, so the
      // confirmation and the editor close; a reopen reads the refetch
      onWriteFailure(err, {
        close: () => {
          setTransferTarget(null);
          setEditRoute(null);
        },
        action: 'transfer',
        failed: 'Transfer failed',
        credential: acknowledgeCredentialTarget
          ? undefined
          : { verb: 'Transfer', retry: () => handleTransferConfirm(true) },
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-4 flex-1">
          <h1 className="text-huge font-inter font-bold text-blue-950">Routes</h1>
          <div className="h-1 flex-1 rounded-full gradient-accent-bar opacity-30" />
        </div>
        <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
          <DialogTrigger asChild>
            <Button className="font-inter bg-blue-950 hover:bg-blue-900 ml-4">
              <Plus className="h-4 w-4 mr-2" />
              New Route
            </Button>
          </DialogTrigger>
          <DialogContent className="sm:max-w-xl lg:max-w-2xl" onEscapeKeyDown={ignoreHeldKey}>
            <DialogHeader>
              <DialogTitle className="font-inter font-semibold text-blue-950">
                Create Route
              </DialogTitle>
              <DialogDescription className="font-inter">
                Add a new route to the edge router.
              </DialogDescription>
            </DialogHeader>
            <RouteForm
              mode="create"
              onSubmit={(input, routeDomain) => void handleCreate(input, routeDomain)}
              onCancel={() => setCreateDialogOpen(false)}
              isSubmitting={createRoute.isPending}
              allDomainRoutes={allDomainRoutes}
            />
          </DialogContent>
        </Dialog>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-end gap-3">
        {/* Domain Filter */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="routes-filter-domain" className="text-small font-inter text-charcoal-600">
            Domain
          </label>
          <Select
            value={filters.domain || 'all'}
            onValueChange={value =>
              handleFilterChange({
                ...filters,
                domain: value === 'all' ? undefined : (value as typeof filters.domain),
              })
            }
          >
            <SelectTrigger id="routes-filter-domain" className="w-48 font-inter">
              <SelectValue placeholder="All domains" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="font-inter">
                All domains
              </SelectItem>
              {SUPPORTED_DOMAINS.map(domain => (
                <SelectItem key={domain} value={domain} className="font-inter font-mono text-small">
                  {domain}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Search Input */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1">
            <label
              htmlFor="routes-filter-search"
              className="text-small font-inter text-charcoal-600"
            >
              Search
            </label>
            <Tooltip>
              <TooltipTrigger asChild>
                <Info
                  className="h-3.5 w-3.5 text-muted-foreground cursor-help"
                  aria-label="About route search"
                />
              </TooltipTrigger>
              <TooltipContent side="top" className="max-w-xs">
                Searches path, target, type, status code, bucket and host header. Words can be in
                any order; case and separators (spaces, hyphens, underscores, dots, slashes) are
                ignored. The domain is matched as typed (case-insensitive). Closest path matches
                come first.
              </TooltipContent>
            </Tooltip>
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-charcoal-400" />
            <Input
              id="routes-filter-search"
              type="text"
              placeholder="Search routes..."
              value={filters.search || ''}
              onChange={e =>
                handleFilterChange({ ...filters, search: e.target.value || undefined })
              }
              className="pl-8 w-48 font-inter"
            />
          </div>
        </div>

        {/* Type Filter */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="routes-filter-type" className="text-small font-inter text-charcoal-600">
            Type
          </label>
          <Select
            value={filters.type || 'all'}
            onValueChange={value =>
              handleFilterChange({
                ...filters,
                type: value === 'all' ? undefined : (value as 'redirect' | 'proxy' | 'r2'),
              })
            }
          >
            <SelectTrigger id="routes-filter-type" className="w-32 font-inter">
              <SelectValue placeholder="All types" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="font-inter">
                All types
              </SelectItem>
              <SelectItem value="redirect" className="font-inter">
                Redirect
              </SelectItem>
              <SelectItem value="proxy" className="font-inter">
                Proxy
              </SelectItem>
              <SelectItem value="r2" className="font-inter">
                R2
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Enabled Filter */}
        <div className="flex flex-col gap-1.5">
          <label htmlFor="routes-filter-status" className="text-small font-inter text-charcoal-600">
            Status
          </label>
          <Select
            value={filters.enabled === undefined ? 'all' : filters.enabled ? 'active' : 'disabled'}
            onValueChange={value =>
              handleFilterChange({
                ...filters,
                enabled: value === 'all' ? undefined : value === 'active',
              })
            }
          >
            <SelectTrigger id="routes-filter-status" className="w-32 font-inter">
              <SelectValue placeholder="All" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="font-inter">
                All
              </SelectItem>
              <SelectItem value="active" className="font-inter">
                Active
              </SelectItem>
              <SelectItem value="disabled" className="font-inter">
                Disabled
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Reset Button */}
        {hasActiveFilters && (
          <Button
            variant="ghost"
            size="sm"
            onClick={handleResetFilters}
            className="font-inter text-charcoal-500 hover:text-charcoal-700"
          >
            <X className="h-4 w-4 mr-1" />
            Reset
          </Button>
        )}
      </div>

      {/* In the page, never instead of it: a dialog with typed text may be open */}
      {error && (
        <ReadFailure
          what="The routes"
          error={error}
          onRetry={() => void list.refetch()}
          retrying={list.isFetching}
          stale={!!data}
        />
      )}

      <Card className="border-border/50">
        <CardHeader>
          <CardTitle className="font-inter font-semibold text-blue-950">All Routes</CardTitle>
          <CardDescription className="font-inter">
            {isPending
              ? waitingText(isPaused)
              : !data
                ? 'Not loaded'
                : `Showing ${filteredRoutes.length} of ${total} routes${hasActiveFilters ? ' (filtered)' : ''}`}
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
                  {!filters.domain && (
                    <TableHead className="font-inter font-semibold text-charcoal-700">
                      Domain
                    </TableHead>
                  )}
                  <TableHead className="font-inter font-semibold text-charcoal-700">Path</TableHead>
                  <TableHead className="font-inter font-semibold text-charcoal-700">Type</TableHead>
                  <TableHead className="font-inter font-semibold text-charcoal-700">
                    Target
                  </TableHead>
                  <TableHead className="font-inter font-semibold text-charcoal-700">
                    Status
                  </TableHead>
                  <TableHead className="w-[70px]"></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredRoutes.map(route => {
                  // A write of this route in flight: no other write until it settles
                  const pending = isWritePending(route);
                  return (
                    <TableRow
                      key={route.domain ? `${route.domain}:${route.path}` : route.path}
                      className="hover:bg-gold-50/50 transition-colors cursor-pointer"
                      aria-busy={pending || undefined}
                      onClick={() => openEditor(route)}
                    >
                      {!filters.domain && (
                        <TableCell className="font-mono text-small text-charcoal-600">
                          {route.domain || '-'}
                        </TableCell>
                      )}
                      <TableCell className="font-mono text-small font-medium text-blue-600">
                        <span className="inline-flex items-center gap-1.5">
                          {route.path}
                          {galleryEntry(route.domain ?? filters.domain ?? '', route.path, route) !==
                            null && (
                            <Badge variant="outline" className="font-inter text-tiny">
                              Marked for gallery
                            </Badge>
                          )}
                        </span>
                      </TableCell>
                      <TableCell>
                        <RouteTypeBadge type={route.type} />
                      </TableCell>
                      <TableCell className="max-w-[300px] truncate font-mono text-small text-charcoal-600">
                        {route.target}
                      </TableCell>
                      <TableCell>
                        <span
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-tiny font-inter font-medium border ${
                            route.enabled !== false
                              ? 'bg-green-100 text-green-700 border-green-200'
                              : 'bg-charcoal-100 text-charcoal-500 border-charcoal-200'
                          }`}
                        >
                          {route.enabled !== false ? 'Active' : 'Disabled'}
                        </span>
                      </TableCell>
                      <TableCell onClick={e => e.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="ghost" size="icon" className="hover:bg-blue-50">
                              <MoreHorizontal className="h-4 w-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onClick={() =>
                                void copyToClipboard(
                                  `https://${route.domain ?? filters.domain}${route.path}`,
                                )
                              }
                              className="font-inter"
                            >
                              <Copy className="mr-2 size-4" />
                              Copy Link
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => setQrRoute(route)}
                              className="font-inter"
                            >
                              <QrCode className="mr-2 size-4" />
                              QR Code
                            </DropdownMenuItem>
                            {route.type === 'redirect' && (
                              <DropdownMenuItem asChild className="font-inter">
                                <a href={route.target} target="_blank" rel="noopener noreferrer">
                                  <ExternalLink className="h-4 w-4 mr-2" />
                                  Open Target
                                </a>
                              </DropdownMenuItem>
                            )}
                            <DropdownMenuItem
                              disabled={pending}
                              onClick={() => openEditor(route)}
                              className="font-inter"
                            >
                              <Pencil className="h-4 w-4 mr-2" />
                              Edit
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={pending}
                              onClick={() => toggleIfFree(route)}
                              className="font-inter"
                            >
                              {route.enabled !== false ? (
                                <>
                                  <PowerOff className="h-4 w-4 mr-2" />
                                  Disable
                                </>
                              ) : (
                                <>
                                  <Power className="h-4 w-4 mr-2" />
                                  Enable
                                </>
                              )}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={pending}
                              onClick={() => openDelete(route)}
                              className="text-destructive font-inter"
                            >
                              <Trash2 className="h-4 w-4 mr-2" />
                              Delete
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {invalidRoutes.map(row => (
                  <TableRow
                    key={`invalid:${row.domain}:${row.path}`}
                    data-testid="unreadable-route"
                    className="bg-destructive/5"
                  >
                    {!filters.domain && (
                      <TableCell className="font-mono text-small text-charcoal-600">
                        {row.domain}
                      </TableCell>
                    )}
                    <TableCell className="font-mono text-small font-medium text-charcoal-700">
                      {row.path}
                    </TableCell>
                    <TableCell colSpan={3}>
                      <span className="inline-flex items-center rounded-full border border-destructive/30 bg-destructive/10 px-2.5 py-0.5 font-inter text-tiny font-medium text-destructive">
                        Unreadable record
                      </span>
                      <span className="ml-2 font-inter text-tiny text-muted-foreground">
                        Stored in a shape that cannot be read and never served. Delete it and create
                        it again.
                      </span>
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="text-destructive hover:bg-destructive/10"
                        aria-label={`Delete unreadable record ${row.path}`}
                        disabled={isWritePending(row, { exact: true })}
                        onClick={() => openDelete({ ...row, unreadable: true })}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
                {filteredRoutes.length === 0 && invalidRoutes.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={filters.domain ? 5 : 6}
                      className="text-center text-muted-foreground font-inter"
                    >
                      {hasActiveFilters
                        ? 'No routes match the current filters'
                        : 'No routes configured'}
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          )}
          <PaginationControls
            offset={offset}
            limit={pageSize}
            total={total}
            hasMore={hasMore}
            onOffsetChange={setOffset}
            onLimitChange={handlePageSizeChange}
          />
        </CardContent>
      </Card>

      {/* Edit Dialog */}
      <Dialog open={!!qrRoute} onOpenChange={open => !open && setQrRoute(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-inter font-semibold text-blue-950">
              QR code for {qrRoute?.path}
            </DialogTitle>
            <DialogDescription className="font-inter">
              Encodes the short URL — re-point the route later and printed copies keep working.
            </DialogDescription>
          </DialogHeader>
          {qrRoute && !qrGuardDomain && (
            <p className="font-inter text-sm text-red-600">
              This route has no domain. Select its domain and try again.
            </p>
          )}
          {qrRoute &&
            qrGuardDomain &&
            (() => {
              const qrDomain = qrGuardDomain;
              const shortUrl = `https://${qrDomain}${qrRoute.path}`;
              const design = QRDesignSchema.parse({});
              return (
                <div className="flex flex-col items-center gap-4">
                  <QrPreview content={shortUrl} design={design} />
                  <p className="font-mono text-sm text-muted-foreground">{shortUrl}</p>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      onClick={() =>
                        downloadSvg(renderQrSvg(shortUrl, design), qrRoute.path.slice(1) || 'qr')
                      }
                    >
                      Download SVG
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() =>
                        void downloadPng(
                          renderQrSvg(shortUrl, design),
                          design.size,
                          qrRoute.path.slice(1) || 'qr',
                        )
                      }
                    >
                      Download PNG
                    </Button>
                    {existingLinkedQr && (
                      <Button
                        onClick={() => {
                          setQrRoute(null);
                          void navigate('/qr-codes', {
                            state: { domain: qrDomain } satisfies QrPageNavState,
                          });
                        }}
                      >
                        View QR
                      </Button>
                    )}
                    {!existingLinkedQr && (
                      <Button
                        disabled={createQrMutation.isPending}
                        onClick={() =>
                          createQrMutation.mutate(
                            {
                              input: {
                                type: 'url',
                                payload: { url: shortUrl },
                                description: `Route ${qrRoute.path}`,
                                linkedRoute: { domain: qrDomain, path: qrRoute.path },
                              },
                              domain: qrDomain,
                            },
                            {
                              onSuccess: qr => {
                                toast.success(`Saved as QR code: ${qr.id}`);
                                setQrRoute(null);
                                void navigate('/qr-codes', {
                                  state: { domain: qr.domain } satisfies QrPageNavState,
                                });
                              },
                              onError: e =>
                                toast.error(e instanceof Error ? e.message : 'Save failed'),
                            },
                          )
                        }
                      >
                        Save as QR Code
                      </Button>
                    )}
                  </div>
                </div>
              );
            })()}
        </DialogContent>
      </Dialog>

      <Dialog open={!!editRoute} onOpenChange={() => setEditRoute(null)}>
        <DialogContent className="sm:max-w-xl lg:max-w-2xl" onEscapeKeyDown={ignoreHeldKey}>
          <DialogHeader>
            <DialogTitle className="font-inter font-semibold text-blue-950">Edit Route</DialogTitle>
            <DialogDescription className="font-inter">
              Update route configuration for{' '}
              <code className="font-mono text-blue-600">{editRoute?.path}</code>
            </DialogDescription>
            {editRoute && (
              <div className="flex items-center gap-1.5">
                <a
                  href={`https://${editRoute.domain ?? filters.domain}${editRoute.path}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-blue-600"
                >
                  <ExternalLink className="size-3 shrink-0" />
                  <span className="truncate font-mono">
                    {editRoute.domain ?? filters.domain}
                    {editRoute.path}
                  </span>
                </a>
                <button
                  type="button"
                  onClick={() =>
                    void copyToClipboard(
                      `https://${editRoute.domain ?? filters.domain}${editRoute.path}`,
                    )
                  }
                  className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-blue-50 hover:text-blue-600"
                  title="Copy link"
                >
                  <Copy className="size-3" />
                </button>
              </div>
            )}
          </DialogHeader>
          {editRoute && (
            <RouteForm
              mode="edit"
              route={editRoute}
              onSubmit={(updates, pathChanged, newPath, picture) =>
                void handleUpdate(updates, pathChanged, newPath, picture)
              }
              onCancel={() => setEditRoute(null)}
              isSubmitting={updateRoute.isPending || isWritePending(editRoute)}
              allowedDomains={[...SUPPORTED_DOMAINS]}
              onTransfer={
                editRoute.domain
                  ? toDomain =>
                      setTransferTarget({
                        path: editRoute.path,
                        fromDomain: editRoute.domain!,
                        toDomain,
                      })
                  : undefined
              }
              allDomainRoutes={allDomainRoutes}
            />
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <Dialog open={!!deleteConfirmRoute} onOpenChange={() => setDeleteConfirmRoute(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="font-inter font-semibold text-blue-950">
              Delete Route
            </DialogTitle>
            <DialogDescription className="font-inter">
              {deleteConfirmRoute?.unreadable ? (
                <>
                  Delete the unreadable record stored at exactly{' '}
                  <code className="font-mono text-blue-600">{deleteConfirmRoute.path}</code>? Only
                  that record is deleted; a route that can be read is never touched. This action
                  cannot be undone.
                </>
              ) : (
                <>
                  Are you sure you want to delete the route{' '}
                  <code className="font-mono text-blue-600">{deleteConfirmRoute?.path}</code>? This
                  action cannot be undone.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteConfirmRoute(null)}
              className="font-inter"
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deleteRoute.isPending}
              className="font-inter"
            >
              {deleteRoute.isPending ? 'Deleting...' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CredentialTargetDialog
        parameters={credentialConfirm?.parameters ?? null}
        verb={credentialConfirm?.verb ?? 'Save'}
        pending={credentialConfirmPending}
        onConfirm={() => void handleConfirmCredentialTarget()}
        onCancel={() => setCredentialConfirm(null)}
      />

      {/* Migration Confirmation Dialog */}
      <AlertDialog open={!!migrationConfirm} onOpenChange={() => setMigrationConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-inter">{MOVE_TITLE}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                <MoveQuestion
                  from={migrationConfirm?.route.path}
                  to={migrationConfirm?.newPath}
                  hasChanges={
                    !!migrationConfirm && Object.keys(migrationConfirm.updates).length > 0
                  }
                />
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="font-inter">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleConfirmMigration(migrationConfirm)}
              className="bg-blue-600 hover:bg-blue-700 font-inter"
              disabled={migrateRoute.isPending}
            >
              {migrateRoute.isPending ? 'Migrating...' : 'Migrate Route'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Transfer Confirmation Dialog */}
      <AlertDialog open={!!transferTarget} onOpenChange={() => setTransferTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-inter font-semibold text-blue-950">
              Transfer Route
            </AlertDialogTitle>
            <AlertDialogDescription className="font-inter">
              Transfer route <code className="font-mono text-blue-600">{transferTarget?.path}</code>{' '}
              from <code className="font-mono text-blue-600">{transferTarget?.fromDomain}</code> to{' '}
              <code className="font-mono text-blue-600">{transferTarget?.toDomain}</code>?
              <br />
              <span className="text-amber-600">
                The path will remain the same on the new domain.
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="font-inter">Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleTransferConfirm()}
              disabled={transferRoute.isPending}
              className="bg-blue-950 font-inter hover:bg-blue-900"
            >
              {transferRoute.isPending ? 'Transferring...' : 'Transfer'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
