import { expect, it } from 'vitest';
import { galleryPreviewDocument } from './gallery-preview';

const PAGE =
  '<!doctype html><head>\n<style>:root{color-scheme:light dark}@media (prefers-color-scheme:dark){a{}}</style></head>';

it('shows the chosen colour mode, whatever the device asks for', () => {
  expect(galleryPreviewDocument(PAGE, 'light')).toContain('color-scheme:light}@media not all{');
  const dark = galleryPreviewDocument(PAGE, 'dark');
  expect(dark).toContain('color-scheme:dark}@media all{');
  expect(dark).toContain('<base target="_blank">');
});
