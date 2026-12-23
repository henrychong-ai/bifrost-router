import {
  FEEDBACK_PRIORITIES,
  FEEDBACK_STATUSES,
  FEEDBACK_TYPES,
  type FeedbackItem,
  type FeedbackSort,
  type FeedbackStatus,
  type FeedbackType,
  formatFeedbackAge,
  formatFeedbackPriority,
} from '@bifrost/shared';
import { Loader2, MessageSquarePlus } from 'lucide-react';
import { useState } from 'react';
import { FeedbackDetailDialog } from '@/components/feedback-detail-dialog';
import { ReadFailure } from '@/components/read-failure';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useFeedbackList } from '@/hooks/use-feedback';
import { useReadError } from '@/hooks/use-read-error';
import { openFeedbackDialog } from '@/lib/feedback-dialog';
import { feedbackListParams } from '@/lib/feedback-list';
import { isUnanswered, OFFLINE_READ } from '@/lib/unanswered';

const STATUS_COLORS: Record<FeedbackStatus, string> = {
  new: 'bg-blue-100 text-blue-800 border-blue-200',
  triaged: 'bg-indigo-100 text-indigo-800 border-indigo-200',
  in_progress: 'bg-amber-100 text-amber-800 border-amber-200',
  resolved: 'bg-green-100 text-green-800 border-green-200',
  wontfix: 'bg-stone-100 text-stone-800 border-stone-200',
  duplicate: 'bg-stone-100 text-stone-800 border-stone-200',
};

function StatusBadge({ status }: { status: FeedbackStatus }) {
  return (
    <Badge variant="outline" className={`${STATUS_COLORS[status]} font-inter`}>
      {status.replace('_', ' ')}
    </Badge>
  );
}

function TriageQueue({ onOpen }: { onOpen: (id: string) => void }) {
  const [status, setStatus] = useState<FeedbackStatus | 'all'>('all');
  const [type, setType] = useState<FeedbackType | 'all'>('all');
  // A priority filter and the queue order. Oldest first works the
  // longest-waiting item first; the server orders before paging, so it holds
  // past the first page.
  const [priority, setPriority] = useState<string>('all');
  const [sort, setSort] = useState<FeedbackSort>('newest');
  const params = feedbackListParams({ status, type, priority, sort });
  const list = useFeedbackList(params);
  const { isPaused, refetch, isFetching } = list;
  const unanswered = isUnanswered(list);
  const error = useReadError(list, JSON.stringify(params));

  const items: FeedbackItem[] = list.data?.feedback ?? [];
  // ONE clock read for the whole table. `formatFeedbackAge` defaults `now` to a
  // fresh Date on every call, so calling it per reference would evaluate each
  // row's guard and its rendered text against different instants — and do the
  // work twice per row. Every row below reads its age from here instead.
  const ages = new Map(items.map(it => [it.id, formatFeedbackAge(it.createdAt)]));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Select value={status} onValueChange={v => setStatus(v as FeedbackStatus | 'all')}>
          <SelectTrigger className="w-40 font-inter">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" className="font-inter">
              All statuses
            </SelectItem>
            {FEEDBACK_STATUSES.map(s => (
              <SelectItem key={s} value={s} className="font-inter">
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={v => setType(v as FeedbackType | 'all')}>
          <SelectTrigger className="w-40 font-inter">
            <SelectValue placeholder="Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" className="font-inter">
              All types
            </SelectItem>
            {FEEDBACK_TYPES.map(t => (
              <SelectItem key={t} value={t} className="font-inter">
                {t}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={priority} onValueChange={setPriority}>
          <SelectTrigger className="w-48 font-inter" aria-label="Priority">
            <SelectValue placeholder="Priority" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all" className="font-inter">
              All priorities
            </SelectItem>
            {FEEDBACK_PRIORITIES.map(p => (
              <SelectItem key={p.value} value={String(p.value)} className="font-inter">
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={v => setSort(v === 'oldest' ? 'oldest' : 'newest')}>
          <SelectTrigger className="w-40 font-inter" aria-label="Order">
            <SelectValue placeholder="Order" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="newest" className="font-inter">
              Newest first
            </SelectItem>
            <SelectItem value="oldest" className="font-inter">
              Oldest first
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Also above a list read before: it may be out of date */}
      {error && (
        <ReadFailure
          what="The feedback"
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}
      {error && items.length === 0 ? null : unanswered && isPaused ? (
        <p className="py-10 text-center font-inter text-sm text-muted-foreground">{OFFLINE_READ}</p>
      ) : unanswered ? (
        <div className="flex justify-center py-10">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </div>
      ) : items.length === 0 ? (
        <p className="py-10 text-center font-inter text-sm text-muted-foreground">
          No feedback matches these filters.
        </p>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="font-inter">Ref</TableHead>
                <TableHead className="font-inter">Logged</TableHead>
                <TableHead className="font-inter">Title</TableHead>
                <TableHead className="font-inter">Type</TableHead>
                <TableHead className="font-inter">Priority</TableHead>
                <TableHead className="font-inter">Status</TableHead>
                <TableHead className="font-inter">Submitter</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map(it => (
                <TableRow
                  key={it.id}
                  // The whole row opens the item for a pointer; keyboard and
                  // assistive-technology users reach the button in the first
                  // cell, which keeps the row a table row.
                  onClick={() => onOpen(it.id)}
                  className="cursor-pointer"
                >
                  <TableCell className="font-mono text-tiny">
                    <button type="button" onClick={() => onOpen(it.id)} className="cursor-pointer">
                      {it.shortId}
                      <span className="sr-only">, open feedback item</span>
                    </button>
                  </TableCell>
                  <TableCell className="font-inter whitespace-nowrap" title={it.createdAt}>
                    {it.createdAt.slice(0, 10)}
                    {/* An unparseable timestamp yields no age — don't render an
                        empty muted span (and its stray space) beside the date. */}
                    {ages.get(it.id) && (
                      <span className="text-tiny text-muted-foreground"> {ages.get(it.id)}</span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-xs truncate font-inter">{it.title}</TableCell>
                  <TableCell className="font-inter">{it.type}</TableCell>
                  <TableCell className="font-inter whitespace-nowrap">
                    {formatFeedbackPriority(it.priority)}
                  </TableCell>
                  <TableCell>
                    <StatusBadge status={it.status} />
                  </TableCell>
                  <TableCell className="font-inter text-tiny text-muted-foreground">
                    {it.submitterEmail ?? '—'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

export function FeedbackPage() {
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  const openDetail = (id: string) => {
    setDetailId(id);
    setDetailOpen(true);
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-inter text-huge font-bold text-blue-950">Feedback</h1>
          <p className="font-inter text-sm text-muted-foreground">
            Report a bug, request a feature, or ask a question.
          </p>
        </div>
        <Button
          onClick={() => void openFeedbackDialog('feedback-page')}
          className="bg-blue-950 font-inter hover:bg-blue-900"
        >
          <MessageSquarePlus className="mr-1.5 size-4" />
          Send feedback
        </Button>
      </div>

      <TriageQueue onOpen={openDetail} />

      <FeedbackDetailDialog id={detailId} open={detailOpen} onOpenChange={setDetailOpen} />
    </div>
  );
}
