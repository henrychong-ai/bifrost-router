import {
  FEEDBACK_PRIORITIES,
  FEEDBACK_PRIORITY_DEFAULT,
  FEEDBACK_STATUSES,
  FEEDBACK_TYPES,
  type FeedbackCaptureBundle,
  type FeedbackStatus,
  type FeedbackType,
  formatFeedbackPriority,
  type TriageFeedbackInput,
} from '@bifrost/shared';
import { ExternalLink, Loader2, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ReadFailure } from '@/components/read-failure';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  useDeleteFeedback,
  useFeedbackItem,
  useForgetFeedbackItem,
  useTriageFeedback,
} from '@/hooks/use-feedback';
import { useReadError } from '@/hooks/use-read-error';
import { api } from '@/lib/api-client';
import { isFeedbackSavedUnread, isNotFoundError } from '@/lib/api-error';
import { parseStoredCapture } from '@/lib/stored-json';
import { waitingText } from '@/lib/unanswered';

export function FeedbackDetailDialog({
  id,
  open,
  onOpenChange,
}: {
  id: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const query = useFeedbackItem(open ? id : null);
  const { refetch, isFetching } = query;
  const readError = useReadError(query, open && id ? id : '');
  // The server's own answer that there is no such item: not a failed read
  const gone = isNotFoundError(readError);
  const item = gone ? undefined : query.data;
  const forget = useForgetFeedbackItem();
  const triage = useTriageFeedback();
  const del = useDeleteFeedback();

  const [patch, setPatch] = useState<TriageFeedbackInput>({});
  const [shots, setShots] = useState<string[]>([]);
  const [capture, setCapture] = useState<FeedbackCaptureBundle | null>(null);
  const [notLoaded, setNotLoaded] = useState({ screenshots: 0, capture: false });

  // Reset the working patch when a new item loads (or the item unloads on
  // close), during render so no frame shows the previous item's edits.
  const itemId = item?.id;
  const [patchItemId, setPatchItemId] = useState(itemId);
  if (itemId !== patchItemId) {
    setPatchItemId(itemId);
    setPatch({});
  }

  // Load attachments (screenshots + capture bundle) as object URLs. The
  // cleanup revokes those URLs and clears the state that points at them.
  useEffect(() => {
    if (!open || !item) return undefined;
    let cancelled = false;
    const urls: string[] = [];
    void (async () => {
      const loaded: string[] = [];
      let failed = 0;
      for (const key of item.screenshotKeys) {
        try {
          const blob = await api.feedback.attachment(item.id, key);
          if (cancelled) return;
          const url = URL.createObjectURL(blob);
          urls.push(url);
          loaded.push(url);
        } catch {
          failed += 1;
        }
      }
      if (cancelled) return;
      setShots(loaded);
      setNotLoaded({ screenshots: failed, capture: false });
      if (item.captureKey) {
        try {
          const blob = await api.feedback.attachment(item.id, item.captureKey);
          // Read as unknown and validated (v1.38.0): not a bundle shows none
          const parsed = parseStoredCapture(await blob.text());
          if (cancelled) return;
          setCapture(parsed);
          if (parsed === null) setNotLoaded({ screenshots: failed, capture: true });
        } catch {
          if (!cancelled) setNotLoaded({ screenshots: failed, capture: true });
        }
      }
    })();
    return () => {
      cancelled = true;
      urls.forEach(u => URL.revokeObjectURL(u));
      setShots([]);
      setCapture(null);
      setNotLoaded({ screenshots: 0, capture: false });
    };
  }, [open, item]);

  const field = <K extends keyof TriageFeedbackInput>(
    key: K,
  ): TriageFeedbackInput[K] | undefined => {
    if (key in patch) return patch[key];
    return item ? (item[key as keyof typeof item] as TriageFeedbackInput[K]) : undefined;
  };
  const set = <K extends keyof TriageFeedbackInput>(key: K, value: TriageFeedbackInput[K]) =>
    setPatch(p => ({ ...p, [key]: value }));

  const handleSave = async () => {
    if (!item) return;
    try {
      await triage.mutateAsync({ id: item.id, patch });
      toast.success(`Feedback ${item.shortId} updated`);
      onOpenChange(false);
    } catch (err) {
      if (isFeedbackSavedUnread(err)) {
        toast.warning(err.message);
        onOpenChange(false);
        return;
      }
      toast.error(`Update failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  const handleDelete = async () => {
    if (!item) return;
    if (!window.confirm(`Delete feedback ${item.shortId}? This also removes its screenshots.`)) {
      return;
    }
    try {
      await del.mutateAsync(item.id);
      toast.success(`Feedback ${item.shortId} deleted`);
      onOpenChange(false);
      forget(item.id);
    } catch (err) {
      toast.error(`Delete failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="font-inter font-semibold text-blue-950">
            {item ? `${item.shortId} — ${item.title}` : 'Feedback'}
          </DialogTitle>
          <DialogDescription className="font-inter">
            {item
              ? `Submitted by ${item.submitterEmail ?? '—'} · ${item.createdAt}`
              : readError
                ? 'Not loaded'
                : waitingText(query.isPaused)}
          </DialogDescription>
        </DialogHeader>

        {gone && (
          <p role="alert" className="font-inter text-sm text-muted-foreground">
            This item no longer exists.
          </p>
        )}
        {readError && !gone && (
          <ReadFailure
            what="This item"
            error={readError}
            onRetry={() => void refetch()}
            retrying={isFetching}
          />
        )}
        {readError && !item ? null : !item ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="space-y-5">
            {/* Description + structured fields */}
            <div className="space-y-2">
              <p className="font-inter text-sm whitespace-pre-wrap">{item.description}</p>
              {item.steps && (
                <p className="font-inter text-sm">
                  <span className="font-medium">Steps:</span> {item.steps}
                </p>
              )}
              {item.expected && (
                <p className="font-inter text-sm">
                  <span className="font-medium">Expected:</span> {item.expected}
                </p>
              )}
              {item.actual && (
                <p className="font-inter text-sm">
                  <span className="font-medium">Actual:</span> {item.actual}
                </p>
              )}
            </div>

            {/* Screenshots */}
            {shots.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {shots.map(url => (
                  <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                    <img
                      src={url}
                      alt="screenshot"
                      className="h-28 rounded-sm border object-cover"
                    />
                  </a>
                ))}
              </div>
            )}

            {notLoaded.screenshots > 0 && (
              <p className="font-inter text-tiny text-amber-800">
                {notLoaded.screenshots === 1
                  ? '1 screenshot could not be loaded.'
                  : `${notLoaded.screenshots} screenshots could not be loaded.`}
              </p>
            )}
            {notLoaded.capture && (
              <p className="font-inter text-tiny text-amber-800">
                The console and network capture could not be loaded.
              </p>
            )}

            {/* Context */}
            {item.context && (
              <div className="rounded-md border bg-muted/40 p-3">
                <p className="mb-1 font-inter text-tiny font-semibold text-muted-foreground uppercase">
                  Context
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {item.context.url && (
                    <Badge variant="outline" className="font-mono text-tiny">
                      {item.context.route ?? item.context.url}
                    </Badge>
                  )}
                  {item.context.browser && (
                    <Badge variant="outline" className="text-tiny">
                      {item.context.browser}
                      {item.context.os ? ` / ${item.context.os}` : ''}
                    </Badge>
                  )}
                  {item.context.appVersion && (
                    <Badge variant="outline" className="text-tiny">
                      v{item.context.appVersion}
                    </Badge>
                  )}
                  {item.context.rayId && (
                    <Badge variant="outline" className="font-mono text-tiny">
                      ray {item.context.rayId}
                    </Badge>
                  )}
                </div>
              </div>
            )}

            {/* Capture bundle */}
            {capture && (capture.console.length > 0 || capture.network.length > 0) && (
              <details className="rounded-md border p-3">
                <summary className="cursor-pointer font-inter text-sm font-medium">
                  Console &amp; network ({capture.console.length} log
                  {capture.console.length === 1 ? '' : 's'}, {capture.network.length} network)
                </summary>
                <pre className="mt-2 max-h-48 overflow-auto rounded-sm bg-muted/50 p-2 font-mono text-tiny">
                  {[
                    ...capture.console.map(e => `[${e.level}] ${e.message}`),
                    ...capture.network.map(e => `${e.status} ${e.method} ${e.url}`),
                  ].join('\n')}
                </pre>
              </details>
            )}

            {/* Triage controls */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="font-inter">Status</Label>
                <Select
                  value={field('status')}
                  onValueChange={v => set('status', v as FeedbackStatus)}
                >
                  <SelectTrigger className="font-inter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FEEDBACK_STATUSES.map(s => (
                      <SelectItem key={s} value={s} className="font-inter">
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="font-inter">Priority</Label>
                <Select
                  value={String(field('priority') ?? FEEDBACK_PRIORITY_DEFAULT)}
                  onValueChange={v => set('priority', Number(v))}
                >
                  <SelectTrigger className="font-inter">
                    {/*
                      The trigger's text is rendered from CHILDREN, not from the
                      selected item and not from `placeholder`.

                      Radix normally fills the trigger by portalling the SELECTED
                      SelectItemText into it. A pre-0012 row can still hold an
                      off-scale 4, which matches no item, so nothing is portalled
                      and the trigger renders EMPTY — the table would show "P4"
                      while the dialog showed nothing. `placeholder` does NOT
                      rescue that: Radix reaches for it only when the value is ''
                      or undefined, and this value is always a non-empty string.

                      Children are used for every non-empty value, so they cover
                      the off-scale case too. In-scale rendering is unchanged
                      because `formatFeedbackPriority` returns exactly the item
                      labels for 0..3. Saving other fields still sends no
                      priority, so an off-scale value is never written back.
                    */}
                    <SelectValue>
                      {formatFeedbackPriority(field('priority') ?? FEEDBACK_PRIORITY_DEFAULT)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {FEEDBACK_PRIORITIES.map(p => (
                      <SelectItem key={p.value} value={String(p.value)} className="font-inter">
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="font-inter">Type</Label>
                <Select value={field('type')} onValueChange={v => set('type', v as FeedbackType)}>
                  <SelectTrigger className="font-inter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FEEDBACK_TYPES.map(t => (
                      <SelectItem key={t} value={t} className="font-inter">
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="font-inter">Area</Label>
                <Input
                  value={(field('area') as string | null) ?? ''}
                  onChange={e => set('area', e.target.value)}
                  placeholder="routes, storage, …"
                  className="font-inter"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="font-inter">Assignee</Label>
                <Input
                  value={(field('assignee') as string | null) ?? ''}
                  onChange={e => set('assignee', e.target.value)}
                  placeholder="ai-agent, name…"
                  className="font-inter"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="font-inter">Labels</Label>
                <Input
                  value={(field('labels') as string | null) ?? ''}
                  onChange={e => set('labels', e.target.value)}
                  className="font-inter"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="font-inter">Linked PR</Label>
                <Input
                  value={(field('linkedPr') as string | null) ?? ''}
                  onChange={e => set('linkedPr', e.target.value)}
                  className="font-inter"
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="font-inter">Triage notes</Label>
              <Textarea
                value={(field('triageNotes') as string | null) ?? ''}
                onChange={e => set('triageNotes', e.target.value)}
                rows={3}
                className="font-inter"
              />
            </div>
          </div>
        )}

        <DialogFooter className="sm:justify-between">
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleDelete()}
            disabled={!item || del.isPending}
            className="font-inter text-red-600 hover:text-red-700"
          >
            <Trash2 className="mr-1.5 size-3.5" />
            Delete
          </Button>
          <div className="flex gap-2">
            {item?.linkedPr && /^https?:\/\//i.test(item.linkedPr) ? (
              <Button asChild variant="outline" className="font-inter">
                <a href={item.linkedPr} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="mr-1.5 size-3.5" />
                  PR
                </a>
              </Button>
            ) : (
              item?.linkedPr && (
                <span className="font-inter text-sm text-muted-foreground">{item.linkedPr}</span>
              )
            )}
            <Button
              type="button"
              onClick={() => void handleSave()}
              disabled={!item || triage.isPending}
              className="bg-blue-950 font-inter hover:bg-blue-900"
            >
              {triage.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
