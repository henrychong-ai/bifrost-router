/**
 * What the decoder tests of the logo windows share. The share of the area a logo
 * covers (the square window 4.84% of the rendered area; the wide window up to 11%
 * just above the wide threshold, shrinking as the ratio grows) is documented in
 * `qr-render.ts`. These tests check it with a decoder: they rasterise the shared
 * renderer's own SVG (sharp, through librsvg) and decode it with jsQR, which
 * knows nothing about the logo, across payload densities, logo shapes, sizes,
 * margins and both logo shades.
 *
 * The logo is a fully opaque block, the worst case: every module under the
 * window is lost, either all dark (a logo in the module colour) or all light
 * (a logo in the background colour, the same as the bare plate).
 *
 * The decoder is slow, several times slower still under coverage, and measures
 * nothing there: `qr-render.ts` has unit tests. So CI runs these files in a step
 * of their own (`scripts/run-qr-scan.mjs`), over several cores, and the coverage
 * run leaves them out. `pnpm test` in `shared` runs them too.
 */

import jsQR from 'jsqr';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { type QRDesign, QRDesignSchema } from '../../src/qr.js';
import { renderQrSvg, wideLogoMayNotScan } from '../../src/qr-render.js';

/** A fully opaque solid PNG of the given shape, as a data URI. */
async function solidLogo(width: number, height: number, colour: string): Promise<string> {
  const png = await sharp({
    create: { width, height, channels: 4, background: colour },
  })
    .png()
    .toBuffer();
  return `data:image/png;base64,${png.toString('base64')}`;
}

/** Rasterise an SVG and decode it; null when no code is found. */
export async function decode(svg: string): Promise<string | null> {
  const { data, info } = await sharp(Buffer.from(svg))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const found = jsQR(new Uint8ClampedArray(data), info.width, info.height);
  return found ? found.data : null;
}

/** A design with a solid logo of `ratio` (1 = no stored ratio, the square window). */
export async function logoDesign(
  ratio: number,
  size: number,
  colour: string,
  margin = 4,
): Promise<QRDesign> {
  const logoHeight = 64;
  const logoDataUri = await solidLogo(Math.round(logoHeight * ratio), logoHeight, colour);
  return QRDesignSchema.parse({
    size,
    margin,
    logoDataUri,
    ...(ratio === 1 ? {} : { logoAspectRatio: ratio }),
  });
}

// Representative payloads, from a short link to a dense contact-card-sized text
export const PAYLOADS = {
  'short link': 'https://links.example.com/abcdef',
  'tracked link': `https://links.example.com/campaign/2026-q4?utm_source=print&utm_medium=card&utm_campaign=${'a'.repeat(40)}`,
  'dense text': `BEGIN:VCARD\nVERSION:3.0\nN:Example;Person;;;\nFN:Person Example\nORG:Example Holdings\nTITLE:Director\nTEL;TYPE=WORK,VOICE:+1 555 0100\nEMAIL;TYPE=INTERNET:person@example.com\nURL:https://www.example.com/${'p'.repeat(120)}\nEND:VCARD`,
} as const;

export const SHADES = [
  ['dark', '#000000'],
  ['light', '#ffffff'],
] as const;

/** A link of `length` characters, or plain text where a link does not fit. */
const contentOf = (length: number) =>
  length < 20 ? 'a'.repeat(length) : 'https://example.com/'.padEnd(length, 'a');

/**
 * The dialog's warning checked against the decoder, for contents of `lengths`
 * characters: no code that fails to scan goes without it. The sweep is split over
 * the `warning-*.test.ts` files; together they fill QR versions 1 to 14 at level H.
 */
export function describeWarningSweep(lengths: readonly number[]): void {
  describe('wideLogoMayNotScan, the warning of the QR dialog', () => {
    it.each(lengths)(
      'never keeps quiet about a code that does not scan: %i characters',
      async length => {
        const content = contentOf(length);
        const size = length > 100 ? 1024 : 512;
        const missed: string[] = [];
        for (const margin of [0, 4, 8, 16]) {
          for (const ratio of [2.01, 2.49, 3.5, 5.3, 12]) {
            for (const [shade, colour] of SHADES) {
              const design = await logoDesign(ratio, size, colour, margin);
              if (wideLogoMayNotScan(content, design)) continue;
              if ((await decode(renderQrSvg(content, design))) !== content)
                missed.push(`margin ${margin}, ${ratio}:1, ${shade}`);
            }
          }
        }
        expect(missed).toEqual([]);
      },
    );
  });
}
