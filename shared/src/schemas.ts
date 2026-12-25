/**
 * Zod validation schemas for Bifrost
 *
 * These schemas are used for API request validation and
 * MCP tool input validation.
 */

import { z } from 'zod';
import { CommentSchema } from './comment.js';
import {
  GALLERY_DESCRIPTION_MAX_LENGTH,
  GALLERY_GROUP_LABELS,
  GALLERY_GROUPS,
  GALLERY_KINDS,
  GALLERY_TITLE_MAX_LENGTH,
} from './gallery.js';
import {
  isPreviewImageBucket,
  PREVIEW_DESCRIPTION_MAX_LENGTH,
  PREVIEW_IMAGE_KEY_MAX_LENGTH,
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_IMAGE_MAX_KB,
  PREVIEW_MODES,
  PREVIEW_TITLE_MAX_LENGTH,
  PREVIEW_VIDEO_DIMENSION_MAX,
  previewImageBucketError,
} from './link-preview.js';
import { ROUTE_SEARCH_DESCRIPTION, SEARCH_PARAM_MAX_LENGTH } from './search.js';
import { hasLoneSurrogate } from './text-scan.js';
import {
  ALL_R2_BUCKETS,
  ownEntry,
  R2_BUCKETS,
  SUPPORTED_DOMAINS,
  SUPPORTED_DOMAINS_LIST,
} from './types.js';

// =============================================================================
// MCP boolean coercion
// =============================================================================
// MCP tool args may arrive as JSON booleans OR as strings (some clients stringify
// every arg). A bare `z.boolean()` — what this template used before — refuses
// every one of those calls, which is SAFE but opaque: the caller gets a type
// error rather than the answer it asked for. `mcpBoolean()` parses the common
// string forms explicitly — "true"/"1"/"yes" → true, "false"/"0"/"no"/"" → false
// (case-insensitive) — and passes real booleans through untouched.
//
// ⚠️ Never reach for `z.coerce.boolean()` here instead: it is JS-truthy, so the
// string "false" would coerce to `true` and an `enabled="false"` call would
// ENABLE the route. Any value `mcpBoolean()` does not recognise (including JSON
// numbers `1`/`0` and unrecognised strings) falls through to `z.boolean()`,
// which rejects it, so a toggle still fails closed rather than guessing.
export const mcpBoolean = () =>
  z.preprocess(v => {
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === 'true' || s === '1' || s === 'yes') return true;
      if (s === 'false' || s === '0' || s === 'no' || s === '') return false;
    }
    return v;
  }, z.boolean());

/** A decimal number as text: optional sign, digits, optional fraction. */
const DECIMAL_TEXT = /^[+-]?\d+(?:\.\d+)?$/;

/**
 * The same for an MCP tool's NUMERIC field (v1.38.0): a decimal string
 * (`"20"`, `" 7 "`, `"-1"`, `"2.5"`) is read as that number, then checked
 * by `schema` with all its rules (whole number, range). Before the MCP server
 * validated arguments, such strings went into the query string and the
 * Worker coerced them, so refusing them would break clients that worked.
 *
 * ⚠️ Never `z.coerce.number()`: it turns `''`, `null`, `false` and `[]`
 * into `0` and `'0x10'` into 16. Anything that is not decimal text reaches
 * `schema` unchanged and is refused.
 */
export const mcpNumber = <T extends z.ZodType<number>>(schema: T) =>
  z.preprocess(v => {
    if (typeof v === 'string') {
      const text = v.trim();
      if (DECIMAL_TEXT.test(text)) return Number(text);
    }
    return v;
  }, schema);

/** A whole number as text: optional sign, digits, optionally `.` and zeros only. */
const WHOLE_DECIMAL_TEXT = /^[+-]?\d+(?:\.0+)?$/;

/**
 * {@link mcpNumber} for a WHOLE-number MCP field (v1.50.0, `list_audit_logs`):
 * decimal text is read as a number only when its fraction part, if any, is all
 * zeros (`"10"`, `" 10 "`, `"+10"`, `"010"`, `"10.0"`), decided on the text
 * BEFORE conversion. `Number()` rounds to the nearest double, so text such as
 * `"100.000000000000001"` would read as 100 and pass a whole-number check;
 * here it reaches `schema` unchanged, as text, and is refused. Every other
 * form is handled as {@link mcpNumber} handles it.
 */
export const mcpWholeNumber = <T extends z.ZodType<number>>(schema: T) =>
  z.preprocess(v => {
    if (typeof v === 'string') {
      const text = v.trim();
      if (WHOLE_DECIMAL_TEXT.test(text)) return Number(text);
    }
    return v;
  }, schema);

// =============================================================================
// Domain Schema
// =============================================================================

/**
 * Schema for supported domains
 */
export const DomainSchema = z
  .string()
  .optional()
  .refine(val => !val || SUPPORTED_DOMAINS.includes(val as (typeof SUPPORTED_DOMAINS)[number]), {
    message: `Domain must be one of: ${SUPPORTED_DOMAINS.join(', ')}`,
  });

/**
 * Required, enumerated domain for the MCP tool surface (v1.35.0).
 *
 * Every route, QR and slug-stats tool names its own domain: there is no default
 * anywhere in the MCP layer and no environment variable fills one in, so a
 * missing domain is refused rather than silently resolving to some other
 * brand's host. {@link OptionalDomainSchema} is the analytics counterpart
 * (omitted = all domains); the untyped {@link DomainSchema} remains for the
 * REST query schemas.
 */
export const RequiredDomainSchema = z
  .enum(SUPPORTED_DOMAINS)
  .describe(`Domain. Required — one of: ${SUPPORTED_DOMAINS_LIST}.`);

/**
 * Optional, enumerated domain for the analytics MCP tools that scope by domain (v1.35.0; `list_audit_logs` since v1.50.0).
 *
 * A SCOPE, never a default: omitting it means all domains. Enumerated so
 * `tools/list` advertises the same choices the catalog does and a client can
 * pick one without guessing. {@link GetSlugStatsInputSchema} is the exception
 * in this family — it uses {@link RequiredDomainSchema}, because the same slug
 * can exist on several domains and an unscoped read merges their clicks.
 */
export const OptionalDomainSchema = z
  .enum(SUPPORTED_DOMAINS)
  .optional()
  .describe(
    `Domain to scope the results to. Omit for all domains. One of: ${SUPPORTED_DOMAINS_LIST}.`,
  );

// =============================================================================
// Route Schemas
// =============================================================================

/**
 * Route type enum schema
 */
export const RouteTypeSchema = z.enum(['redirect', 'proxy', 'r2']);

/**
 * HTTP redirect status code schema
 */
export const RedirectStatusCodeSchema = z.union([
  z.literal(301),
  z.literal(302),
  z.literal(307),
  z.literal(308),
]);

/**
 * R2 bucket name schema
 */
export const R2BucketSchema = z.enum(R2_BUCKETS);

/**
 * A route TARGET, with control characters refused.
 *
 * The WHATWG URL parser STRIPS U+0009 (tab), U+000A and U+000D from anywhere
 * in a URL, including the middle of a query-parameter NAME. So a target whose
 * query reads `to<TAB>ken=LIVE` scans clean against any name predicate and is
 * then served as `?token=LIVE` — the credential guard sees one string and the
 * redirect emits another. Rejecting C0 and DEL at the schema boundary removes
 * the divergence at its source; the guard additionally re-scans the parsed URL.
 *
 * Nothing legitimate needs a control character in a target: a real URL encodes
 * them, and an R2 object key that contains one is already rejected downstream.
 */
