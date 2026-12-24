import { toast } from 'sonner';

/** A toast that must be read: it stays until it is closed. */
export const STAYS = { duration: Number.POSITIVE_INFINITY, closeButton: true } as const;

/**
 * What went wrong with the note of a file that was written (`noteWarning` of an
 * upload, rename or move): it holds the note's text, so it stays.
 */
export function showNoteWarning({ noteWarning }: { noteWarning?: string | undefined }): void {
  if (noteWarning !== undefined) toast.warning(noteWarning, STAYS);
}
