/**
 * Shared QR renderer — ONE renderer, three consumers: the Worker
 * (`GET /api/qr/:id/image`), the MCP tools (base64 SVG), and the admin
 * dashboard (live preview + downloads). Pure string-in/string-out over the
 * `qrcode-svg` package — no DOM, no Canvas, no fs — so output is byte-identical
 * in the Worker and the browser bundle (WYSIWYG by construction).
 */

import QRCode from 'qrcode-svg';
import type { QRDesign } from './qr.js';

/**
 * Logo edge length as a fraction of the rendered size (square window).
 *
 * These three are EXPORTED because the embed pipeline must size its
 * raster to the window this renderer will draw it into. Keeping them private
 * is what let the two drift: the embed capped every logo at 128px while a wide
 * window is 50% of the QR (512px at the largest offered size), so wide logos
 * were upscaled up to 4× and rendered visibly blurry.
 */
export const LOGO_SIZE_RATIO = 0.22;

/**
 * Wide-logo mode: aspect ratios above this use a WIDE centre window
 * instead of the square one, so wordmark-style logos stay legible.
 */
export const WIDE_LOGO_MIN_RATIO = 2;

/** Wide window width as a fraction of the rendered size. */
export const WIDE_LOGO_WIDTH_RATIO = 0.5;

/** The centre window a design's logo is drawn in, in the units of `size`. */
function logoWindow(design: QRDesign, size: number): { wide: boolean; w: number; h: number } {
  const ratio = design.logoAspectRatio ?? 1;
  const wide = ratio > WIDE_LOGO_MIN_RATIO;
  const w = wide ? size * WIDE_LOGO_WIDTH_RATIO : size * LOGO_SIZE_RATIO;
  return { wide, w, h: wide ? Math.min(w / ratio, size * LOGO_SIZE_RATIO) : w };
}

/**
 * The largest share of the QR symbol a wide logo's window may cover before
 * {@link wideLogoMayNotScan} warns, by the symbol's width in modules (the
 * first row whose width is at least the symbol's). Measured with the decoder
 * tests in `shared/test/qr-scan/`: each limit is just below the
 * smallest share that failed to decode at that width, over ratios 2.01 to 12,
 * margins 0 to 16, and a fully opaque dark or light logo. What a symbol can
 * lose depends on how its version splits the data into blocks, so the limits
 * do not simply rise with the width. The last limit is measured up to version
 * 24 (113 modules); above that it is assumed, and no margin reaches it.
 */
const WIDE_LOGO_SHARE_LIMITS: ReadonlyArray<readonly [modules: number, share: number]> = [
  [21, 0.065],
  [25, 0.105],
  [29, 0.155],
  [33, 0.135],
  [41, 0.19],
  [49, 0.22],
  [Number.POSITIVE_INFINITY, 0.24],
];

/**
 * Whether a code with a WIDE logo (ratio above {@link WIDE_LOGO_MIN_RATIO})
 * may not scan: the window is sized from the whole image, quiet zone
 * included, so on a short payload (a small symbol) or with a wide margin it
 * covers more of the symbol than level H restores. For the dashboard's
 * warning only: nothing is refused and the rendered image is the same. It
 * leans to warning, so a code close to the limit that still decodes is warned
 * about too. False without a wide logo, and for content that has no image.
 */
export function wideLogoMayNotScan(content: string, design: QRDesign): boolean {
  const { wide, w, h } = logoWindow(design, 1);
  if (!design.logoDataUri || !wide) return false;
  let modules: number;
  try {
    modules = new QRCode({ content, ecl: 'H' }).qrcode.getModuleCount();
  } catch {
    // The library cannot encode it: the preview has no image to warn about
    return false;
  }
  const share = w * h * ((modules + 2 * design.margin) / modules) ** 2;
  const limit = WIDE_LOGO_SHARE_LIMITS.find(([width]) => modules <= width);
  return limit !== undefined && share > limit[1];
}

/** XML entities for the characters that could end or open markup in an attribute value. */
const ATTRIBUTE_ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * A value made safe for an XML attribute (v1.38.0). Every write validates the
 * design and a stored record is read by format (`parseStoredQR`), but the
 * renderer escapes regardless: a valid colour or base64 logo holds none of
 * these characters, so valid output is byte-identical.
 */
function attribute(value: string): string {
  return value.replace(/[&<>"']/g, character => ATTRIBUTE_ENTITIES[character] ?? character);
}

/**
 * Render the serialized QR content to an SVG string. When a logo is present,
 * error correction is FORCED to 'H' (the logo obscures the center modules) and
 * a centered background rect + `<image>` are injected before `</svg>`.
 *
 * Window geometry: square at 22% of size by default; when `logoAspectRatio`
 * exceeds {@link WIDE_LOGO_MIN_RATIO} the window is WIDE — 50% of size across,
 * height derived from the ratio (capped at the square height). Share of the
 * rendered area: square 4.84%; wide 50% x min(50%/ratio, 22%), so up to 11% at
 * the height cap, and below the square's past ~5.17 (e.g. a 5.3:1 wordmark
 * about 4.7%). A code does not always scan with that: 'H' restores about 30% of
 * the codewords in each block, not of the area, and the quiet zone counts in
 * the area but not in the symbol. A wide logo on a short payload, or a wide
 * margin, can be too much ({@link wideLogoMayNotScan}). Records without a stored ratio render
 * byte-identically to the square-window output.
 */
export function renderQrSvg(content: string, design: QRDesign): string {
  const svg = new QRCode({
    content,
    padding: design.margin,
    width: design.size,
    height: design.size,
    color: attribute(design.fg),
    background: attribute(design.bg),
    ecl: design.logoDataUri ? 'H' : design.errorCorrection,
    join: true,
  }).svg();

  if (!design.logoDataUri) return svg;

  const { w: logoW, h: logoH } = logoWindow(design, design.size);
  const xOff = (design.size - logoW) / 2;
  const yOff = (design.size - logoH) / 2;
  const logo =
    `<rect x="${xOff}" y="${yOff}" width="${logoW}" height="${logoH}" fill="${attribute(design.bg)}"/>` +
    `<image href="${attribute(design.logoDataUri)}" x="${xOff}" y="${yOff}" width="${logoW}" height="${logoH}"/>`;
  return svg.replace('</svg>', `${logo}</svg>`);
}

/**
 * WCAG 2.x contrast ratio between two `#rrggbb` colors (1..21). Pure helper
 * for the dashboard's unscannable-color warning (flag below 4.5:1).
 */
export function qrContrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const [lighter, darker] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (lighter + 0.05) / (darker + 0.05);
}

/** WCAG relative luminance of a `#rrggbb` color (0..1). */
function relativeLuminance(hex: string): number {
  const r = linearChannel(Number.parseInt(hex.slice(1, 3), 16));
  const g = linearChannel(Number.parseInt(hex.slice(3, 5), 16));
  const b = linearChannel(Number.parseInt(hex.slice(5, 7), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** sRGB 8-bit channel → linear-light value. */
function linearChannel(value: number): number {
  const srgb = value / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}