// Tested by code point rather than by a regex character class: matching control
// characters is exactly the point here, and a `no-control-regex` suppression
// would read like an oversight rather than the intent. Exported for the
// contact-card schema (v1.42.0), which refuses the same characters.
export function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * A route PATH, with `?`, `#` and a re-encoded `%` refused.
 *
 * `normalizePath()` truncates at the first `?` or `#` BEFORE percent-decoding,
 * and then decodes — so it is not idempotent and a stored path can fail to
 * round-trip in two ways:
 *
 *  - `/p%3Fx` decodes to `/p?x`, is stored under that key and LISTED as
 *    `path: "/p?x"`, but any later request quoting the listed value normalises
 *    to `/p` and edits, toggles or deletes a DIFFERENT route;
 *  - `/p%253Fx` decodes ONCE to `/p%3Fx`, clears the check above, and is stored
 *    under `/p%3fx` — whose listed value renormalises to `/p?x` and then `/p`,
 *    leaving the route orphaned and unmanageable.
 *
 * Both are refused by requiring that one decode introduces no delimiter and no
 * further percent-escape. Every management call depends on a path that means
 * the same thing each time it is read.
 */
function decodedPathHasDelimiter(value: string): boolean {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // Malformed encoding — judge the raw form; normalizePath does the same.
  }
  // A `%` surviving one decode is a second encode level: decoding again would
  // change the path, so the value is not normalisation-stable.
  return decoded.includes('?') || decoded.includes('#') || decoded.includes('%');
}

/**
 * Control characters are refused RAW and ONCE-DECODED: `/p%09x` carries no
 * literal control character, but `normalizePath()` decodes it into a tab.
 */
function pathHasControlCharacter(value: string): boolean {
  if (hasControlCharacter(value)) return true;
  try {
    return hasControlCharacter(decodeURIComponent(value));
  } catch {
    return false;
  }
}

/**
 * The most segments a wildcard route may have before its `/*`: `/a/b/*` has two.
 * A request asks KV for one key per level, and a missing key is billed too, so
 * this bounds what one address costs. `lookupRoute` looks no deeper, and
 * {@link isWildcardTooDeep} refuses to store what it would not find.
 */
export const MAX_WILDCARD_DEPTH = 8;

/**
 * Whether a path as it is STORED (a listed one, a KV key's) is a wildcard no request is
 * matched against. It is not normalised again: that is not idempotent, and a legacy
 * `/a?x/*` would lose its end.
 */
export function isStoredWildcardTooDeep(storedPath: string): boolean {
  // '/a/b/*' splits into '', 'a', 'b' and '*'
  return storedPath.endsWith('/*') && storedPath.split('/').length - 2 > MAX_WILDCARD_DEPTH;
}

/** Whether a path as somebody SENT it would be stored as such a wildcard. */
export function isWildcardTooDeep(path: string): boolean {
  return isStoredWildcardTooDeep(normalizeRoutePath(path));
}

/** The refusal of a NEW wildcard path below the depth a request is matched at. */
export const ROUTE_PATH_TOO_DEEP_MESSAGE = `Wildcard route path must have at most ${MAX_WILDCARD_DEPTH} segments before /*`;

/** The refusal of a NEW route path holding an unpaired surrogate. */
export const ROUTE_PATH_MALFORMED_MESSAGE =
  'Route path must be valid Unicode (it holds an unpaired surrogate character)';

/**
 * A path that names an EXISTING route: the lookup key of get, update, toggle,
 * the ordinary delete, migrate's old path, and the lowercase migration over
 * stored routes. These are the rules every stored route was written under, so
 * a route stored before a later rule ({@link NewRoutePathSchema}) stays
 * reachable: it can be read, changed, moved away from and deleted.
 */
export const ExistingRoutePathSchema = z
  .string()
  .min(1)
  .startsWith('/')
  // Targets refused C0/DEL from the start; paths did not, so a path holding a
  // tab was stored under a key no request could ever match — the URL parser
  // strips tab, LF and CR from a request URL before routing.
  .refine(value => !pathHasControlCharacter(value), {
    message: 'Route path must not contain control characters',
  })
  .refine(value => !decodedPathHasDelimiter(value), {
    message: 'Route path must not contain ? or #, or a double-encoded %',
  });

/**
 * A path a write INTRODUCES: route create (the API, the dashboard form and
 * the MCP `create_route` tool), seed, migrate's new path and a QR code's
 * linked route; also transfer's path, which travels in a JSON body. The
 * existing-route rules plus well-formed Unicode: an unpaired surrogate has no
 * UTF-8 form, so the KV key, the short URL and a linked QR code would hold
 * U+FFFD instead, a path that does not match the stored route. Its
 * percent-encoded form is not valid UTF-8 and is judged raw by the rules
 * above. And no wildcard deeper than {@link MAX_WILDCARD_DEPTH}: no request
 * would ever find it.
 */
export const NewRoutePathSchema = ExistingRoutePathSchema.refine(
  value => !hasLoneSurrogate(value),
  { message: ROUTE_PATH_MALFORMED_MESSAGE },
).refine(value => !isWildcardTooDeep(value), { message: ROUTE_PATH_TOO_DEEP_MESSAGE });

/**
 * Write-time size limits for a route record (v1.37.2). A route record is one
 * line of the nightly backup archive, whose verifier refuses a line over
 * 1 MiB, so every variable-length field is bounded and the whole serialised
 * record is capped far below that line limit. The field caps apply to the
 * fields being WRITTEN (an update checks only its patch), so a stored record
 * already over one is still served, toggled and edited elsewhere.
 */
/** Longest route target, in characters. Far above any real URL or R2 key. */
export const MAX_ROUTE_TARGET_LENGTH = 8192;
/** Longest Host header override: the DNS name limit. */
export const MAX_HOST_HEADER_LENGTH = 253;
/** Longest Cache-Control override. */
export const MAX_CACHE_CONTROL_LENGTH = 256;
/** Largest serialised route record (UTF-8 bytes) on create, update and seed. */
export const MAX_ROUTE_RECORD_BYTES = 64 * 1024;
/** Largest route KV key, `{domain}:{path}`, in UTF-8 bytes: KV's own key limit. */
export const MAX_ROUTE_KEY_BYTES = 512;
/**
 * Largest request body (bytes) a route create, update, seed, migrate or
 * transfer reads; a larger one answers 413 `PAYLOAD_TOO_LARGE` before it is
 * parsed. The handlers buffer the whole body before any schema sees it, so
 * this is what bounds that buffering. Far above any real route write.
 */
export const ROUTE_WRITE_MAX_BYTES = 64 * 1024;

/**
 * A route path in the form route keys use: query and fragment removed, then
 * percent-decoded (kept as is when malformed), runs of `/` collapsed, a
 * leading `/` ensured, a trailing `/` removed (except for the root), and
 * lower-cased. The Worker's `normalizePath` (src/kv/lookup.ts) is this
 * function, so a key measured here is the key KV is asked for.
 */
