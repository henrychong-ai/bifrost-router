import { isRecord } from '@bifrost/shared';
import { toast } from 'sonner';

/**
 * Show the Worker's note that a link's gallery entry follows later:
 * the answer to a change that took the link away while the gallery list could
 * not be reached. The change itself is saved.
 */
export function showGalleryNote(answer: unknown): void {
  const data = isRecord(answer) ? answer['data'] : undefined;
  if (isRecord(data) && typeof data['galleryNote'] === 'string') {
    toast.info(data['galleryNote']);
  }
}
