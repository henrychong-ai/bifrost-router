import { Button } from '@/components/ui/button';
import type { PictureProgress } from '@/hooks/use-automatic-picture';

const NOTE = 'block font-inter text-tiny text-muted-foreground';

/** Takes the picture off the card, directly under it. */
export function LeavePictureOut({
  onClick,
  disabled,
}: {
  onClick: () => void;
  disabled: boolean;
}): React.ReactElement {
  return (
    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onClick}>
      Leave the picture out
    </Button>
  );
}

/**
 * Under the card in the route form: why it shows no picture of the file, or
 * the way to one. `stored`: the link has one; `fits` false: of an earlier file, so it is
 * not shown any more. A picture that is shown says enough itself.
 */
export function AutomaticPictureControl({
  progress,
  stored,
  fits,
  onAsk,
  disabled,
}: {
  progress: PictureProgress | null;
  stored: boolean;
  fits: boolean | undefined;
  onAsk: () => void;
  disabled: boolean;
}): React.ReactElement | null {
  const shown = progress?.status === 'ready' || (stored && fits !== false);
  if (shown || (!progress && !stored)) return null;
  return (
    <div className="space-y-1.5">
      {stored && (
        <output className={NOTE}>
          The file has changed since its picture was made, so the card does not show it any more.
        </output>
      )}
      {progress?.status === 'drawing' && (
        <output className={NOTE}>Making a picture of the file…</output>
      )}
      {progress?.status === 'none' && (
        <output className={NOTE}>{progress.reason} The card shows no picture of the file.</output>
      )}
      {progress?.status === 'offered' && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onAsk}>
          Add a picture of the file
        </Button>
      )}
    </div>
  );
}
