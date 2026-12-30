/**
 * Tool definitions for Bifrost
 *
 * These definitions are used by both the MCP server and Claude API.
 * They provide a unified interface for tool discovery and validation.
 */

// Single source for the wording — the Zod tool schemas describe the same flag,
// and a drifted description is a drifted instruction to an agent.
import {
  GALLERY_DESCRIPTION_MAX_LENGTH,
  GALLERY_GROUPS,
  GALLERY_KINDS,
  GALLERY_TITLE_MAX_LENGTH,
} from './gallery.js';
import {
  PREVIEW_DESCRIPTION_MAX_LENGTH,
  PREVIEW_IMAGE_KEY_MAX_LENGTH,
  PREVIEW_MODES,
  PREVIEW_TITLE_MAX_LENGTH,
  PREVIEW_VIDEO_DIMENSION_MAX,
} from './link-preview.js';
import { CREATE_QR_PAYLOAD_DESCRIPTION, UPDATE_QR_PAYLOAD_DESCRIPTION } from './qr.js';
import {
  ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
  ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH,
  AUDIT_ACTOR_FILTER_MAX_LENGTH,
  AUDIT_OFFSET_MAX,
  AUDIT_PAGE_MAX_ITEMS,
  AUDIT_PATH_FILTER_MAX_LENGTH,
  AuditActionSchema,
  AuditSourceSchema,
  GALLERY_FIELD_DESCRIPTIONS,
  MAX_CACHE_CONTROL_LENGTH,
  MAX_HOST_HEADER_LENGTH,
  MAX_ROUTE_TARGET_LENGTH,
  MAX_WILDCARD_DEPTH,
  PREVIEW_FIELD_DESCRIPTIONS,
  PREVIEW_MODE_DESCRIPTION,
  RECOVER_INVALID_DESCRIPTION,
} from './schemas.js';
import {
  LIST_QRS_TOOL_DESCRIPTION,
  LIST_ROUTES_TOOL_DESCRIPTION,
  QR_SEARCH_DESCRIPTION,
  ROUTE_SEARCH_DESCRIPTION,
  SEARCH_PARAM_MAX_LENGTH,
} from './search.js';
import { ALL_R2_BUCKETS, R2_BUCKETS, SUPPORTED_DOMAINS, SUPPORTED_DOMAINS_LIST } from './types.js';

/**
 * JSON Schema property definition
 */
export interface JsonSchemaProperty {
  /** JSON Schema type — a string, or an array for nullable fields (v1.30.0). */
  type: string | string[];
  description?: string;
  enum?: (string | number)[];
  default?: unknown;
  minimum?: number;
  maximum?: number;
  /** Shortest accepted string (v1.37.1: the QR `linkedRoute` path). */
  minLength?: number;
  /** Longest accepted string (v1.37.2: the route write limits). */
  maxLength?: number;
  /** ECMA-262 regular expression the string must match (v1.37.1). */
  pattern?: string;
  /** Nested object fields (the QR tools' `linkedRoute`). */
  properties?: Record<string, JsonSchemaProperty>;
  required?: string[];
}

/**
 * JSON Schema for tool input
 */
export interface JsonSchemaObject {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required?: string[];
}

/**
 * Base tool definition
 */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonSchemaObject;
}

/** Two rules that otherwise only the 400 would tell. */
const WILDCARD_DEPTH_NOTE = `A wildcard has at most ${MAX_WILDCARD_DEPTH} segments before /*.`;
const REDIRECT_TARGET_NOTE = 'A redirect target begins with https://, http://, mailto: or tel:.';

/**
 * Domain property schemas — one per meaning (v1.35.0). There is no default
 * domain anywhere: the seven route tools, the six QR tools and get_slug_stats
 * all list `domain` under `required`, and transfer_route requires both of its
 * domains. Only the four analytics tools keep it optional, where omitting it
 * means all domains. Every variant goes through one factory so none can ship
 * without the enum, and shared/src/tools.test.ts pins the catalog contract.
 */
const domainProperty = (description: string): JsonSchemaProperty => ({
  type: 'string',
  description,
  enum: [...SUPPORTED_DOMAINS],
});

/** Route tools: required everywhere, never defaulted. */
const routeDomainProperty = domainProperty(
  `Target domain (e.g., 'links.example.com'). Required — one of: ${SUPPORTED_DOMAINS_LIST}.`,
);

/** Analytics: an optional scope — omitted means all domains. */
const analyticsDomainProperty = domainProperty(
  `Domain to scope the results to. Omit for all domains. One of: ${SUPPORTED_DOMAINS_LIST}.`,
);