export function normalizeRoutePath(path: string): string {
  let normalized = path.split('?')[0]?.split('#')[0] ?? '';
  try {
    normalized = decodeURIComponent(normalized);
  } catch {
    // Keep the original if decoding fails (malformed encoding)
  }
  normalized = normalized.replace(/\/+/g, '/');
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  if (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized.toLowerCase();
}

/** The UTF-8 length of the route key `{domain}:{path}`, path normalised as lookups do. */
export function routeKeyBytes(domain: string, path: string): number {
  return new TextEncoder().encode(`${domain}:${normalizeRoutePath(path)}`).byteLength;
}

/** A Host header override on write. */
export const RouteHostHeaderSchema = z.string().max(MAX_HOST_HEADER_LENGTH, {
  message: `Host header must be at most ${MAX_HOST_HEADER_LENGTH} characters`,
});

/** A Cache-Control override on write. */
export const RouteCacheControlSchema = z.string().max(MAX_CACHE_CONTROL_LENGTH, {
  message: `Cache-Control must be at most ${MAX_CACHE_CONTROL_LENGTH} characters`,
});

export const RouteTargetSchema = z
  .string()
  .min(1)
  .max(MAX_ROUTE_TARGET_LENGTH, {
    message: `Target must be at most ${MAX_ROUTE_TARGET_LENGTH} characters`,
  })
  .refine(value => !hasControlCharacter(value), {
    message: 'Target must not contain control characters',
  });

/**
 * The operator acknowledgement that unlocks a credential-shaped route target.
 *
 * A route whose TARGET carries a credential-named query parameter puts that
 * value in KV and in `link_clicks.target_url` / `proxy_requests.target_url`,
 * and hands it to anyone who opens the short link. (The Worker's `Route
 * matched` log line carries only the path, the route path and the route type,
 * so the target does not reach the logs.) The write paths refuse such a target
 * with `ROUTE_TARGET_CREDENTIAL` unless this flag is `true`.
 *
 * ⚠️ REQUEST-ONLY. It is never part of a stored route: the stored-shape schemas
 * (`CreateRouteInputSchema`, `UpdateRouteInputSchema`, and the Worker's own
 * `RouteConfigSchema`) deliberately do NOT carry it, and Zod strips it on
 * parse, so it cannot reach KV or a route response.
 */
export const ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION =
  'Set true only after the human operator has confirmed they want a short link whose target carries a credential-named parameter (the names are returned in the ROUTE_TARGET_CREDENTIAL error). Do not set it on your own initiative; ask the human first.';

export const AcknowledgeCredentialTargetSchema = z
  .boolean()
  .optional()
  .describe(ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION);

/**
 * The same flag for an MCP TOOL input. `mcpBoolean()` accepts the stringified
 * booleans some clients send; a bare `z.boolean()` answers a Zod type error
 * instead of the guard, so the operator never sees the parameter names they are
 * being asked about.
 */
export const AcknowledgeCredentialTargetToolSchema = mcpBoolean()
  .optional()
  .describe(ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION);

// =============================================================================
// Link preview fields (v1.48.0)
// =============================================================================

/** Descriptions shared by every route schema and the MCP catalogue. */
export const PREVIEW_FIELD_DESCRIPTIONS = {
  previewTitle: `Link preview title (r2 routes that serve one file, not wildcard routes; up to ${PREVIEW_TITLE_MAX_LENGTH} characters). Recognised link-preview fetchers (WhatsApp, LinkedIn, Slack, iMessage and similar) are given a card with it; people still get the file. An empty value clears every preview field`,
  previewDescription: `Link preview description (up to ${PREVIEW_DESCRIPTION_MAX_LENGTH} characters; needs previewTitle). An empty value clears it`,
  previewImageBucket:
    'Bucket of the preview image: a bucket that has an R2 custom domain (the deployment configures them in R2_BUCKET_CUSTOM_DOMAINS; with none configured no image can be set). An empty value clears the image',
  previewImageKey: `R2 key of the preview image: a JPEG or PNG of at most ${PREVIEW_IMAGE_MAX_KB} KB (${PREVIEW_IMAGE_MAX_BYTES.toLocaleString('en-GB')} bytes; 1200 x 630 recommended); its size is read from the file. An empty value clears the image`,
  previewVideoWidth: `Video playback width in pixels (video/mp4 or video/webm files only; 1-${PREVIEW_VIDEO_DIMENSION_MAX}, with previewVideoHeight)`,
  previewVideoHeight: `Video playback height in pixels (video/mp4 or video/webm files only; 1-${PREVIEW_VIDEO_DIMENSION_MAX}, with previewVideoWidth)`,
} as const;

/** Preview text as written: bounded raw text; sanitised and trimmed before it is stored. */
const PreviewTitleInputSchema = z.string().max(PREVIEW_TITLE_MAX_LENGTH, {
  message: `Preview title must be at most ${PREVIEW_TITLE_MAX_LENGTH} characters`,
});
const PreviewDescriptionInputSchema = z.string().max(PREVIEW_DESCRIPTION_MAX_LENGTH, {
  message: `Preview description must be at most ${PREVIEW_DESCRIPTION_MAX_LENGTH} characters`,
});
/**
 * A preview image bucket as written: a bucket with a custom domain, or '' to
 * clear the image. Judged when the value is parsed (`isPreviewImageBucket`
 * reads the operator's `R2_BUCKET_CUSTOM_DOMAINS`), so the refusal lists the
 * buckets configured now.
 */
export const PreviewImageBucketInputSchema = z
  .string()
  .refine(bucket => bucket === '' || isPreviewImageBucket(bucket), {
    error: () => previewImageBucketError(),
  });
const PreviewImageKeyInputSchema = z.string().max(PREVIEW_IMAGE_KEY_MAX_LENGTH, {
  message: `Preview image key must be at most ${PREVIEW_IMAGE_KEY_MAX_LENGTH} characters`,
});
/** A declared video playback size, in whole pixels. */
const PreviewVideoDimensionSchema = z.number().int().min(1).max(PREVIEW_VIDEO_DIMENSION_MAX);

/**
 * The preview text fields a create or an update may send. The image's pixel
 * size is NOT among them: the Worker reads it from the image itself, and Zod
 * strips a client-supplied `previewImageWidth`/`Height`.
 */
export const previewInputShape = {
  previewTitle: PreviewTitleInputSchema.optional().describe(
    PREVIEW_FIELD_DESCRIPTIONS.previewTitle,
  ),
  previewDescription: PreviewDescriptionInputSchema.optional().describe(
    PREVIEW_FIELD_DESCRIPTIONS.previewDescription,
  ),
  previewImageBucket: PreviewImageBucketInputSchema.optional().describe(
    PREVIEW_FIELD_DESCRIPTIONS.previewImageBucket,
  ),
  previewImageKey: PreviewImageKeyInputSchema.optional().describe(
    PREVIEW_FIELD_DESCRIPTIONS.previewImageKey,
  ),
};

/** What `previewMode` does, with the same words in the tool catalogue. */
export const PREVIEW_MODE_DESCRIPTION =
  'none: no link-preview card, apps get the bare file; refused beside other preview fields, so on a route that has a title send an empty previewTitle too. An empty value goes back to an automatic card, where the deployment has them on';

/**
 * How a link is previewed when nobody wrote a card for it: `none`, or '' to
 * clear a stored one.
 */
export const previewModeShape = {
  previewMode: z
    .enum(['', ...PREVIEW_MODES])
    .optional()
    .describe(PREVIEW_MODE_DESCRIPTION),
};

/** The video size fields of a create: positive whole numbers. */
export const previewCreateVideoShape = {
  previewVideoWidth: PreviewVideoDimensionSchema.optional().describe(
    PREVIEW_FIELD_DESCRIPTIONS.previewVideoWidth,
  ),
  previewVideoHeight: PreviewVideoDimensionSchema.optional().describe(
    PREVIEW_FIELD_DESCRIPTIONS.previewVideoHeight,
  ),
};

/** The video size fields of an update: as on create, and `null` clears. */
export const previewUpdateVideoShape = {
  previewVideoWidth: PreviewVideoDimensionSchema.nullable()
    .optional()
    .describe(`${PREVIEW_FIELD_DESCRIPTIONS.previewVideoWidth}; null clears`),
  previewVideoHeight: PreviewVideoDimensionSchema.nullable()
    .optional()
    .describe(`${PREVIEW_FIELD_DESCRIPTIONS.previewVideoHeight}; null clears`),
};

/**
 * The stored preview fields, as returned: read by type only, like the other
 * stored fields, so no later change to a cap or to the bucket list can make
 * a stored route unreadable. What may be SERVED is decided by
 * `servablePreview` (link-preview.ts), at serve time.
 */
const previewStoredShape = {
  previewMode: z.string().optional().describe('none: no link-preview card'),
  previewTitle: z.string().optional().describe('Link preview title'),
  previewDescription: z.string().optional().describe('Link preview description'),
  previewImageBucket: z.string().optional().describe('Bucket of the preview image'),
  previewImageKey: z.string().optional().describe('R2 key of the preview image'),
  previewImageWidth: z.number().int().optional().describe('Preview image width (px)'),
  previewImageHeight: z.number().int().optional().describe('Preview image height (px)'),
  previewVideoWidth: z.number().int().optional().describe('Video playback width (px)'),
  previewVideoHeight: z.number().int().optional().describe('Video playback height (px)'),
};

// =============================================================================
// Link gallery fields
// =============================================================================

/** Descriptions of the gallery fields, shared by every route schema and the MCP catalogue. */
export const GALLERY_FIELD_DESCRIPTIONS = {
  showInGallery:
    'Show this link on the public gallery page at the root of its domain (default false). Anyone can then find it, and the page may be open to search engines. Set it only when a person asks for it. Only on a link domain that has a gallery. Refused for a wildcard link, the link at /, one that opens the Admin API or a private network, and one whose target looks like it carries a credential',
  galleryTitle: `Public title on the gallery page (up to ${GALLERY_TITLE_MAX_LENGTH} characters; required when showInGallery is true). Never put a private note here. An empty value clears it`,
  galleryDescription: `Public one-line description on the gallery page (up to ${GALLERY_DESCRIPTION_MAX_LENGTH} characters). An empty value clears it`,
  galleryGroup: `Group on the gallery page: ${GALLERY_GROUPS.map(group => `${group} (${GALLERY_GROUP_LABELS[group]})`).join(', ')}. Default other. An empty value clears it`,
  galleryKind: `What the link opens, shown with an icon: ${GALLERY_KINDS.join(', ')}. Read from the file type when not set. An empty value clears it`,
  galleryFeatured:
    'Show this link first on the gallery page, as "Start here". Of several, the one saved last is shown first',
} as const;

const GalleryTitleInputSchema = z.string().max(GALLERY_TITLE_MAX_LENGTH, {
  message: `Gallery title must be at most ${GALLERY_TITLE_MAX_LENGTH} characters`,
});
const GalleryDescriptionInputSchema = z.string().max(GALLERY_DESCRIPTION_MAX_LENGTH, {
  message: `Gallery description must be at most ${GALLERY_DESCRIPTION_MAX_LENGTH} characters`,
});

/** The gallery text fields a create or an update may send; '' clears one. */
const galleryTextInputShape = {
  galleryTitle: GalleryTitleInputSchema.optional().describe(
    GALLERY_FIELD_DESCRIPTIONS.galleryTitle,
  ),
  galleryDescription: GalleryDescriptionInputSchema.optional().describe(
    GALLERY_FIELD_DESCRIPTIONS.galleryDescription,
  ),
  galleryGroup: z
    .enum(['', ...GALLERY_GROUPS])
    .optional()
    .describe(GALLERY_FIELD_DESCRIPTIONS.galleryGroup),
  galleryKind: z
    .enum(['', ...GALLERY_KINDS])
    .optional()
    .describe(GALLERY_FIELD_DESCRIPTIONS.galleryKind),
};
/**
 * Every gallery field, with the two switches as booleans. Exported for the
 * Worker's write schemas (`src/kv/schema.ts`), which take the same shape.
 */
export const galleryInputShape = {
  showInGallery: z.boolean().optional().describe(GALLERY_FIELD_DESCRIPTIONS.showInGallery),
  ...galleryTextInputShape,
  galleryFeatured: z.boolean().optional().describe(GALLERY_FIELD_DESCRIPTIONS.galleryFeatured),
};
/** Every gallery field, with the switches as an MCP client may send them. */
const galleryToolInputShape = {
  showInGallery: mcpBoolean().optional().describe(GALLERY_FIELD_DESCRIPTIONS.showInGallery),
  ...galleryTextInputShape,
  galleryFeatured: mcpBoolean().optional().describe(GALLERY_FIELD_DESCRIPTIONS.galleryFeatured),
};
/** The stored gallery fields, as returned: by type only, like the preview fields. */
const galleryStoredShape = {
  showInGallery: z.boolean().optional().describe('Listed on the gallery page of its domain'),
  galleryTitle: z.string().optional().describe('Public title on the gallery page'),
  galleryDescription: z.string().optional().describe('Public description on the gallery page'),
  galleryGroup: z.string().optional().describe('Group on the gallery page'),
  galleryKind: z.string().optional().describe('What the link opens, on the gallery page'),
  galleryFeatured: z.boolean().optional().describe('Shown first on the gallery page'),
};

/**
 * Full route configuration schema (from API response).
 *
 * ⚠️ A RESPONSE schema: it describes what is STORED, so it carries none of
 * the write rules (v1.37.2). A route stored before a cap, or with a legacy
 * path, must still read back; the write schemas below carry the caps.
 */
export const RouteSchema = z.object({
  path: z.string().min(1).describe('URL path pattern (e.g., "/github", "/blog/*")'),
  type: RouteTypeSchema.describe('Route handler type'),
  target: z.string().describe('Target URL or R2 object key'),
  statusCode: RedirectStatusCodeSchema.optional().describe('HTTP redirect status code'),
  preserveQuery: z.boolean().optional().default(true).describe('Preserve query params on redirect'),
  preservePath: z.boolean().optional().default(false).describe('Preserve path for wildcard routes'),
  cacheControl: z.string().optional().describe('Cache-Control header value'),
  hostHeader: z.string().optional().describe('Override Host header for proxy requests'),
  forceDownload: z
    .boolean()
    .optional()
    .default(false)
    .describe('Force browser to download instead of display inline (R2 only)'),
  bucket: R2BucketSchema.optional().describe(
    'R2 bucket for file serving (R2 only, default: "files")',
  ),
  enabled: z.boolean().optional().default(true).describe('Enable/disable route'),
  ...previewStoredShape,
  ...galleryStoredShape,
  createdAt: z.number().describe('Creation timestamp (Unix milliseconds)'),
  updatedAt: z.number().describe('Last update timestamp (Unix milliseconds)'),
});

/**
 * Schema for creating a new route
 */
export const CreateRouteInputSchema = z.object({
  path: NewRoutePathSchema.describe('URL path pattern starting with /'),
  type: RouteTypeSchema.describe('Route type: redirect, proxy, or r2'),
  target: RouteTargetSchema.describe('Target URL or R2 object key'),
  statusCode: RedirectStatusCodeSchema.optional().describe('HTTP status code (301, 302, 307, 308)'),
  preserveQuery: z.boolean().optional().default(true).describe('Preserve query params on redirect'),
  preservePath: z.boolean().optional().default(false).describe('Preserve path for wildcard routes'),
  cacheControl: RouteCacheControlSchema.optional().describe('Cache-Control header value'),
  hostHeader: RouteHostHeaderSchema.optional().describe('Override Host header for proxy requests'),
  forceDownload: z
    .boolean()
    .optional()
    .default(false)
    .describe('Force browser to download instead of display inline (R2 only)'),
  bucket: R2BucketSchema.optional().describe(
    'R2 bucket for file serving (R2 only, default: "files")',
  ),
  enabled: z.boolean().optional().default(true).describe('Enable/disable route'),
  ...previewModeShape,
  ...galleryInputShape,
  ...previewInputShape,
  ...previewCreateVideoShape,
});

/**
 * Schema for updating an existing route
 */
export const UpdateRouteInputSchema = z.object({
  type: RouteTypeSchema.optional().describe('Route type: redirect, proxy, or r2'),
  target: RouteTargetSchema.optional().describe('Target URL or R2 object key'),
  statusCode: RedirectStatusCodeSchema.optional().describe('HTTP status code (301, 302, 307, 308)'),
  preserveQuery: z.boolean().optional().describe('Preserve query params on redirect'),
  preservePath: z.boolean().optional().describe('Preserve path for wildcard routes'),
  cacheControl: RouteCacheControlSchema.optional().describe('Cache-Control header value'),
  hostHeader: RouteHostHeaderSchema.optional().describe('Override Host header for proxy requests'),
  forceDownload: z
    .boolean()
    .optional()
    .describe('Force browser to download instead of display inline (R2 only)'),
  bucket: R2BucketSchema.optional().describe('R2 bucket for file serving (R2 only)'),
  enabled: z.boolean().optional().describe('Enable/disable route'),
  ...previewModeShape,
  ...galleryInputShape,
  ...previewInputShape,
  ...previewUpdateVideoShape,
});

// =============================================================================
// Analytics Query Schemas
// =============================================================================

/**
 * Schema for analytics summary query params
 */
export const AnalyticsSummaryQuerySchema = z.object({
  domain: DomainSchema.describe('Filter by domain'),
  days: z.number().min(1).max(365).optional().default(30).describe('Time range in days'),
});

/**
 * Schema for clicks/views list query params
 */
export const AnalyticsListQuerySchema = z.object({
  domain: DomainSchema.describe('Filter by domain'),
  days: z.number().min(1).max(365).optional().default(30).describe('Time range in days'),
  limit: z.number().min(1).max(1000).optional().default(100).describe('Results per page'),
  offset: z.number().min(0).optional().default(0).describe('Pagination offset'),
  slug: z.string().optional().describe('Filter clicks by slug'),
  path: z.string().optional().describe('Filter views by path'),
  country: z
    .string()
    .length(2)
    .toUpperCase()
    .optional()
    .describe('Filter by country code (2-letter ISO)'),
});

/**
 * Schema for slug stats query params
 */
export const SlugStatsQuerySchema = z.object({
  slug: z.string().startsWith('/').describe('Link slug starting with /'),
  domain: DomainSchema.describe('Filter by domain'),
  days: z.number().min(1).max(365).optional().default(30).describe('Time range in days'),
});

// =============================================================================
// MCP Tool Input Schemas
// =============================================================================

/**
 * list_routes tool input schema
 */
export const ListRoutesInputSchema = z.object({
  domain: RequiredDomainSchema.describe(
    `Target domain whose routes are listed (e.g., 'links.example.com'). Required — one of: ${SUPPORTED_DOMAINS_LIST}.`,
  ),
  search: z.string().max(SEARCH_PARAM_MAX_LENGTH).optional().describe(ROUTE_SEARCH_DESCRIPTION),
});

/**
 * get_route tool input schema
 */
export const GetRouteInputSchema = z.object({
  path: ExistingRoutePathSchema.describe('Route path starting with /'),
  domain: RequiredDomainSchema,
});

/**
 * create_route tool input schema
 */
export const CreateRouteToolInputSchema = z.object({
  path: NewRoutePathSchema.describe('Route path starting with /'),
  type: RouteTypeSchema.describe('Route type: redirect, proxy, or r2'),
  target: RouteTargetSchema.describe('Target URL or R2 key'),
  statusCode: mcpNumber(z.number())
    .optional()
    .describe('HTTP status (301/302/307/308) for redirects'),
  preserveQuery: mcpBoolean()
    .optional()
    .default(true)
    .describe('Preserve query params on redirect'),
  preservePath: mcpBoolean()
    .optional()
    .default(false)
    .describe('Preserve path for wildcard routes'),
  cacheControl: RouteCacheControlSchema.optional().describe('Cache-Control header'),
  hostHeader: RouteHostHeaderSchema.optional().describe('Override Host header for proxy requests'),
  forceDownload: mcpBoolean()
    .optional()
    .default(false)
    .describe('Force browser to download instead of display inline (R2 only)'),
  bucket: R2BucketSchema.optional().describe(
    'R2 bucket for file serving (R2 only, default: "files")',
  ),
  ...previewModeShape,
  ...galleryToolInputShape,
  ...previewInputShape,
  previewVideoWidth: mcpNumber(PreviewVideoDimensionSchema)
    .optional()
    .describe(PREVIEW_FIELD_DESCRIPTIONS.previewVideoWidth),
  previewVideoHeight: mcpNumber(PreviewVideoDimensionSchema)
    .optional()
    .describe(PREVIEW_FIELD_DESCRIPTIONS.previewVideoHeight),
  domain: RequiredDomainSchema,
  acknowledgeCredentialTarget: AcknowledgeCredentialTargetToolSchema,
});

/**
 * update_route tool input schema
 */
export const UpdateRouteToolInputSchema = z.object({
  path: ExistingRoutePathSchema.describe('Route path to update'),
  type: RouteTypeSchema.optional().describe('New route type'),
  target: RouteTargetSchema.optional().describe('New target URL or R2 key'),
  statusCode: mcpNumber(z.number()).optional().describe('New HTTP status code'),
  preserveQuery: mcpBoolean().optional().describe('New preserve query setting'),
  preservePath: mcpBoolean().optional().describe('New preserve path setting'),
  cacheControl: RouteCacheControlSchema.optional().describe('New Cache-Control header'),
  hostHeader: RouteHostHeaderSchema.optional().describe(
    'New Host header override for proxy routes',
  ),
  forceDownload: mcpBoolean().optional().describe('New force download setting (R2 only)'),
  bucket: R2BucketSchema.optional().describe('R2 bucket for file serving (R2 only)'),
  ...previewModeShape,
  ...galleryToolInputShape,
  ...previewInputShape,
  previewVideoWidth: mcpNumber(PreviewVideoDimensionSchema)
    .nullable()
    .optional()
    .describe(`${PREVIEW_FIELD_DESCRIPTIONS.previewVideoWidth}; null clears`),
  previewVideoHeight: mcpNumber(PreviewVideoDimensionSchema)
    .nullable()
    .optional()
    .describe(`${PREVIEW_FIELD_DESCRIPTIONS.previewVideoHeight}; null clears`),
  domain: RequiredDomainSchema,
  acknowledgeCredentialTarget: AcknowledgeCredentialTargetToolSchema,
});

/**
 * The `recover_invalid` flag of delete_route (v1.38.0), with the same wording
 * in the tool catalogue: the exact-key recovery of an unreadable record.
 */
export const RECOVER_INVALID_DESCRIPTION =
  'Delete the record stored at exactly this path, only when it cannot be read: the recovery for a record list_routes marks as unreadable. The path is used exactly as listed, never normalised, and a readable route is refused.';

/**
 * delete_route tool input schema
 */
export const DeleteRouteInputSchema = z
  .object({
    path: z.string().describe('Route path to delete'),
    domain: RequiredDomainSchema,
    recover_invalid: mcpBoolean().optional().describe(RECOVER_INVALID_DESCRIPTION),
  })
  .superRefine((input, ctx) => {
    // A recovery names a stored key exactly as listed (a legacy key may hold
    // `?` or capitals), so its path is only checked for its leading slash;
    // an ordinary delete takes the route-path rules (v1.38.0)
    if (input.recover_invalid === true) {
      if (!input.path.startsWith('/')) {
        ctx.addIssue({ code: 'custom', path: ['path'], message: 'Path must start with /' });
      }
      return;
    }
    for (const issue of ExistingRoutePathSchema.safeParse(input.path).error?.issues ?? []) {
      ctx.addIssue({ code: 'custom', path: ['path'], message: issue.message });
    }
  });

/**
 * toggle_route tool input schema
 */
export const ToggleRouteInputSchema = z.object({
  path: ExistingRoutePathSchema.describe('Route path to toggle'),
  // `mcpBoolean()` parses string args correctly: "false" → false. This field was
  // a bare `z.boolean()`, so a stringified argument was refused outright rather
  // than misread — safe, but the caller never learned why. Real booleans pass
  // through; unrecognised values are still rejected.
  enabled: mcpBoolean().describe('Enable (true) or disable (false) the route'),
  domain: RequiredDomainSchema,
  acknowledgeCredentialTarget: AcknowledgeCredentialTargetToolSchema,
});

/**
 * migrate_route tool input schema (v1.38.0: the MCP server validates every
 * call against a shared schema, so this tool has one too)
 */
export const MigrateRouteToolInputSchema = z.object({
  oldPath: ExistingRoutePathSchema.describe('Current route path'),
  // A path the move introduces: well-formed Unicode too
  newPath: NewRoutePathSchema.describe('New route path'),
  domain: RequiredDomainSchema,
});

/**
 * transfer_route tool input schema (v1.38.0). Both domains are required and
 * never defaulted: a transfer deletes the route from the source.
 */
export const TransferRouteToolInputSchema = z.object({
  // A new path on the destination, and it travels in the request's JSON body,
  // where the lookup would use the raw key: well-formed Unicode too. The
  // U+FFFD form of such a path passes and reaches the key a stored one is
  // held under, so that rule makes no route untransferable. A wildcard deeper
  // than MAX_WILDCARD_DEPTH is refused: move it to a shorter path first.
  path: NewRoutePathSchema.describe('Route path (stays the same on the destination domain)'),
  from_domain: RequiredDomainSchema,
  to_domain: RequiredDomainSchema,
  acknowledgeCredentialTarget: AcknowledgeCredentialTargetToolSchema,
});

/** list_buckets takes no arguments; anything sent is ignored. */
export const ListBucketsInputSchema = z.object({});

/**
 * The longest `search` the analytics summary takes: the API refuses a longer
 * one (`src/routes/analytics.ts`), so the MCP tool and its catalogue entry
 * carry the same cap (v1.47.0).
 */
export const ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH = 500;

/**
 * get_analytics_summary tool input schema
 */
export const GetAnalyticsSummaryInputSchema = z.object({
  domain: OptionalDomainSchema,
  days: mcpNumber(z.number().min(1).max(365)).optional().default(30).describe('Time range in days'),
  // The summary endpoint's own filters (v1.47.0), with its limits
  country: z.string().length(2).optional().describe('Filter by country code'),
  // Trimmed before the cap, as the API does, so both check the same value
  search: z
    .string()
    .trim()
    .max(ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH)
    .optional()
    .describe('Search domain, path, target, or referrer'),
  include_monitoring: mcpBoolean()
    .optional()
    .default(false)
    .describe('Include monitoring traffic (Cloudflare Health Checks)'),
});

/**
 * get_clicks tool input schema
 */
export const GetClicksInputSchema = z.object({
  domain: OptionalDomainSchema,
  days: mcpNumber(z.number().min(1).max(365)).optional().default(30).describe('Time range in days'),
  limit: mcpNumber(z.number().min(1).max(100)).optional().default(50).describe('Results per page'),
  offset: mcpNumber(z.number().min(0)).optional().default(0).describe('Pagination offset'),
  slug: z.string().optional().describe('Filter by specific slug'),
  country: z.string().length(2).optional().describe('Filter by country code'),
});

/**
 * get_views tool input schema
 */
export const GetViewsInputSchema = z.object({
  domain: OptionalDomainSchema,
  days: mcpNumber(z.number().min(1).max(365)).optional().default(30).describe('Time range in days'),
  limit: mcpNumber(z.number().min(1).max(100)).optional().default(50).describe('Results per page'),
  offset: mcpNumber(z.number().min(0)).optional().default(0).describe('Pagination offset'),
  path: z.string().optional().describe('Filter by specific path'),
  country: z.string().length(2).optional().describe('Filter by country code'),
});

/**
 * get_slug_stats tool input schema
 */
export const GetSlugStatsInputSchema = z.object({
  slug: z.string().startsWith('/').describe("Link slug (e.g., '/linkedin')"),
  domain: RequiredDomainSchema.describe(
    `Domain the slug belongs to. Required — the same slug can exist on several domains. One of: ${SUPPORTED_DOMAINS_LIST}.`,
  ),
  days: mcpNumber(z.number().min(1).max(365)).optional().default(30).describe('Time range in days'),
});

// =============================================================================
// Routes List Query Schema
// =============================================================================

/**
 * Query parameters for listing routes with search and pagination
 */
export const RoutesListQuerySchema = z.object({
  // Whole numbers only: GET /api/routes refuses an invalid query (400) and
  // never falls back to an unfiltered list (v1.38.0)
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  offset: z.coerce.number().int().min(0).default(0),
  // A sanity bound (v1.38.0); matching itself reads the first 200 units (search.ts)
  search: z.string().max(SEARCH_PARAM_MAX_LENGTH).optional(),
  type: z.enum(['redirect', 'proxy', 'r2']).optional(),
  enabled: z.enum(['true', 'false']).optional(),
});

// =============================================================================
// R2 Storage Schemas
// =============================================================================

export const AllR2BucketSchema = z.enum(ALL_R2_BUCKETS);

export const R2ListObjectsInputSchema = z.object({
  bucket: AllR2BucketSchema.describe('R2 bucket name'),
  prefix: z.string().optional().describe('Filter objects by key prefix'),
  cursor: z.string().optional().describe('Pagination cursor from a previous truncated response'),
  limit: mcpNumber(z.number().min(1).max(1000))
    .optional()
    .describe('Maximum objects to return (default: 100, max: 1000)'),
  delimiter: z.string().optional().describe('Delimiter for directory-like grouping (default: "/")'),
});

export const R2UploadInputSchema = z
  .object({
    bucket: R2BucketSchema.describe('R2 bucket name (read-write only)'),
    key: z.string().min(1).describe('Object key (path) within the bucket'),
    file_path: z.string().min(1).optional().describe('Absolute path to a local file to upload'),
    content_base64: z
      .string()
      .min(1)
      .optional()
      .describe('Base64-encoded file content (mutually exclusive with file_path)'),
    content_type: z
      .string()
      .min(1)
      .optional()
      .describe('MIME type (auto-detected from key extension if omitted)'),
    overwrite: mcpBoolean()
      .optional()
      .describe('Overwrite if object already exists (default: false)'),
  })
  .refine(data => data.file_path || data.content_base64, {
    message: 'Provide either file_path or content_base64',
  })
  .refine(data => !(data.file_path && data.content_base64), {
    message: 'Provide either file_path or content_base64, not both',
  });

export const R2RenameInputSchema = z.object({
  bucket: R2BucketSchema.describe('R2 bucket name (read-write only)'),
  old_key: z.string().min(1).describe('Current object key (path)'),
  new_key: z.string().min(1).describe('New object key (path)'),
});

export const R2MoveInputSchema = z.object({
  bucket: R2BucketSchema.describe('Source R2 bucket name (read-write only)'),
  key: z.string().min(1).describe('Object key to move'),
  destination_bucket: R2BucketSchema.describe('Destination R2 bucket name (read-write only)'),
  destination_key: z
    .string()
    .optional()
    .describe('New key in destination bucket (defaults to original key)'),
});

export const R2UpdateMetadataInputSchema = z.object({
  bucket: R2BucketSchema.describe('R2 bucket name (read-write only)'),
  key: z.string().min(1).describe('Object key (path) to update metadata for'),
  content_type: z.string().optional().describe('New Content-Type'),
  cache_control: z.string().optional().describe('New Cache-Control header'),
  content_disposition: z.string().optional().describe('New Content-Disposition'),
});

/**
 * REST request BODIES for the storage write endpoints — `POST /:bucket/rename`,
 * `POST /:bucket/move` and `PUT /:bucket/metadata/:key`. Distinct from the
 * `*InputSchema` MCP tool shapes above, which are snake_case and carry the
 * bucket and key the REST API takes from the URL.
 *
 * ⚠️ They gate TYPES only, on purpose. The Worker's handlers keep their own
 * emptiness, key-format (`validateR2Key`) and bucket checks, so no length,
 * pattern or enum is repeated here — a second copy would only drift. An
 * undeclared key is refused by the handler, which compares the body with the
 * schema's `shape` (`refuseUnknownFields`, `src/utils/known-fields.ts`).
 */
export const R2RenameRequestSchema = z.object({
  oldKey: z.string(),
  newKey: z.string(),
});

export const R2MoveRequestSchema = z.object({
  key: z.string(),
  destinationBucket: z.string(),
  // `null` reads the same as absent: keep the source key in the destination.
  destinationKey: z.string().nullish(),
});

export const R2UpdateMetadataRequestSchema = z.object({
  contentType: z.string().optional(),
  cacheControl: z.string().optional(),
  contentDisposition: z.string().optional(),
  // Only this version of the object is changed
  expectedVersion: z.string().optional(),
});

/**
 * Request body of `PUT /:bucket/comment/:key`. The field is REQUIRED: a string
 * sets the note, `null` or an empty string clears it, and a missing field is
 * refused rather than read as "clear". The length ceiling is the one
 * {@link CommentSchema} already applied on this endpoint.
 */
export const R2UpdateCommentRequestSchema = z.object({
  comment: CommentSchema.nullable(),
  // Only this note is changed; null: only while there is none. Stored text, so
  // its length is not judged here
  expectedComment: z.string().nullish(),
});

/**
 * update_object_comment tool input schema (v1.30.0). The `comment` field is REQUIRED — send null (or an empty string)
 * to clear the note. Mirrors the explicit-set semantics of
 * PUT /api/storage/:bucket/comment/:key, which rejects a missing field rather
 * than treating absence as "clear".
 */
export const R2UpdateCommentInputSchema = z.object({
  bucket: R2BucketSchema.describe('R2 bucket name (read-write only)'),
  key: z.string().min(1).describe('Object key (path) to set the comment on'),
  comment: CommentSchema.nullable().describe(
    'Free-text note/comment for the file (max 1000 chars). Pass null or an empty string to clear.',
  ),
});

export type R2UpdateCommentInput = z.infer<typeof R2UpdateCommentInputSchema>;

export const R2ObjectKeyInputSchema = z.object({
  bucket: AllR2BucketSchema.describe('R2 bucket name'),
  key: z.string().min(1).describe('Object key (path) within the bucket'),
});

/** `purge_cache`: a read-only bucket is served at no address, so none is taken. */
export const R2PurgeCacheInputSchema = z.object({
  bucket: R2BucketSchema.describe('R2 bucket name (read-write only)'),
  key: z.string().min(1).describe('Object key (path) to purge cache for'),
});

export const R2GetObjectInputSchema = z.object({
  bucket: AllR2BucketSchema.describe('R2 bucket name'),
  key: z.string().min(1).describe('Object key (path) within the bucket'),
  metadata_only: mcpBoolean()
    .optional()
    .describe('If true, return only metadata without downloading content (default: false)'),
});

export const R2DeleteObjectInputSchema = z.object({
  bucket: R2BucketSchema.describe('R2 bucket name (read-write only)'),
  key: z.string().min(1).describe('Object key (path) to delete'),
});

// =============================================================================
// Inferred Types
// =============================================================================

export type Route = z.infer<typeof RouteSchema>;
export type CreateRouteInput = z.infer<typeof CreateRouteInputSchema>;
export type UpdateRouteInput = z.infer<typeof UpdateRouteInputSchema>;
export type RoutesListQuery = z.infer<typeof RoutesListQuerySchema>;
export type ListRoutesInput = z.infer<typeof ListRoutesInputSchema>;
export type GetRouteInput = z.infer<typeof GetRouteInputSchema>;
export type CreateRouteToolInput = z.infer<typeof CreateRouteToolInputSchema>;
export type UpdateRouteToolInput = z.infer<typeof UpdateRouteToolInputSchema>;
export type DeleteRouteInput = z.infer<typeof DeleteRouteInputSchema>;
export type ToggleRouteInput = z.infer<typeof ToggleRouteInputSchema>;
export type GetAnalyticsSummaryInput = z.infer<typeof GetAnalyticsSummaryInputSchema>;
export type GetClicksInput = z.infer<typeof GetClicksInputSchema>;
export type GetViewsInput = z.infer<typeof GetViewsInputSchema>;
export type GetSlugStatsInput = z.infer<typeof GetSlugStatsInputSchema>;
export type R2ListObjectsInput = z.infer<typeof R2ListObjectsInputSchema>;
export type R2UploadInput = z.infer<typeof R2UploadInputSchema>;
export type R2RenameInput = z.infer<typeof R2RenameInputSchema>;
export type R2MoveInput = z.infer<typeof R2MoveInputSchema>;
export type R2UpdateMetadataInput = z.infer<typeof R2UpdateMetadataInputSchema>;
export type R2ObjectKeyInput = z.infer<typeof R2ObjectKeyInputSchema>;
export type R2GetObjectInput = z.infer<typeof R2GetObjectInputSchema>;
export type R2DeleteObjectInput = z.infer<typeof R2DeleteObjectInputSchema>;

// =============================================================================
// Audit Log Schemas
// =============================================================================

/**
 * Audit action type schema - single source of truth for all audit actions
 */
export const AuditActionSchema = z.enum([
  'create',
  'update',
  'delete',
  'toggle',
  'seed',
  'migrate',
  'transfer',
  'r2_upload',
  'r2_delete',
  'r2_rename',
  'r2_metadata_update',
  'r2_move',
  'r2_replace',
  'r2_cache_purge',
  'r2_comment_update',
  // A backup read through the Storage page, the API or MCP
  'r2_download',
  'feedback_create',
  'feedback_triage',
  'feedback_delete',
  // v1.30.0 — QR codes
  'qr_create',
  'qr_update',
  'qr_delete',
  // v1.28.0 — external R2 operations audit capture. Kept separate from the
  // semantic r2_* actions above because R2 event notifications cannot
  // distinguish upload vs replace vs move; the raw event action lives in
  // `details`.
  'r2_object_create',
  'r2_object_delete',
  'cf_config_change',
  // A link gallery's switches (src/routes/gallery.ts)
  'gallery_settings_update',
]);
export type AuditAction = z.infer<typeof AuditActionSchema>;

/**
 * Which pipeline recorded an audit entry (v1.28.0):
 *  - 'bifrost'  — Bifrost dashboard/MCP/API write sites (default)
 *  - 'r2_event' — R2 event notification consumer (external object mutations;
 *    no actor identity available at platform level)
 *  - 'cf_audit' — Cloudflare account audit-log poller (control-plane changes
 *    with the real Cloudflare actor)
 */
export const AuditSourceSchema = z.enum(['bifrost', 'r2_event', 'cf_audit']);
export type AuditSource = z.infer<typeof AuditSourceSchema>;

/**
 * Audit log entry schema. `action` and `source` are plain strings, not the
 * enums: a row can come from a newer Worker (or one since rolled back), and one
 * value this build does not know must not make the whole page unreadable.
 */
export const AuditLogSchema = z.object({
  id: z.number(),
  domain: z.string(),
  action: z.string(),
  actorLogin: z.string().nullable(),
  actorName: z.string().nullable(),
  path: z.string().nullable(),
  details: z.string().nullable(),
  ipAddress: z.string().nullable(),
  source: z.string(),
  createdAt: z.number(),
});

// =============================================================================
// list_audit_logs (v1.50.0)
// =============================================================================

/** Longest `actor` filter list_audit_logs takes: an email address's limit. */
export const AUDIT_ACTOR_FILTER_MAX_LENGTH = 320;
/** Longest `path` filter list_audit_logs takes. */
export const AUDIT_PATH_FILTER_MAX_LENGTH = 512;
/** Highest `offset` list_audit_logs takes. */
export const AUDIT_OFFSET_MAX = 10_000;
/**
 * The refusal of an `actor` or `path` filter holding an unpaired surrogate:
 * `URLSearchParams` would send U+FFFD in its place, so the search would
 * silently run for a different value. Fixed text; never the value.
 */
export const AUDIT_FILTER_ILL_FORMED_MESSAGE = 'must be well-formed text (no unpaired surrogate)';

/**
 * The refusal of an `actor` filter that is empty or only whitespace (v1.51.0):
 * the actor is an exact match, so it is sent as given and never trimmed.
 */
export const AUDIT_FILTER_BLANK_MESSAGE = 'must not be blank';

/** Most entries list_audit_logs asks for, and the most a page it accepts may hold. */
export const AUDIT_PAGE_MAX_ITEMS = 100;

/**
 * list_audit_logs tool input schema (v1.50.0): who changed what, and when.
 *
 * `domain` is an optional SCOPE like the other analytics tools' (omitted = all
 * domains, never a default). `limit` stops at 100, tighter than the API's
 * 1000, so one answer stays readable in an AI client's context. The handler
 * always sends `days`, `limit` and `offset`, so the defaults here are the
 * ones the API applies. The three are whole numbers: a fraction is refused
 * before any request, rather than reaching the API's query. Like every MCP
 * numeric field they also take their decimal-text form, read by
 * {@link mcpWholeNumber}: text with a fraction part other than zeros is
 * refused as it is written, never rounded to a whole number first.
 */
export const ListAuditLogsInputSchema = z.object({
  domain: OptionalDomainSchema,
  action: AuditActionSchema.optional().describe('Only entries of this action'),
  // The actor is an exact match on the recorded login, so it is sent exactly
  // as given, never trimmed (v1.51.0); a value that is only whitespace is
  // refused rather than sent
  actor: z
    .string()
    .min(1)
    .max(AUDIT_ACTOR_FILTER_MAX_LENGTH)
    .refine(value => value.trim() !== '', { message: AUDIT_FILTER_BLANK_MESSAGE })
    // `hasLoneSurrogate` is `!isWellFormed()`; isWellFormed is not in the
    // dashboard's build target, which imports this module
    .refine(value => !hasLoneSurrogate(value), { message: AUDIT_FILTER_ILL_FORMED_MESSAGE })
    .optional()
    .describe(
      'Only entries by this actor login, matched exactly as given (not trimmed; whitespace only is refused)',
    ),
  path: z
    .string()
    .trim()
    .min(1)
    .max(AUDIT_PATH_FILTER_MAX_LENGTH)
    .refine(value => !hasLoneSurrogate(value), { message: AUDIT_FILTER_ILL_FORMED_MESSAGE })
    .optional()
    .describe(
      "Only entries whose path contains this text, matched literally; case-insensitive for ASCII letters only. Also matches a migrate entry's old path, and the old place of a renamed or moved file",
    ),
  source: AuditSourceSchema.optional().describe('Only entries recorded by this pipeline'),
  days: mcpWholeNumber(z.number().int().min(1).max(365))
    .optional()
    .default(30)
    .describe('Time range in days'),
  limit: mcpWholeNumber(z.number().int().min(1).max(AUDIT_PAGE_MAX_ITEMS))
    .optional()
    .default(50)
    .describe('Entries per page'),
  offset: mcpWholeNumber(z.number().int().min(0).max(AUDIT_OFFSET_MAX))
    .optional()
    .default(0)
    .describe('Pagination offset'),
});
export type ListAuditLogsInput = z.infer<typeof ListAuditLogsInputSchema>;

/**
 * The attribution fields of one audit entry (v1.50.0). A Zod object keeps
 * only the keys it names, so `ipAddress` (and any column added later) is
 * dropped at the boundary. `action`, `source` and `domain` are plain strings
 * here, not the enums: a stored row is data, and one unexpected value must
 * not make the whole page unreadable. The numbers are bounded: `id` a
 * positive integer, `createdAt` a finite number (Zod 4's `z.number()` refuses
 * Infinity and NaN).
 */
const AuditLogAttributionFieldsSchema = z.object({
  id: z.number().int().positive(),
  domain: z.string(),
  action: z.string(),
  path: z.string().nullable(),
  source: z.string(),
  createdAt: z.number(),
  actorLogin: z.string().nullable(),
  actorName: z.string().nullable(),
});

/**
 * Longest `details` text {@link auditMovedFrom} parses, in UTF-16 code units
 * (v1.51.0). The largest move entry the Worker writes under today's limits
 * is a `migrate` that also edited the route: its `details` holds the route
 * and the record before the edit, each within `MAX_ROUTE_RECORD_BYTES`
 * (64 KiB) of JSON, plus the edit, both paths and any acknowledged
 * credential parameters, so normally about 130 Ki units (a UTF-16 length never
 * exceeds the UTF-8 byte length). The ceiling bounds the parse work per row.
 * An entry whose `details` is longer (one written before the record limit,
 * say) is not parsed: it shows no "moved from", and it is still returned and
 * still found by the path search.
 */
export const AUDIT_DETAILS_PARSE_MAX_LENGTH = 256 * 1024;

/**
 * Longest `movedFrom` prefix kept at the client boundary, in code points
 * (v1.51.0). A longer value is cut to its first this many code points (never
 * through a surrogate pair), so the tool still receives it and caps it as it
 * caps `path`; this bound only limits what travels past the boundary.
 */
export const AUDIT_MOVED_FROM_KEPT_LENGTH = 4096;

/**
 * The `details` keys read per action; no other key, no other action. A file is named by
 * its bucket and key, joined as its `path` is.
 */
const MOVED_FROM_KEYS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  migrate: ['oldPath'],
  transfer: ['fromDomain'],
  r2_rename: ['bucket', 'oldKey'],
  r2_move: ['sourceBucket', 'key'],
});

