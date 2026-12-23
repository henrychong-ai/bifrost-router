import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * What a page shows in place of a list or an item it could not read: that it
 * could not, never that there is nothing, and a way to ask again.
 */
export function ReadFailure({
  what,
  error,
  onRetry,
  retrying,
}: {
  /** What could not be read, as the start of a sentence: "The feedback". */
  what: string;
  error: unknown;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-center font-inter text-small text-amber-800"
    >
      <p className="flex items-center gap-1.5 font-semibold">
        <AlertTriangle className="size-4 shrink-0" />
        {what} could not be read.
      </p>
      {error instanceof Error && error.message && (
        <p className="max-w-full break-words">{error.message}</p>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="font-inter"
        disabled={retrying}
        onClick={onRetry}
      >
        {retrying ? 'Trying...' : 'Try again'}
      </Button>
    </div>
  );
}