/** get_slug_stats: required — the same slug can exist on several domains. */
const slugStatsDomainProperty = domainProperty(
  `Domain the slug belongs to. Required — the same slug can exist on several domains. One of: ${SUPPORTED_DOMAINS_LIST}.`,
);

/** QR tools: selects the QR's domain namespace — required, never defaulted. */
const qrDomainProperty = domainProperty(
  `Domain namespace the QR belongs to. Required — one of: ${SUPPORTED_DOMAINS_LIST}.`,
);

/**
 * create_qr / update_qr `linkedRoute`: `{ domain, path }`, with the domain
 * enumerated like every other domain field. The QR handlers also require it
 * to be the QR code's own domain.
 */
const linkedRouteProperty = (description: string): JsonSchemaProperty => ({
  type: 'object',
  description,
  properties: {
    domain: domainProperty(
      `Domain of the linked route: the QR code's own domain. One of: ${SUPPORTED_DOMAINS_LIST}.`,
    ),
    // Looser than the server: the catalogue states only the shape (v1.37.1),
    // while QRLinkedRouteInputSchema also applies the route path rules and the
    // route key limit (shared/src/tools.test.ts checks both)
    path: {
      type: 'string',
      description: 'Path of the linked route, starting with /',
      minLength: 1,
      pattern: '^/',
    },
  },
  required: ['domain', 'path'],
});

/** get_route_qr: selects the ROUTE TABLE searched — required, never defaulted. */
const routeQrDomainProperty = domainProperty(
  `Domain whose route table is searched for the path. Required — one of: ${SUPPORTED_DOMAINS_LIST}.`,
);

/** transfer_route: both required, never defaulted — a transfer deletes the route from the source. */
const sourceDomainProperty = domainProperty(
  `Source domain — required, never defaulted (a transfer deletes the route from the source, so the source is never guessed). One of: ${SUPPORTED_DOMAINS_LIST}.`,
);
const destinationDomainProperty = domainProperty(
  `Destination domain — required, never defaulted. One of: ${SUPPORTED_DOMAINS_LIST}.`,
);

/**
 * The link-preview properties of create_route and update_route (v1.48.0).
 * The image's pixel size is not among them: the Worker reads it from the
 * image. `nullableVideo` (update_route): a video size is cleared with null.
 * The image bucket has no enum: the buckets that may hold an image are the
 * deployment's own configuration (`R2_BUCKET_CUSTOM_DOMAINS`), checked by the
 * server.
 */
function previewProperties(nullableVideo: boolean): Record<string, JsonSchemaProperty> {
  const videoType = nullableVideo ? ['integer', 'null'] : 'integer';
  const clears = nullableVideo ? '; null clears' : '';
  return {
    previewMode: {
      type: 'string',
      description: PREVIEW_MODE_DESCRIPTION,
      enum: ['', ...PREVIEW_MODES],
    },
    previewTitle: {
      type: 'string',
      description: PREVIEW_FIELD_DESCRIPTIONS.previewTitle,
      maxLength: PREVIEW_TITLE_MAX_LENGTH,
    },
    previewDescription: {
      type: 'string',
      description: PREVIEW_FIELD_DESCRIPTIONS.previewDescription,
      maxLength: PREVIEW_DESCRIPTION_MAX_LENGTH,
    },
    previewImageBucket: {
      type: 'string',
      description: PREVIEW_FIELD_DESCRIPTIONS.previewImageBucket,
    },
    previewImageKey: {
      type: 'string',
      description: PREVIEW_FIELD_DESCRIPTIONS.previewImageKey,
      maxLength: PREVIEW_IMAGE_KEY_MAX_LENGTH,
    },
    previewVideoWidth: {
      type: videoType,
      description: `${PREVIEW_FIELD_DESCRIPTIONS.previewVideoWidth}${clears}`,
      minimum: 1,
      maximum: PREVIEW_VIDEO_DIMENSION_MAX,
    },
    previewVideoHeight: {
      type: videoType,
      description: `${PREVIEW_FIELD_DESCRIPTIONS.previewVideoHeight}${clears}`,
      minimum: 1,
      maximum: PREVIEW_VIDEO_DIMENSION_MAX,
    },
  };
}

/**
 * Whose name a row carries (v1.50.0): the actor recorded when the change was
 * made. The Worker reads the `Tailscale-User-Login` and `Tailscale-User-Name`
 * request headers after the admin key is checked (`getActorInfo`, falling
 * back to `api-key`). The dashboard's nginx sets them from Tailscale Serve
 * only in the Serve image and sends none otherwise; a request sent directly
 * with the admin key carries whatever headers its caller sent.
 */