/**
 * Where a moved route or file came from, read from an audit entry's untrusted
 * `details`: the `oldPath` of a `migrate` entry, the `fromDomain` of a
 * `transfer` entry, the old bucket and key of an `r2_rename` or `r2_move`
 * entry, and nothing else. `details` must be text of at most
 * {@link AUDIT_DETAILS_PARSE_MAX_LENGTH} units that parses (inside
 * try/catch) to a plain object holding each key as an OWN property, whose
 * value is a string. A value over {@link AUDIT_MOVED_FROM_KEPT_LENGTH} code
 * points is cut to that many first, and the value is used only if the kept
 * prefix is not blank, so this boundary alone decides presence and anything
 * it returns is non-blank. Anything else is undefined: this is display,
 * never an access decision, so it fails soft and keeps nothing about the
 * failure.
 */
export function auditMovedFrom(action: string, details: unknown): string | undefined {
  const keys = ownEntry(MOVED_FROM_KEYS, action);
  if (keys === undefined || typeof details !== 'string') return undefined;
  if (details.length > AUDIT_DETAILS_PARSE_MAX_LENGTH) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(details);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const values: unknown[] = keys.map(key =>
    Object.hasOwn(parsed, key) ? (parsed as Record<string, unknown>)[key] : undefined,
  );
  if (!values.every(each => typeof each === 'string')) return undefined;
  const value = values.join('/');
  // Cut first, to a bounded prefix on a code-point boundary (Array.from
  // splits by code point), then decide presence on what is KEPT
  const codePoints = Array.from(value);
  const kept =
    codePoints.length > AUDIT_MOVED_FROM_KEPT_LENGTH
      ? codePoints.slice(0, AUDIT_MOVED_FROM_KEPT_LENGTH).join('')
      : value;
  return kept.trim() === '' ? undefined : kept;
}

