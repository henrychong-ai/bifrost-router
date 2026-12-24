import type { AutomaticCardKind } from '@bifrost/shared';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { PictureProgress } from '@/hooks/use-automatic-picture';
import type { AutomaticPicture } from '@/lib/automatic-picture';
import { PICTURE_BECOMES_PUBLIC, PICTURE_OF } from '@/lib/automatic-picture-text';
import { cn } from '@/lib/utils';

/** How long the question must have stood still before it takes an answer. */
export const QUESTION_STILL_MS = 800;

const ANSWER = 'font-inter aria-disabled:pointer-events-none aria-disabled:opacity-50';

/**
 * The question before a save that would put a new picture of the file on the link's card
 *: the picture, large, and what publishing it means. Nobody publishes one
 * without having been asked about this very image: "with" can be chosen only once it has
 * loaded here, and hands on the picture that is shown. The focus starts on the title,
 * so the Enter that opened this, held or pressed twice, decides nothing. Neither does the
 * second click of a double click on Save, wherever it lands: no answer is taken until
 * this has stood still for {@link QUESTION_STILL_MS}, counted again when the picture
 * appears, and a click beside it never closes it. Escape and Close always work and go
 * back to the form, to where the focus was.
 *
 * `progress` is live: while the picture is being made the question is there already, and
 * can be answered without it. The picture has its place from the start, so that nothing
 * moves when it comes. `move`: the save also moves the link, which is asked
 * here too, instead of in a dialog of its own.
 */
export function SaveWithPictureDialog({
  open,
  progress,
  kind,
  move,
  storing,
  onWith,
  onWithout,
  onClose,
}: {
  open: boolean;
  progress: PictureProgress | null;
  kind: AutomaticCardKind | null;
  move?: { title: string; question: React.ReactNode };
  storing: boolean;
  onWith: (picture: AutomaticPicture) => void;
  onWithout: () => void;
  onClose: () => void;
}): React.ReactElement {
  const title = useRef<HTMLHeadingElement>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const ready = progress?.status === 'ready' ? progress : null;
  const isShown = ready !== null && loaded === ready.url;
  const view = isShown ? ready.url : 'no picture yet';
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const timer = setTimeout(() => setStill(view), QUESTION_STILL_MS);
    return () => clearTimeout(timer);
  }, [open, view]);
  const isStill = still === view;
  const canSaveWithout = isStill && !storing;
  const canSaveWith = canSaveWithout && isShown;
  const cameFrom = useRef<Element | null>(null);
  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent
        // In a low window it scrolls: a row squeezed there would put the picture over the answers
        className="auto-rows-max sm:max-w-xl"
        onOpenAutoFocus={event => {
          event.preventDefault();
          cameFrom.current = document.activeElement;
          title.current?.focus();
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          // Not when the form is gone, or another dialog has the focus by now
          const from = cameFrom.current;
          if (from instanceof HTMLElement && document.activeElement?.contains(from)) {
            from.focus({ preventScroll: true });
          }
        }}
        // Never by a click beside it: the second of two would close the form as well
        onInteractOutside={event => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle
            ref={title}
            tabIndex={-1}
            className="pr-6 font-inter font-semibold text-blue-950 outline-none"
          >
            {move?.title ?? "Put this picture on the link's card?"}
          </DialogTitle>
          <DialogDescription className="font-inter" asChild>
            <div className="space-y-3">
              {move?.question}
              <p>{PICTURE_BECOMES_PUBLIC}</p>
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="relative flex aspect-1200/630 w-full items-center justify-center overflow-hidden rounded-sm border bg-muted/30 p-4 font-inter text-small">
          {!ready && <output className="text-muted-foreground">Drawing the picture…</output>}
          {ready &&
            (broken === ready.url ? (
              <p role="alert" className="text-destructive">
                The picture cannot be shown, so it cannot be put on the card.
              </p>
            ) : (
              <img
                key={ready.url}
                src={ready.url}
                alt={`For the card: ${kind ? PICTURE_OF[kind] : 'the file'}`}
                className="absolute inset-0 size-full"
                onLoad={() => setLoaded(ready.url)}
                onError={() => setBroken(ready.url)}
              />
            ))}
          {storing && (
            <output className="absolute bottom-2 left-2 rounded-sm bg-background px-2 py-1">
              Storing the picture…
            </output>
          )}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row-reverse sm:justify-start">
          <Button
            type="button"
            aria-disabled={!canSaveWith}
            onClick={() => canSaveWith && onWith(ready.picture)}
            className={cn(ANSWER, 'bg-blue-950 hover:bg-blue-900')}
          >
            {move ? 'Migrate with this picture' : 'Save with this picture'}
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-disabled={!canSaveWithout}
            onClick={() => canSaveWithout && onWithout()}
            className={ANSWER}
          >
            {move ? 'Migrate without it' : 'Save without it'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