export const AUDIT_ACTOR_NOTE =
  'The actor is as recorded when the change was made: a change sent directly with the admin key carries the login its caller declared.';

/** The gallery properties of create_route and update_route. */
const galleryProperties: Record<string, JsonSchemaProperty> = {
  showInGallery: { type: 'boolean', description: GALLERY_FIELD_DESCRIPTIONS.showInGallery },
  galleryTitle: {
    type: 'string',
    description: GALLERY_FIELD_DESCRIPTIONS.galleryTitle,
    maxLength: GALLERY_TITLE_MAX_LENGTH,
  },
  galleryDescription: {
    type: 'string',
    description: GALLERY_FIELD_DESCRIPTIONS.galleryDescription,
    maxLength: GALLERY_DESCRIPTION_MAX_LENGTH,
  },
  galleryGroup: {
    type: 'string',
    description: GALLERY_FIELD_DESCRIPTIONS.galleryGroup,
    enum: ['', ...GALLERY_GROUPS],
  },
  galleryKind: {
    type: 'string',
    description: GALLERY_FIELD_DESCRIPTIONS.galleryKind,
    enum: ['', ...GALLERY_KINDS],
  },
  galleryFeatured: { type: 'boolean', description: GALLERY_FIELD_DESCRIPTIONS.galleryFeatured },
};

/**
 * Where a move is listed (v1.50.0; where a link came from since v1.51.0): a
 * `migrate` row records the new path, a `transfer` row the destination
 * domain, and an `r2_rename` or `r2_move` row the new bucket and key (under
 * the domain `storage`). From `details` the client reads one value on a move
 * only (`auditMovedFrom`: a migrate's `oldPath`, a transfer's `fromDomain`, a
 * file's old bucket and key), printed as a last `moved from` segment, and the
 * path filter also matches a migrate row's old path and a file's old place.
 * Shared by the catalogue and the docs that quote it.
 */
export const AUDIT_MOVE_NOTE =
  "A moved link's entry is filed under its new path and domain and ends with where it moved from, when recorded (a migrate's old path, a transfer's source domain); a path search also finds a migrate entry by its old path. A transfer is filed under the destination domain: to follow a link across domains, search its path without domain. A file rename or move is filed under its new bucket and key, ends with the old ones, and is found by either.";

/**
 * Where file changes are listed (v1.50.0): every storage row (an upload,
 * delete, rename, move, metadata or comment change, and the R2 event and
 * Cloudflare audit rows) is recorded under the domain `storage`, which the
 * tool's `domain` filter does not offer. The exception: the `r2_cache_purge`
 * row of a purge somebody asked for is recorded under the admin host the storage route names
 * (`bifrost.example.com` in this template), which the filter does offer.
 * Feedback rows are recorded under `feedback`, which the filter does not
 * offer either; they are not file changes, so the note does not name them.
 */
export const AUDIT_STORAGE_NOTE =
  'File changes are recorded under `storage`, so leave `domain` out to see them.';

/**
 * All tool definitions
 */
