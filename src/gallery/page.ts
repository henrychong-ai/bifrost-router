/**
 * The gallery page itself: one HTML document per domain, drawn from the
 * domain's site (`GALLERY_SITES`, the operator's own name, colours, typeface and
 * picture) and the listed links (`model.ts`). Pure, apart from the style hash. The public route and the dashboard's preview both call
 * {@link renderGalleryPage}, so the preview is the page.
 *
 * Every stored text goes through `escapeHtml` into element text or a quoted
 * attribute; an address is the domain plus each path segment percent-encoded.
 * The page has no script, and its policy allows only its own style (by hash)
 * and the picture and typeface the operator configured, from their hosts.
 */

import {
  GALLERY_GROUP_LABELS,
  GALLERY_KIND_LABELS,
  type GalleryColours,
  type GalleryEntry,
  type GalleryKind,
  type GallerySite,
  PREVIEW_DEFAULT_IMAGES,
  previewCard,
} from '@bifrost/shared';
import { escapeHtml } from '../utils/html-escape';
import type { GalleryContent } from './model';

const GALLERY_TITLE = 'Links and documents';

/** Line icons on a 24-unit grid, drawn in the text colour. */
const ICONS: Readonly<Record<GalleryKind, string>> = {
  pdf: '<path d="M6 2.8h8l4 4v14.4H6z"/><path d="M14 2.8v4h4M9 12h6M9 15.5h6"/>',
  document: '<path d="M6 2.8h8l4 4v14.4H6z"/><path d="M14 2.8v4h4M9 12h6M9 15.5h6"/>',
  form: '<rect x="4.5" y="3.5" width="15" height="17" rx="1.5"/><path d="M8 8.5h2M8 12.5h2M8 16.5h2M12.5 8.5H16M12.5 12.5H16M12.5 16.5H16"/>',
  video: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M10.2 9.2v5.6l4.6-2.8z"/>',
  page: '<circle cx="12" cy="12" r="8.7"/><path d="M3.3 12h17.4M12 3.3c2.4 2.5 3.5 5.4 3.5 8.7s-1.1 6.2-3.5 8.7c-2.4-2.5-3.5-5.4-3.5-8.7s1.1-6.2 3.5-8.7z"/>',
};
const icon = (paths: string, className: string) =>
  `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths}</svg>`;
const ARROW = icon('<path d="M9 5.5l6.5 6.5L9 18.5"/>', 'go');

