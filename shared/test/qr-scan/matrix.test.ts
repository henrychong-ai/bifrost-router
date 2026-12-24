/** Every logo shape on every payload and size, decoded at the default 4-module margin: see support.ts. */
import { describe, expect, it } from 'vitest';
import { QRDesignSchema } from '../../src/qr.js';
import { renderQrSvg, WIDE_LOGO_MIN_RATIO, wideLogoMayNotScan } from '../../src/qr-render.js';
import { decode, logoDesign, PAYLOADS, SHADES } from './support.js';

/** The fraction of the rendered area the logo plate covers. */
function plateShare(svg: string, size: number): number {
  // The plate is the rect drawn straight before the logo <image>
  const plate = svg.match(
    /<rect x="[^"]*" y="[^"]*" width="([^"]*)" height="([^"]*)"[^>]*\/><image /,
  );
  if (!plate) return 0;
  return (Number(plate[1]) * Number(plate[2])) / (size * size);
}

/** Render `content` with a solid logo of `ratio` (1 = no stored ratio, the square window). */
async function renderWithLogo(
  content: string,
  ratio: number,
  size: number,
  colour: string,
): Promise<string> {
  return renderQrSvg(content, await logoDesign(ratio, size, colour));
}

// Logo shapes (width:height). 1 = the square window; above WIDE_LOGO_MIN_RATIO
// the wide window. 2.01 gives the largest wide plate (11%), 5.17 is where the
// wide window's height cap ends, 12 the widest ratio the schema accepts.
const RATIOS = [1, 2.01, 2.49, 3.5, 5.17, 5.3, 12] as const;

const SIZES = [512, 1024] as const;

describe('rendered QR codes with a logo still scan (decoder check)', () => {
  it('uses the wide window for every ratio above the threshold in this matrix', () => {
    expect(RATIOS.filter(ratio => ratio > WIDE_LOGO_MIN_RATIO)).toEqual([
      2.01, 2.49, 3.5, 5.17, 5.3, 12,
    ]);
  });

  for (const [name, content] of Object.entries(PAYLOADS)) {
    for (const ratio of RATIOS) {
      for (const size of SIZES) {
        for (const [shade, colour] of SHADES) {
          it(`${name}, logo ${ratio}:1 (${shade}), ${size}px decodes to the payload`, async () => {
            const svg = await renderWithLogo(content, ratio, size, colour);
            // The plate is really there, inside the documented footprint
            expect(svg).toContain('<image href="data:image/png;base64,');
            expect(plateShare(svg, size)).toBeGreaterThan(0.02);
            expect(plateShare(svg, size)).toBeLessThanOrEqual(0.111);
            expect(await decode(svg)).toBe(content);
          });
        }
      }
    }
  }

  it('fails to decode when the occlusion is far past the budget (the check has teeth)', async () => {
    const content = PAYLOADS['dense text'];
    const svg = renderQrSvg(content, QRDesignSchema.parse({ size: 1024, errorCorrection: 'H' }));
    // Cover the middle 60% x 40% of the code: far beyond what level H restores
    const blocked = svg.replace(
      '</svg>',
      '<rect x="204.8" y="307.2" width="614.4" height="409.6" fill="#000000"/></svg>',
    );
    expect(await decode(svg)).toBe(content);
    expect(await decode(blocked)).toBeNull();
  });
});

it('a short address under a wide logo does not scan, which the dialog warns of', async () => {
  const wide = await logoDesign(2.01, 512, '#000000');
  const short = 'example.com/b';
  expect(wideLogoMayNotScan(short, wide)).toBe(true);
  expect(await decode(renderQrSvg(short, wide))).not.toBe(short);
});
