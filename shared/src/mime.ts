/**
 * MIME type detection from file extensions
 *
 * Workers-compatible (no Node.js APIs). Used by both the Worker
 * (R2 file serving) and MCP servers (upload content_type auto-detection).
 */
import { ownEntry } from './types.js';

export const EXTENSION_MIME_MAP: Record<string, string> = {
  // Documents
  pdf: 'application/pdf',
  json: 'application/json',
  xml: 'application/xml',
  csv: 'text/csv',
  md: 'text/markdown',

  // Archives
  zip: 'application/zip',
  gz: 'application/gzip',
  tar: 'application/x-tar',

  // Images
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',

  // Video
  mp4: 'video/mp4',
  webm: 'video/webm',

  // Audio
  mp3: 'audio/mpeg',
  wav: 'audio/wav',

  // Text
  txt: 'text/plain',
  html: 'text/html',
  css: 'text/css',
  js: 'text/javascript',

  // Fonts
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
};

/**
 * Detect MIME type from an R2 object key's file extension.
 * Returns null if the extension is not recognised.
 */
export function getContentTypeFromKey(key: string): string | null {
  const ext = key.split('.').pop()?.toLowerCase();
  // Own entries only: a key ending `.constructor` names no type (a plain read
  // gave back the inherited `Object` function, served as the Content-Type)
  return ext ? (ownEntry(EXTENSION_MIME_MAP, ext) ?? null) : null;
}

/**
 * The largest source file the dashboard's preview image maker opens (250 MB,
 * by its stored size, and the bytes it receives are checked too; v1.49.0).
 * An image or a PDF is downloaded and held whole in memory; a larger one
 * needs a local image.
 */
export const PREVIEW_SOURCE_MAX_BYTES = 250 * 1000 * 1000;

/**
 * A stored content type as read from the network (v1.49.0): only a
 * non-empty string counts; anything else (a number, an object, a list, null,
 * '') is no stored type, so the key's extension decides and nothing calls a
 * string method on a value that is not one. The one non-text guard for the
 * dashboard's readers of a stored type (the route form's live card, the
 * preview image maker). What each reader then makes of a string is its own
 * rule.
 */
export function storedContentTypeOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * The film type of an object (v1.49.0): its stored type without parameters
 * or, when none is stored, the type its key's extension names; null unless
 * that is a `video/` type. The preview image maker tells a film apart by it,
 * and the Worker issues and serves a signed media address only for an object
 * it names a film, so both judge a film by this one rule.
 */
export function mediaVideoType(contentType: string | undefined, key: string): string | null {
  const stored = (contentType?.split(';')[0] ?? '').trim().toLowerCase();
  const type = stored || (getContentTypeFromKey(key) ?? '');
  return /^video\/[a-z0-9][a-z0-9.+-]*$/.test(type) ? type : null;
}
