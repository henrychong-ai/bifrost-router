import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * What a page shows in place of a list or an item it could not read: that it
 * could not, never that there is nothing, and a way to ask again. Give it the
 * error of `useReadError`, which keeps it on the page while it tries again.
 * Above a list read before (`stale`) it says that the list may be out of date.
 */
export function ReadFailure({
  what,
  error,
  onRetry,
  retrying,
  stale = false,
}: {
  /** What could not be read, as the start of a sentence: "The feedback". */
  what: string;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
  /** An earlier answer is still shown. */
  stale?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-center font-inter text-small text-amber-800"
    >
      <p className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-4 shrink-0" />
        {what} could not be read{stale ? ' again, so what is shown may be out of date.' : '.'}
      </p>
      {error instanceof Error && error.message && (
        <p className="max-w-full break-words">{error.message}</p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="font-inter aria-disabled:opacity-50"
        // Not `disabled`, which would take the keyboard focus away from it
        aria-disabled={retrying}
        onClick={() => {
          if (!retrying) onRetry();
        }}
      >
        {retrying ? 'Trying...' : 'Try again'}
      </Button>
    </div>
  );
}
