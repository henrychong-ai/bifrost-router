export type GalleryColourMode = 'light' | 'dark';

/**
 * A gallery page as the preview frame loads it. Two things differ
 * from what a visitor gets, neither in what the page shows: the colour mode is
 * the one chosen here instead of the device's, and links open in a new tab,
 * since the frame may load no other site.
 */
export function galleryPreviewDocument(html: string, mode: GalleryColourMode): string {
  return html
    .replace('<head>', '<head>\n<base target="_blank">')
    .replace('color-scheme:light dark', `color-scheme:${mode}`)
    .replaceAll('(prefers-color-scheme:dark)', mode === 'dark' ? 'all' : 'not all');
}