const kebab = (name: string) => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`);
const colourVariables = (colours: GalleryColours) =>
  Object.entries(colours)
    .map(([name, value]) => `--${kebab(name)}:${value}`)
    .join(';');

const STYLE_RULES = `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--page);color:var(--text);font:400 1rem/1.5 var(--font);font-optical-sizing:auto;-webkit-font-smoothing:antialiased}
h1,h2,p,ul{margin:0;padding:0}ul{list-style:none}
.in{max-width:61.5rem;margin:0 auto;padding:0 1.25rem}
header{background:var(--header);border-bottom:var(--header-line)}
header .in{padding-top:1.625rem;padding-bottom:1.75rem}
header img{display:block;width:5.5rem;height:5.5rem;object-fit:cover;object-position:top;border-radius:var(--radius);background:#fff}
h1{margin-top:1.125rem;font-size:1.625rem;line-height:1.2;font-weight:700;letter-spacing:-.0125em;color:var(--header-title)}
.intro{margin-top:.5rem;color:var(--header-text);text-wrap:balance}
main{padding:1.125rem 0 .5rem}
.sample{margin-bottom:1.125rem;padding:.75rem 1rem;border:2px dashed currentColor;border-radius:var(--radius)}
.rows{display:grid;gap:.625rem}
.row{position:relative;display:flex;gap:.875rem;align-items:flex-start;padding:1rem .875rem;background:var(--card);border:1px solid var(--line);border-radius:var(--radius)}
.row:hover{border-color:var(--hover)}
.chip{flex:none;display:grid;place-items:center;width:2.375rem;height:2.375rem;border-radius:calc(var(--radius)*.7);background:var(--icon-ground)}
.ic,.go{width:1.3125rem;height:1.3125rem;fill:none;stroke:var(--icon);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.go{flex:none;align-self:center;width:1.125rem;height:1.125rem;stroke:var(--muted)}
.tx{flex:1;min-width:0;overflow-wrap:anywhere}
.t{display:block;color:var(--link);font-size:1.0625rem;line-height:1.35;font-weight:600;text-decoration:none}
.t::after{content:"";position:absolute;inset:0;border-radius:var(--radius)}
.row:hover .t{text-decoration:underline;text-underline-offset:.2em}
.t:focus{outline:none}
.t:focus-visible::after{outline:3px solid var(--ring);outline-offset:2px}
.d{margin-top:.1875rem;font-size:.9375rem}
.m{margin-top:.375rem;font-size:.875rem;line-height:1.4;letter-spacing:.003em;color:var(--muted)}
.host{display:none}
.lead{padding:1.25rem 1rem;background:var(--lead);border-color:var(--lead-line)}
.lead .chip{background:var(--lead-icon-ground)}.lead .ic{stroke:var(--lead-icon)}
.lead .t{color:var(--lead-link);font-size:1.25rem;letter-spacing:-.0067em}
.lead .t:focus-visible::after{outline-color:var(--lead-ring)}
.lead .d{color:var(--lead-text)}.lead .m{color:var(--lead-muted)}.lead .go{stroke:var(--lead-muted)}
.label{margin-bottom:.125rem;font-size:.875rem;font-weight:600;color:var(--lead-label)}
section{margin-top:1.875rem}
h2{margin-bottom:.625rem;font-size:1.125rem;line-height:1.3;font-weight:600;letter-spacing:-.0033em;color:var(--group-title)}
footer{margin-top:2.25rem;border-top:1px solid var(--line);font-size:.9375rem}
footer .in{padding-top:.75rem;padding-bottom:1.5rem}
footer ul{display:flex;flex-wrap:wrap;gap:0 1.5rem}
footer a{display:inline-block;padding:.625rem 0;color:var(--link);text-underline-offset:.2em}
footer a:focus-visible{outline:3px solid var(--ring);outline-offset:2px;border-radius:2px}
.legal{margin-top:.5rem;font-size:.875rem;letter-spacing:.003em;color:var(--muted)}
@media (min-width:47.5rem){
.in{padding-left:2.5rem;padding-right:2.5rem}
header .in{display:flex;align-items:center;gap:2rem;padding-top:2.25rem;padding-bottom:2.25rem}
header img{flex:none;width:8rem;height:8rem}
h1{margin-top:0;font-size:2.25rem;letter-spacing:-.0217em}
.intro{font-size:1.125rem;letter-spacing:-.0033em}
main{padding-top:2.25rem}
.row{gap:1.125rem;padding:1rem 1.25rem}
.lead{padding:1.5rem}.lead .t{font-size:1.5rem;letter-spacing:-.0125em}
.host{display:inline}
section{display:grid;grid-template-columns:12.5rem minmax(0,1fr);gap:0 1.5rem;margin-top:2.25rem}
h2{padding-top:.9375rem}
}`;
const PRINT_RULES = `@media (forced-colors:active){.chip{border:1px solid}}
@media print{.go,.sample{display:none}.host{display:inline}}`;

/** The whole stylesheet of a site. */
function siteStyle({ font, radius, light, dark }: GallerySite): string {
  const face = font.file
    ? `@font-face{font-family:Gallery;font-style:normal;font-weight:100 900;font-display:swap;src:url("${new URL(font.file).href}") format("woff2")}\n`
    : '';
  return `${face}:root{color-scheme:light dark;--font:${font.file ? 'Gallery,' : ''}${font.family};--radius:${radius}px;${colourVariables(light)}}
@media (prefers-color-scheme:dark){:root{${colourVariables(dark)}}}
${STYLE_RULES}
${PRINT_RULES}`;
}

/** A link's public address: the domain, then each segment of its path percent-encoded. */
export function galleryLinkUrl(domain: string, path: string): string {
  return `https://${domain}${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** What a page is drawn from. */
export interface GalleryPageInput {
  domain: string;
  site: GallerySite;
  content: GalleryContent;
  /** Whether search engines may index it. */
  indexable: boolean;
  /** Made-up links, marked as such and opening the website (the dashboard's preview). */
  sample?: boolean;
  /** For the copyright year. */
  now?: Date;
}

function renderRow(input: GalleryPageInput, entry: GalleryEntry, lead: boolean): string {
  const url = input.sample ? input.site.website.url : galleryLinkUrl(input.domain, entry.path);
  // `referrerpolicy`: the click's own record then names the gallery it came from
  return `<li class="row${lead ? ' lead' : ''}"><span class="chip">${icon(ICONS[entry.kind], 'ic')}</span><div class="tx">${
    lead ? '<p class="label">Start here</p>' : ''
  }<a class="t" href="${escapeHtml(url)}" referrerpolicy="same-origin">${escapeHtml(entry.title)}</a>${
    entry.description ? `<p class="d">${escapeHtml(entry.description)}</p>` : ''
  }<p class="m">${GALLERY_KIND_LABELS[entry.kind]} · <span class="host">${escapeHtml(input.domain)}</span>${escapeHtml(entry.path)}</p></div>${ARROW}</li>`;
}

function renderBody(input: GalleryPageInput): string {
  const { content, domain, sample, site } = input;
  const { picture, website } = site;
  const image = picture
    ? `<img src="${escapeHtml(picture.url)}" alt="${escapeHtml(picture.alt)}" width="88" height="88">`
    : '';
  const links = [{ label: `Visit ${website.label}`, url: website.url }, ...site.footer];
  const year = (input.now ?? new Date()).getUTCFullYear();
  return `<header><div class="in">${image}<div><h1>${escapeHtml(site.name)}</h1><p class="intro">${escapeHtml(site.intro)}</p></div></div></header>
<main><div class="in">${
    sample
      ? `<p class="sample"><strong>Sample links.</strong> Nobody has marked a link for ${escapeHtml(domain)} yet, so these are made up, and each opens ${escapeHtml(website.label)}. Until a link is marked, a visitor is sent there too.</p>`
      : ''
  }
${content.featured ? `<ul class="rows">${renderRow(input, content.featured, true)}</ul>` : ''}
${content.groups
  .map(
    ({ group, links: entries }) =>
      `<section aria-labelledby="g-${group}"><h2 id="g-${group}">${GALLERY_GROUP_LABELS[group]}</h2><ul class="rows">${entries
        .map(entry => renderRow(input, entry, false))
        .join('')}</ul></section>`,
  )
  .join('\n')}
</div></main>
<footer><div class="in"><nav aria-label="${escapeHtml(site.name)}"><ul>${links
    .map(({ label, url }) => `<li><a href="${escapeHtml(url)}">${escapeHtml(label)}</a></li>`)
    .join('')}</ul></nav>
<p class="legal">© ${year} ${escapeHtml(site.name)}</p></div></footer>`;
}

const styles = new WeakMap<GallerySite, Promise<{ css: string; hash: string }>>();
/** A site's stylesheet with its CSP hash, worked out once per Worker instance. */
function styleOf(site: GallerySite): Promise<{ css: string; hash: string }> {
  let style = styles.get(site);
  if (!style) {
    const css = siteStyle(site);
    style = crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(css))
      .then(digest => ({ css, hash: btoa(String.fromCharCode(...new Uint8Array(digest))) }));
    styles.set(site, style);
  }
  return style;
}

/** A drawn page and the headers it must be served with. */
export interface GalleryPage {
  html: string;
  headers: Record<string, string>;
}

/** Draw the gallery page of `input.domain`. */
export async function renderGalleryPage(input: GalleryPageInput): Promise<GalleryPage> {
  const { site } = input;
  const { css, hash } = await styleOf(site);
  const { picture, font } = site;
  const title = `${GALLERY_TITLE} | ${site.name}`;
  const description = `Links and documents from ${site.name}, in one place.`;
  // Shared in a chat, the page shows its domain's default image, like any other card
  const { image } = previewCard({ title }, input.domain, PREVIEW_DEFAULT_IMAGES);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
${input.indexable ? '' : '<meta name="robots" content="noindex">\n'}<link rel="canonical" href="https://${input.domain}/">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="https://${input.domain}/">
<meta property="og:type" content="website">
${
  image
    ? `<meta property="og:image" content="${escapeHtml(image.url)}">
<meta property="og:image:width" content="${image.width}">
<meta property="og:image:height" content="${image.height}">
<meta property="og:image:alt" content="${escapeHtml(site.name)}">
<meta name="twitter:card" content="summary_large_image">
`
    : ''
}${picture ? `<link rel="icon" href="${escapeHtml(picture.url)}">\n` : ''}${
  font.file
    ? `<link rel="preload" as="font" type="font/woff2" href="${escapeHtml(font.file)}" crossorigin>\n`
    : ''
}<style>${css}</style>
</head>
<body>
${renderBody(input)}
</body>
</html>
`;
  return {
    html,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      // Nothing keeps the page, so a removed link is gone at the next load
      'Cache-Control': 'no-store',
      'Content-Security-Policy': [
        "default-src 'none'",
        `style-src 'sha256-${hash}'`,
        ...(picture ? [`img-src ${new URL(picture.url).origin}`] : []),
        ...(font.file ? [`font-src ${new URL(font.file).origin}`] : []),
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join('; '),
      ...(input.indexable ? {} : { 'X-Robots-Tag': 'noindex' }),
    },
  };
}
