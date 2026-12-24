import { expect, it, vi } from 'vitest';

const { info } = vi.hoisted(() => ({ info: vi.fn<(text: string) => void>() }));
vi.mock('sonner', () => ({ toast: { info } }));

import { showGalleryNote } from './gallery-note';

it('shows the note of a saved change, and nothing for any other answer', () => {
  for (const answer of [null, 'text', { success: true }, { data: { path: '/x' } }]) {
    showGalleryNote(answer);
  }
  expect(info).not.toHaveBeenCalled();
  showGalleryNote({ success: true, data: { galleryNote: 'Follows later' } });
  expect(info).toHaveBeenCalledWith('Follows later');
});