export const toolDefinitions: ToolDefinition[] = [
  // ===========================================================================
  // Route Management Tools
  // ===========================================================================
  {
    name: 'list_routes',
    description: LIST_ROUTES_TOOL_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        domain: routeDomainProperty,
        search: {
          type: 'string',
          description: ROUTE_SEARCH_DESCRIPTION,
          maxLength: SEARCH_PARAM_MAX_LENGTH,
        },
      },
      required: ['domain'],
    },
  },
  {
    name: 'get_route',
    description: 'Get detailed configuration for a specific route by its path.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Route path starting with / (e.g., "/linkedin", "/blog/*")',
        },
        domain: routeDomainProperty,
      },
      required: ['domain', 'path'],
    },
  },
  {
    name: 'create_route',
    description:
      'Create a new route. Supports redirect (URL), proxy (fetch content), and r2 (serve from bucket) types. For r2 links, name the path after the document, not the file: no file extension, date or version (e.g. /brochures/company-overview-en). An r2 route that serves one file (not a wildcard route) may carry link-preview details (previewTitle, previewDescription, previewImageBucket + previewImageKey, previewVideoWidth + previewVideoHeight): WhatsApp, LinkedIn, Slack, iMessage and similar fetchers then show a card while people still get the file. Upload the image first with upload_object.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: `Route path starting with / (e.g., "/github"). ${WILDCARD_DEPTH_NOTE}`,
        },
        type: {
          type: 'string',
          description:
            'Route type: redirect (URL change), proxy (fetch content), or r2 (serve from bucket)',
          enum: ['redirect', 'proxy', 'r2'],
        },
        target: {
          type: 'string',
          maxLength: MAX_ROUTE_TARGET_LENGTH,
          description: `Target URL (for redirect/proxy) or R2 object key (for r2). ${REDIRECT_TARGET_NOTE}`,
        },
        statusCode: {
          type: 'number',
          description:
            'HTTP status code for redirects: 301 (permanent), 302 (temporary), 307/308 (preserve method)',
          enum: [301, 302, 307, 308],
        },
        preserveQuery: {
          type: 'boolean',
          description: 'Preserve query params on redirect (default: true)',
          default: true,
        },
        cacheControl: {
          type: 'string',
          maxLength: MAX_CACHE_CONTROL_LENGTH,
          description: 'Cache-Control header (e.g., "max-age=3600")',
        },
        hostHeader: {
          type: 'string',
          maxLength: MAX_HOST_HEADER_LENGTH,
          description:
            'Override Host header for proxy requests (e.g., "example.com" when proxying to cdn.webflow.com)',
        },
        bucket: {
          type: 'string',
          description: `R2 bucket for file serving (R2 only). Available: ${R2_BUCKETS.join(', ')}. Default: files`,
          enum: [...R2_BUCKETS],
        },
        ...galleryProperties,
        ...previewProperties(false),
        acknowledgeCredentialTarget: {
          type: 'boolean',
          description: ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
        },
        domain: routeDomainProperty,
      },
      required: ['domain', 'path', 'type', 'target'],
    },
  },
  {
    name: 'update_route',
    description:
      'Update an existing route. Only specified fields are changed. An empty previewTitle clears every link-preview field but previewMode; a title written without previewMode clears it; an empty previewDescription clears it; an empty previewImageBucket or previewImageKey removes the whole image; null clears a video size.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Route path to update (cannot be changed)',
        },
        type: {
          type: 'string',
          description: 'New route type',
          enum: ['redirect', 'proxy', 'r2'],
        },
        target: {
          type: 'string',
          maxLength: MAX_ROUTE_TARGET_LENGTH,
          description: `New target URL or R2 key. ${REDIRECT_TARGET_NOTE}`,
        },
        statusCode: {
          type: 'number',
          description: 'New HTTP status code for redirects',
          enum: [301, 302, 307, 308],
        },
        preserveQuery: {
          type: 'boolean',
          description: 'New preserve query setting',
        },
        cacheControl: {
          type: 'string',
          maxLength: MAX_CACHE_CONTROL_LENGTH,
          description: 'New Cache-Control header',
        },
        hostHeader: {
          type: 'string',
          maxLength: MAX_HOST_HEADER_LENGTH,
          description: 'New Host header override for proxy routes',
        },
        bucket: {
          type: 'string',
          description: `R2 bucket for file serving (R2 only). Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        ...galleryProperties,
        ...previewProperties(true),
        acknowledgeCredentialTarget: {
          type: 'boolean',
          description: ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
        },
        domain: routeDomainProperty,
      },
      required: ['domain', 'path'],
    },
  },
  {
    name: 'delete_route',
    description:
      'Permanently delete a route. This action cannot be undone. For a record list_routes marks as unreadable, pass recover_invalid: true with the path exactly as listed.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Route path to delete',
        },
        domain: routeDomainProperty,
        recover_invalid: {
          type: 'boolean',
          description: RECOVER_INVALID_DESCRIPTION,
        },
      },
      required: ['domain', 'path'],
    },
  },
  {
    name: 'toggle_route',
    description: 'Enable or disable a route without deleting it.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Route path to toggle',
        },
        enabled: {
          type: 'boolean',
          description: 'Enable (true) or disable (false) the route',
        },
        acknowledgeCredentialTarget: {
          type: 'boolean',
          description: ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
        },
        domain: routeDomainProperty,
      },
      required: ['domain', 'path', 'enabled'],
    },
  },
  {
    name: 'migrate_route',
    description:
      'Migrate a route to a new path. Preserves configuration and original creation timestamp.',
    inputSchema: {
      type: 'object',
      properties: {
        oldPath: {
          type: 'string',
          description: 'Current route path to migrate from (e.g., "/old-link")',
        },
        newPath: {
          type: 'string',
          description: `New route path to migrate to (e.g., "/new-link"). ${WILDCARD_DEPTH_NOTE}`,
        },
        domain: routeDomainProperty,
      },
      required: ['domain', 'oldPath', 'newPath'],
    },
  },
  {
    name: 'transfer_route',
    description:
      'Transfer a route to a different domain. Preserves configuration and original creation timestamp.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: `Route path to transfer (e.g., "/github"). ${WILDCARD_DEPTH_NOTE}`,
        },
        from_domain: sourceDomainProperty,
        to_domain: destinationDomainProperty,
        acknowledgeCredentialTarget: {
          type: 'boolean',
          description: ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
        },
      },
      required: ['path', 'from_domain', 'to_domain'],
    },
  },

  // ===========================================================================
  // Analytics Tools
  // ===========================================================================
  {
    name: 'get_analytics_summary',
    description:
      'Get analytics overview including totals, top links, top pages, top countries, and time series data.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: analyticsDomainProperty,
        days: {
          type: 'number',
          description: 'Time range in days (default: 30, max: 365)',
          minimum: 1,
          maximum: 365,
          default: 30,
        },
        country: {
          type: 'string',
          description: 'Filter by country code (2-letter ISO, e.g., "US", "SG")',
          minLength: 2,
          maxLength: 2,
        },
        search: {
          type: 'string',
          // No raw maxLength: the cap applies after trimming (as the API checks
          // it), which a JSON-Schema length cannot say
          description: `Search domain, path, target, or referrer (at most ${ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH} characters after leading and trailing spaces are trimmed)`,
        },
        include_monitoring: {
          type: 'boolean',
          description: 'Include monitoring traffic (Cloudflare Health Checks; default: false)',
          default: false,
        },
      },
    },
  },
  {
    name: 'get_clicks',
    description: 'Get paginated list of link clicks with filtering options.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: analyticsDomainProperty,
        days: {
          type: 'number',
          description: 'Time range in days (default: 30)',
          minimum: 1,
          maximum: 365,
          default: 30,
        },
        limit: {
          type: 'number',
          description: 'Results per page (default: 50, max: 100)',
          minimum: 1,
          maximum: 100,
          default: 50,
        },
        offset: {
          type: 'number',
          description: 'Pagination offset (default: 0)',
          minimum: 0,
          default: 0,
        },
        slug: {
          type: 'string',
          description: 'Filter by specific slug (e.g., "/linkedin")',
        },
        country: {
          type: 'string',
          description: 'Filter by country code (2-letter ISO, e.g., "US", "SG")',
        },
      },
    },
  },
  {
    name: 'get_views',
    description: 'Get paginated list of page views with filtering options.',
    inputSchema: {
      type: 'object',
      properties: {
        domain: analyticsDomainProperty,
        days: {
          type: 'number',
          description: 'Time range in days (default: 30)',
          minimum: 1,
          maximum: 365,
          default: 30,
        },
        limit: {
          type: 'number',
          description: 'Results per page (default: 50, max: 100)',
          minimum: 1,
          maximum: 100,
          default: 50,
        },
        offset: {
          type: 'number',
          description: 'Pagination offset (default: 0)',
          minimum: 0,
          default: 0,
        },
        path: {
          type: 'string',
          description: 'Filter by specific path',
        },
        country: {
          type: 'string',
          description: 'Filter by country code (2-letter ISO)',
        },
      },
    },
  },
  {
    name: 'get_slug_stats',
    description:
      'Get detailed statistics for a specific link slug including clicks by day and top referrers.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: {
          type: 'string',
          description: 'Link slug (e.g., "/linkedin")',
        },
        domain: slugStatsDomainProperty,
        days: {
          type: 'number',
          description: 'Time range in days (default: 30)',
          minimum: 1,
          maximum: 365,
          default: 30,
        },
      },
      required: ['domain', 'slug'],
    },
  },
  {
    name: 'list_audit_logs',
    description: `Search the audit log to see who changed what and when. Read-only. Returns attribution (time, action, domain, path, actor) without the entry's recorded IP address or raw change details. Newest first. ${AUDIT_ACTOR_NOTE} ${AUDIT_MOVE_NOTE} ${AUDIT_STORAGE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        domain: analyticsDomainProperty,
        action: {
          type: 'string',
          description: 'Only entries of this action (e.g., "create", "update", "delete")',
          enum: [...AuditActionSchema.options],
        },
        actor: {
          type: 'string',
          description:
            'Only entries by this actor login, matched exactly as given, not trimmed; whitespace only is refused (e.g., an email address or "api-key")',
          minLength: 1,
          maxLength: AUDIT_ACTOR_FILTER_MAX_LENGTH,
        },
        path: {
          type: 'string',
          description:
            'Only entries whose path contains this text, matched literally; case-insensitive for ASCII letters only; also matches a migrate entry\'s old path, and the old place of a renamed or moved file (e.g., "/linkedin")',
          minLength: 1,
          maxLength: AUDIT_PATH_FILTER_MAX_LENGTH,
        },
        source: {
          type: 'string',
          description:
            'Only entries recorded by this pipeline: bifrost (dashboard, MCP and API writes), r2_event (external R2 object changes) or cf_audit (Cloudflare account changes)',
          enum: [...AuditSourceSchema.options],
        },
        days: {
          type: 'integer',
          description: 'Time range in days (default: 30, max: 365)',
          minimum: 1,
          maximum: 365,
          default: 30,
        },
        limit: {
          type: 'integer',
          description: 'Entries per page (default: 50, max: 100)',
          minimum: 1,
          maximum: AUDIT_PAGE_MAX_ITEMS,
          default: 50,
        },
        offset: {
          type: 'integer',
          description: `Pagination offset (default: 0, max: ${AUDIT_OFFSET_MAX})`,
          minimum: 0,
          maximum: AUDIT_OFFSET_MAX,
          default: 0,
        },
      },
    },
  },

  // ===========================================================================
  // R2 Storage Tools
  // ===========================================================================
  {
    name: 'list_buckets',
    description:
      'List R2 storage buckets accessible to the authenticated user, with read-write or read-only access level for each.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'list_objects',
    description:
      'List objects in an R2 storage bucket. Supports prefix filtering for directory-like browsing, pagination via cursor, and configurable result limits.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${ALL_R2_BUCKETS.join(', ')}`,
          enum: [...ALL_R2_BUCKETS],
        },
        prefix: {
          type: 'string',
          description: 'Filter objects by key prefix (e.g., "images/" to list only images folder)',
        },
        cursor: {
          type: 'string',
          description: 'Pagination cursor from a previous truncated response',
        },
        limit: {
          type: 'number',
          description: 'Maximum objects to return (default: 100, max: 1000)',
          minimum: 1,
          maximum: 1000,
          default: 100,
        },
        delimiter: {
          type: 'string',
          description: 'Delimiter for directory-like grouping (default: "/")',
          default: '/',
        },
      },
      required: ['bucket'],
    },
  },
  {
    name: 'get_object_meta',
    description:
      'Get metadata for an R2 object including size, content type, ETag, upload date, and its comment/note.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${ALL_R2_BUCKETS.join(', ')}`,
          enum: [...ALL_R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) within the bucket (e.g., "documents/report.pdf")',
        },
      },
      required: ['bucket', 'key'],
    },
  },
  {
    name: 'get_object',
    description:
      'Download an R2 object. Returns base64-encoded content for files under 5MB, or metadata with download URL for larger files. Use metadata_only=true to skip content download.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${ALL_R2_BUCKETS.join(', ')}`,
          enum: [...ALL_R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) within the bucket',
        },
        metadata_only: {
          type: 'boolean',
          description: 'If true, return only metadata without downloading content (default: false)',
          default: false,
        },
      },
      required: ['bucket', 'key'],
    },
  },
  {
    name: 'upload_object',
    description:
      'Upload a file to an R2 bucket. Provide either file_path (reads file from disk) or content_base64 (base64-encoded content), not both. MIME type is auto-detected from the key extension if content_type is omitted. Maximum upload size is 25MB. Set overwrite=true to replace an existing object: it keeps its Cache-Control and Content-Disposition, not its custom metadata, and nothing is stored if it changes meanwhile. A new key must not hold control or text-direction characters.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) for the uploaded file (e.g., "documents/report.pdf")',
        },
        file_path: {
          type: 'string',
          description:
            'Absolute path to a local file to upload. Content type is auto-detected from extension (or use content_type to override). Mutually exclusive with content_base64.',
        },
        content_base64: {
          type: 'string',
          description: 'Base64-encoded file content. Mutually exclusive with file_path.',
        },
        content_type: {
          type: 'string',
          description:
            'MIME type (e.g., "application/pdf", "image/png"). Auto-detected from key extension if omitted.',
        },
        overwrite: {
          type: 'boolean',
          description: 'Overwrite if object already exists (default: false)',
          default: false,
        },
      },
      required: ['bucket', 'key'],
    },
  },
  {
    name: 'delete_object',
    description:
      'Permanently delete an object from an R2 bucket. This action cannot be undone. Nothing is deleted if the object is replaced while the call runs.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) to delete',
        },
      },
      required: ['bucket', 'key'],
    },
  },
  {
    name: 'rename_object',
    description:
      'Rename or move an object within an R2 bucket. Copies to the new key and deletes the original. Preserves the content type, headers, custom metadata and note. On the error STORE_MOVE_INCOMPLETE, do not call this again and delete nothing. Call get_object_meta for the old and the new key, then report what exists at each to the user and let them decide.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        old_key: {
          type: 'string',
          description: 'Current object key (path)',
        },
        new_key: {
          type: 'string',
          description: 'New object key (path)',
        },
      },
      required: ['bucket', 'old_key', 'new_key'],
    },
  },
  {
    name: 'move_object',
    description:
      'Move an object from one R2 bucket to another. Copies to destination and deletes from source. Preserves the content type, headers, custom metadata and note. On the error STORE_MOVE_INCOMPLETE, do not call this again and delete nothing. Call get_object_meta for the old and the new key, then report what exists at each to the user and let them decide. Use rename_object for within-bucket moves.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `Source R2 bucket. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key to move',
        },
        destination_bucket: {
          type: 'string',
          description: `Destination R2 bucket. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        destination_key: {
          type: 'string',
          description: 'New key in destination bucket (optional, defaults to same key)',
        },
      },
      required: ['bucket', 'key', 'destination_bucket'],
    },
  },
  {
    name: 'update_object_metadata',
    description:
      'Update HTTP metadata on an existing R2 object. Only specified fields are changed; without one nothing is written. Uses copy-with-metadata internally.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) to update metadata for',
        },
        content_type: {
          type: 'string',
          description: 'New Content-Type (e.g., "application/pdf")',
        },
        cache_control: {
          type: 'string',
          description: 'New Cache-Control header (e.g., "max-age=3600")',
        },
        content_disposition: {
          type: 'string',
          description: 'New Content-Disposition (e.g., "attachment; filename=report.pdf")',
        },
      },
      required: ['bucket', 'key'],
    },
  },
  {
    name: 'update_object_comment',
    description:
      'Set or clear the free-text comment/note on an existing R2 object (D1 sidecar — no object copy, any file size). The comment field is required: pass null or an empty string to clear the note. Nothing is saved if somebody else changes the note while the call runs.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) to set the comment on',
        },
        comment: {
          type: ['string', 'null'],
          description:
            'Free-text note/comment for the file (max 1000 chars). Pass null or an empty string to clear.',
        },
      },
      required: ['bucket', 'key', 'comment'],
    },
  },
  {
    name: 'purge_cache',
    description:
      'Purge CDN cache globally for an R2 object. Invalidates all Cloudflare edge PoPs for both Bifrost route URLs and R2 custom domain URLs serving this file.',
    inputSchema: {
      type: 'object',
      properties: {
        bucket: {
          type: 'string',
          description: `R2 bucket name. Available: ${R2_BUCKETS.join(', ')}`,
          enum: [...R2_BUCKETS],
        },
        key: {
          type: 'string',
          description: 'Object key (path) to purge cache for',
        },
      },
      required: ['bucket', 'key'],
    },
  },
  // ===========================================================================
  // QR Codes
  // ===========================================================================
  {
    name: 'list_qrs',
    description: LIST_QRS_TOOL_DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        domain: qrDomainProperty,
        type: {
          type: 'string',
          description: 'Filter by QR type: url, text, vcard, or wifi',
          enum: ['url', 'text', 'vcard', 'wifi'],
        },
        tag: { type: 'string', description: 'Filter by exact tag' },
        search: {
          type: 'string',
          description: QR_SEARCH_DESCRIPTION,
          maxLength: SEARCH_PARAM_MAX_LENGTH,
        },
        limit: { type: 'number', description: 'Page size (1-1000)' },
        offset: { type: 'number', description: 'Page offset' },
      },
      required: ['domain'],
    },
  },
  {
    name: 'get_qr',
    description: 'Get a QR code record by id (payload, design, linked route, timestamps).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'QR code id' },
        domain: qrDomainProperty,
      },
      required: ['domain', 'id'],
    },
  },
  {
    name: 'create_qr',
    description:
      'Create a QR code. Types: url (any URI incl. mailto:/tel:/https:), text, vcard (contact card, encoded as vCard 3.0), wifi (scan-to-join). A url QR may link to a Bifrost route (linkedRoute) so the image encodes the short URL — re-point the route later without reprinting (dynamic QR).',
    inputSchema: {
      type: 'object',
      properties: {
        domain: qrDomainProperty,
        type: { type: 'string', description: 'QR type', enum: ['url', 'text', 'vcard', 'wifi'] },
        payload: { type: 'object', description: CREATE_QR_PAYLOAD_DESCRIPTION },
        id: {
          type: 'string',
          description:
            'Optional slug (^[a-z0-9][a-z0-9-]{2,31}$); generated when omitted. `from-route` is reserved',
        },
        description: {
          type: 'string',
          description: 'Description shown in list views (max 100 chars)',
        },
        tags: { type: 'array', description: 'Up to 10 tags (max 30 chars each)' },
        design: {
          type: 'object',
          description:
            'Design overrides: fg/bg (#rrggbb), size (128-2048), margin (0-16), errorCorrection (L|M|Q|H), logoDataUri (<=100KB data URI), logoAspectRatio (w/h, >2 = wide wordmark window)',
        },
        linkedRoute: linkedRouteProperty(
          'url-type only: the Bifrost route to encode as a short URL (dynamic QR)',
        ),
      },
      required: ['domain', 'type', 'payload'],
    },
  },
  {
    name: 'update_qr',
    description:
      'Update a QR code: description, tags, payload (validated against the existing type — type itself is immutable), design, or route link (set clearLinkedRoute: true to unlink).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'QR code id' },
        domain: qrDomainProperty,
        description: { type: 'string', description: 'New description' },
        tags: { type: 'array', description: 'Replacement tag list' },
        payload: { type: 'object', description: UPDATE_QR_PAYLOAD_DESCRIPTION },
        design: {
          type: 'object',
          description: 'FULL design replacement — omitted design fields reset to defaults',
        },
        linkedRoute: linkedRouteProperty('url-type only: the Bifrost route to link'),
        clearLinkedRoute: { type: 'boolean', description: 'Set true to unlink the route' },
      },
      required: ['domain', 'id'],
    },
  },
  {
    name: 'delete_qr',
    description:
      'Delete a QR code for good. A copy goes to the audit log if it can be written there, without the password and user names of a Wi-Fi code; of a code that cannot be read, at most its address.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'QR code id' },
        domain: qrDomainProperty,
      },
      required: ['domain', 'id'],
    },
  },
  {
    name: 'get_route_qr',
    description:
      "Render an ephemeral QR SVG encoding an existing route's short URL (https://{domain}{path}). Writes nothing — use create_qr with linkedRoute to persist. Returns the SVG source.",
    inputSchema: {
      type: 'object',
      properties: {
        domain: routeQrDomainProperty,
        path: { type: 'string', description: 'Route path to encode (e.g., "/linkedin")' },
        fg: { type: 'string', description: 'Foreground colour (#rrggbb)' },
        bg: { type: 'string', description: 'Background colour (#rrggbb)' },
        size: { type: 'number', description: 'SVG size in px (128-2048)' },
      },
      required: ['domain', 'path'],
    },
  },
];

/**
 * Get a tool definition by name
 */
export function getToolDefinition(name: string): ToolDefinition | undefined {
  return toolDefinitions.find(t => t.name === name);
}

/**
 * Convert tool definitions to MCP SDK format
 * The MCP SDK expects `inputSchema` as JSON Schema
 */
export function toMCPTools(): ToolDefinition[] {
  // MCP SDK uses the same format as our base definition
  return toolDefinitions;
}

/**
 * Convert tool definitions to Claude API format
 * Claude API expects `input_schema` (snake_case) instead of `inputSchema`
 */
export function toClaudeTools(): Array<{
  name: string;
  description: string;
  input_schema: JsonSchemaObject;
}> {
  return toolDefinitions.map(tool => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.inputSchema,
  }));
}

/**
 * Map of tool names to their categories
 */
export const toolCategories: Record<string, 'route' | 'analytics' | 'storage' | 'qr'> = {
  list_routes: 'route',
  get_route: 'route',
  create_route: 'route',
  update_route: 'route',
  delete_route: 'route',
  toggle_route: 'route',
  migrate_route: 'route',
  transfer_route: 'route',
  get_analytics_summary: 'analytics',
  get_clicks: 'analytics',
  get_views: 'analytics',
  get_slug_stats: 'analytics',
  list_audit_logs: 'analytics',
  list_buckets: 'storage',
  list_objects: 'storage',
  get_object_meta: 'storage',
  get_object: 'storage',
  upload_object: 'storage',
  delete_object: 'storage',
  rename_object: 'storage',
  move_object: 'storage',
  update_object_metadata: 'storage',
  update_object_comment: 'storage',
  purge_cache: 'storage',
  list_qrs: 'qr',
  get_qr: 'qr',
  create_qr: 'qr',
  update_qr: 'qr',
  delete_qr: 'qr',
  get_route_qr: 'qr',
};

/**
 * Get tools by category
 */
export function getToolsByCategory(
  category: 'route' | 'analytics' | 'storage' | 'qr',
): ToolDefinition[] {
  return toolDefinitions.filter(tool => toolCategories[tool.name] === category);
}

/**
 * Route management tools
 */
export const routeTools = getToolsByCategory('route');

/**
 * Analytics tools
 */
export const analyticsTools = getToolsByCategory('analytics');

/**
 * Storage tools
 */
export const storageTools = getToolsByCategory('storage');

/**
 * QR code tools (v1.30.0)
 */
export const qrTools = getToolsByCategory('qr');