/** One audit entry as the MCP layer sees it: the attribution fields, and `movedFrom` on a move entry. */
export type AuditLogAttribution = z.output<typeof AuditLogAttributionFieldsSchema> & {
  movedFrom?: string;
};

/**
 * One audit entry as the MCP layer may see it (v1.50.0): attribution only.
 * The client method that parses the API's answer with it drops `ipAddress`
 * and the raw `details` blob at the boundary; neither ever reaches a tool
 * handler. Since v1.51.0 `details` is read here once, for one named value on
 * a move entry only ({@link auditMovedFrom}), and then dropped: the output
 * carries `movedFrom` when one is found, and never `details` itself.
 * `details` is accepted as anything, so a strange value never fails the page.
 */
export const AuditLogAttributionSchema = AuditLogAttributionFieldsSchema.extend({
  details: z.unknown().optional(),
}).transform(({ details, ...entry }): AuditLogAttribution => {
  const movedFrom = auditMovedFrom(entry.action, details);
  return movedFrom === undefined ? entry : { ...entry, movedFrom };
});

/**
 * A page of attribution-only audit entries with the API's pagination meta,
 * bounded: at most {@link AUDIT_PAGE_MAX_ITEMS} entries, and the meta's
 * counts non-negative integers. The client method also refuses a page
 * holding more entries than the `limit` it asked for.
 */
export const AuditLogAttributionPageSchema = z.object({
  items: z.array(AuditLogAttributionSchema).max(AUDIT_PAGE_MAX_ITEMS),
  meta: z.object({
    total: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    hasMore: z.boolean(),
  }),
});
export type AuditLogAttributionPage = z.infer<typeof AuditLogAttributionPageSchema>;
