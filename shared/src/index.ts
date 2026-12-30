/**
 * @bifrost/shared
 *
 * Shared code for the Bifrost Worker, dashboard and MCP server
 */

export * from './analytics-utils.js';
// The automatic link-preview card for PDFs and films: off by default, on per domain
export {
  AUTOMATIC_CARD_DOMAINS,
  AUTOMATIC_CARD_KINDS,
  type AutomaticCardKind,
  type AutomaticCardRoute,
  appShowsFile,
  automaticCardKind,
  automaticCardsOn,
  automaticPreview,
  mayHaveAutomaticCard,
} from './automatic-card.js';
// The picture of a file on its link's card, off by default
export {
  AUTOMATIC_PICTURE_DOMAINS,
  automaticPictureKey,
  automaticPicturePrefix,
  automaticPicturesOn,
  hasCardForPicture,
  isPictureBesideFile,
  isPictureNamed,
  linkCardPreview,
  storedAutomaticPicture,
} from './automatic-picture.js';
export {
  automaticTitle,
  KNOWN_WORDS,
  LANGUAGE_SUFFIXES,
  LANGUAGES,
} from './automatic-title.js';
// Backup health answer (v1.38.0): one definition for the Worker and the dashboard
export {
  type ArchiveInfo,
  ArchiveInfoSchema,
  type BackupAgeStatus,
  BackupAgeStatusSchema,
  type BackupFileStatus,
  BackupFileStatusSchema,
  type BackupHealthResponse,
  BackupHealthResponseSchema,
  type HealthChecks,
  HealthChecksSchema,
  type HealthIssue,
  HealthIssueSchema,
  type HealthStatus,
  HealthStatusSchema,
  type IssueSeverity,
  IssueSeveritySchema,
  type LastBackupInfo,
  LastBackupInfoSchema,
  type ManifestSummary,
  ManifestSummarySchema,
  type MissedBackups,
  MissedBackupsSchema,
  type SkippedRecords,
  SkippedRecordsSchema,
} from './backup-health.js';
export { MAX_JSON_ANSWER_BYTES, readUpTo } from './bounded-read.js';
// The one byte-size formatter (MCP storage tools and the dashboard)
export { type ByteSizeOptions, formatByteSize } from './byte-size.js';
// JSON with sorted keys at every level (v1.38.0): one serialiser for every
// "is this the same value" comparison
export { canonicalJson } from './canonical-json.js';
export type { AuditLogQueryOptions, EdgeRouterClientConfig } from './client.js';
// Client
export {
  AnswerTooLargeError,
  AuditLogPageError,
  AuditLogRequestError,
  createClientFromEnv,
  DownloadMismatchError,
  EdgeRouterClient,
  EdgeRouterError,
} from './client.js';
// File comments (v1.26.0)
export {
  COMMENT_MAX_LENGTH,
  CommentFieldSchema,
  CommentSchema,
  isCommentEmpty,
  normaliseNewlines,
  sanitizeComment,
  stripControlChars,
} from './comment.js';
// The one reader of a failed answer's body (v1.38.0): the shared client and
// the dashboard; a machine code is an UPPER_SNAKE value only
export {
  type ErrorEnvelope,
  isErrorCode,
  PLAIN_ERROR_MAX_LENGTH,
  plainErrorText,
  readErrorEnvelope,
} from './error-envelope.js';
// Feedback work-queue (v1.26.0)
export {
  type CreateFeedbackInput,
  CreateFeedbackSchema,
  FEEDBACK_AREAS,
  FEEDBACK_CAPTURE_BUNDLE_MAX_BYTES,
  FEEDBACK_CONTEXT_MAX_BYTES,
  FEEDBACK_DESCRIPTION_MAX_LENGTH,
  FEEDBACK_FIELD_MAX_LENGTH,
  FEEDBACK_MAX_SCREENSHOTS,
  FEEDBACK_PRIORITIES,
  FEEDBACK_PRIORITY_DEFAULT,
  FEEDBACK_PRIORITY_MAX,
  FEEDBACK_PRIORITY_MIN,
  FEEDBACK_PRIORITY_SCALE_DESCRIPTION,
  FEEDBACK_RATE_LIMIT_PER_MINUTE,
  FEEDBACK_SAVED_UNREAD,
  FEEDBACK_SCREENSHOT_MAX_BYTES,
  FEEDBACK_SHORT_ID_PREFIX,
  FEEDBACK_SORTS,
  FEEDBACK_STATUSES,
  FEEDBACK_SUBMITTER_FIELD_MAX_LENGTH,
  FEEDBACK_TITLE_MAX_LENGTH,
  FEEDBACK_TRIAGE_FIELD_MAX_LENGTH,
  FEEDBACK_TYPES,
  type FeedbackBreadcrumb,
  type FeedbackCaptureBundle,
  FeedbackCaptureBundleSchema,
  type FeedbackConsoleEntry,
  type FeedbackContext,
  FeedbackContextSchema,
  type FeedbackItem,
  type FeedbackListParams,
  type FeedbackNetworkEntry,
  FeedbackPriorityInputSchema,
  FeedbackPrioritySchema,
  type FeedbackSort,
  type FeedbackStatus,
  FeedbackStatusSchema,
  FeedbackStringListSchema,
  type FeedbackType,
  FeedbackTypeSchema,
  formatFeedbackAge,
  formatFeedbackPriority,
  formatFeedbackShortId,
  REDACTION_PLACEHOLDER,
  redactCaptureBundle,
  redactSensitive,
  sanitizeFeedbackText,
  type TriageFeedbackInput,
  TriageFeedbackRequestSchema,
  TriageFeedbackSchema,
  uuidv7,
} from './feedback.js';
// Link galleries: domains, limits, sanitiser, write rules and the one
// decision whether a route is listed, shared by the Worker, MCP and dashboard.
export {
  clearGalleryFields,
  deriveGalleryKind,
  GALLERY_BOOLEAN_FIELDS,
  GALLERY_DELAYED_NOTE,
  GALLERY_DESCRIPTION_MAX_LENGTH,
  GALLERY_ERRORS,
  GALLERY_FIELDS,
  GALLERY_FULL_NOTE,
  GALLERY_GROUP_LABELS,
  GALLERY_GROUPS,
  GALLERY_IGNORED_NOTE,
  GALLERY_KIND_LABELS,
  GALLERY_KINDS,
  GALLERY_MARK_OFF_NOTE,
  GALLERY_MAX_LINKS,
  GALLERY_SETTINGS_OFF,
  GALLERY_TEXT_FIELDS,
  GALLERY_TITLE_MAX_LENGTH,
  GALLERY_UNREADY_NOTE,
  type GalleryEntry,
  type GalleryField,
  type GalleryGroup,
  type GalleryKind,
  type GalleryRuleInput,
  type GallerySettings,
  galleryBlock,
  galleryEntry,
  galleryRuleError,
  type RouteGalleryFields,
  sanitizeGalleryDescription,
  sanitizeGalleryTitle,
} from './gallery.js';
// Link galleries, operator configuration: the domains, and how each page looks
export {
  EXAMPLE_GALLERY_SITE,
  GALLERY_SITES,
  type GalleryColours,
  type GallerySite,
  galleryDomains,
  gallerySite,
  gallerySiteProblem,
  isGalleryDomain,
} from './gallery-config.js';
// Plain type guards for values read as unknown (v1.38.0): one definition for
// the Worker, the dashboard and the API client
export { isFiniteNumber, isOptional, isRecord, isString } from './guards.js';
// The one internal-header rule (v1.40.0): the Worker, the dashboard's dev
// proxy and (checked) the nginx template
export {
  INTERNAL_HEADER_NAMES,
  INTERNAL_HEADER_PREFIXES,
  isInternalHeader,
  KNOWN_INTERNAL_HEADERS,
} from './internal-headers.js';
// Link-naming advice (v1.38.0) — advisory warnings for link paths in the
// route and QR dialogs; never blocks a write.
export {
  LINK_NAMING_HINT,
  type LinkNamingIssue,
  type LinkNamingIssueCode,
  linkNamingIssues,
} from './link-naming.js';
// Link previews for file routes (v1.48.0): limits, sanitiser, field lists,
// the write-time rules, the card decision and the operator maps (site names,
// default images), shipped empty.
export {
  AUTOMATIC_PICTURE_FOLDER,
  bucketCustomDomainUrl,
  dropOrphanPreviewImageSize,
  hasPreviewFields,
  isAutomaticPictureKey,
  isCardEligibleFile,
  isPreviewImageBucket,
  isServableImageRef,
  isWildcardRoutePath,
  PREVIEW_DEFAULT_IMAGES,
  PREVIEW_DESCRIPTION_MAX_LENGTH,
  PREVIEW_DIMENSION_FIELDS,
  PREVIEW_FIELDS,
  PREVIEW_IMAGE_DIMENSION_MAX,
  PREVIEW_IMAGE_KEY_MAX_LENGTH,
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_IMAGE_MAX_KB,
  PREVIEW_IMAGE_PAIR_ERROR,
  PREVIEW_MODES,
  PREVIEW_NONE_ERROR,
  PREVIEW_R2_ONLY_ERROR,
  PREVIEW_SITE_NAMES,
  PREVIEW_TEXT_FIELDS,
  PREVIEW_TITLE_MAX_LENGTH,
  PREVIEW_TITLE_REQUIRED_ERROR,
  PREVIEW_VIDEO_DIMENSION_MAX,
  PREVIEW_VIDEO_PAIR_ERROR,
  PREVIEW_WILDCARD_ERROR,
  type PreviewCard,
  type PreviewCardInput,
  type PreviewDefaultImages,
  type PreviewField,
  type PreviewImageRef,
  type PreviewMode,
  type PreviewRuleInput,
  previewCard,
  previewImageBucketError,
  previewImageBuckets,
  previewRuleError,
  type RoutePreviewFields,
  type ServablePreview,
  sanitizePreviewDescription,
  sanitizePreviewText,
  sanitizePreviewTitle,
  servablePreview,
} from './link-preview.js';
// MIME detection
export {
  EXTENSION_MIME_MAP,
  getContentTypeFromKey,
  mediaVideoType,
  PREVIEW_SOURCE_MAX_BYTES,
  storedContentTypeOf,
} from './mime.js';
// What a new R2 key may not hold: hidden characters
export { HIDDEN_KEY_CHARACTER_MESSAGE, hasHiddenKeyCharacter } from './new-r2-key.js';
// The header values a caller may store with a file
export { OBJECT_HEADER_NAMES, type ObjectHeaderName, objectHeaderError } from './object-headers.js';
// A route path, slug or object key as URL path segments (v1.39.0), for the
// dashboard and the API client alike
export {
  linkAddress,
  objectKeySegments,
  pathSegments,
  UNADDRESSABLE_OBJECT_KEY,
} from './path-segments.js';
// Host names only a private network answers
export { isPrivateNetworkName } from './private-names.js';
// QR codes (v1.30.0) — the QR contract shared
// by the Worker backend, the MCP server, and the admin dashboard: the type
// enum, per-type payload schemas, design schema, stored-record +
// create/update/list schemas, the serializers (WIFI: with MECARD escaping,
// contact cards as vCard 3.0), and id helpers.
export {
  base64DecodedBytes,
  CREATE_QR_PAYLOAD_DESCRIPTION,
  type CreateQRInput,
  CreateQRInputSchema,
  type CreateQrToolInput,
  CreateQrToolInputSchema,
  type DeleteQrInput,
  DeleteQrInputSchema,
  escapeMecard,
  escapeVcardText,
  type GetQrInput,
  GetQrInputSchema,
  type GetRouteQrInput,
  GetRouteQrInputSchema,
  generateQrId,
  type InvalidQRRow,
  InvalidQRRowSchema,
  isInvalidQRRow,
  type ListQrsInput,
  // MCP tool input schemas
  ListQrsInputSchema,
  MAX_QR_PAYLOAD_LENGTH,
  MAX_QR_RECORD_BYTES,
  normalizeQrId,
  normalizeQrIdInput,
  parseStoredQR,
  QR_ALREADY_EXISTS_ERROR,
  QR_DESCRIPTION_MAX_LENGTH,
  QR_ID_REGEX,
  QR_LOGO_MAX_BYTES,
  QR_MAX_TAGS,
  QR_NOT_FOUND_ERROR,
  QR_PAYLOAD_SCHEMAS,
  QR_RECORD_INVALID_ERROR,
  QR_RECORD_INVALID_MESSAGE,
  QR_TAG_MAX_LENGTH,
  QR_TEXT_MALFORMED_MESSAGE,
  QR_TYPES,
  QR_VCARD_BIDI_MESSAGE,
  QR_VCARD_FIELD_MAX_LENGTH,
  QR_VCARD_MAX_PHONES,
  QR_VCARD_PAYLOAD_DESCRIPTION,
  QR_VCARD_PHONE_TYPES,
  QR_VCARD_WEBSITE_MESSAGE,
  QR_WRITE_MAX_BYTES,
  type QRCode,
  QRCodeSchema,
  type QRDesign,
  QRDesignSchema,
  QRLinkedRouteInputSchema,
  QRLinkedRouteSchema,
  type QRListQuery,
  QRListQuerySchema,
  type QRPayload,
  type QRPayloadByType,
  QRPayloadSchema,
  type QRTextPayload,
  type QRType,
  QRTypeSchema,
  type QRUrlPayload,
  type QRVcardPayload,
  type QRVcardPhoneType,
  type QRWifiPayload,
  qrIssueMessage,
  qrMatchesListFilters,
  STORED_QR_PAYLOAD_SCHEMAS,
  StoredQRCodeSchema,
  StoredVcardPayloadSchema,
  serializePayload,
  serializeVcard,
  TextPayloadSchema,
  UPDATE_QR_PAYLOAD_DESCRIPTION,
  type UpdateQRInput,
  UpdateQRInputSchema,
  type UpdateQrToolInput,
  UpdateQrToolInputSchema,
  UrlPayloadSchema,
  VCARD_ADDRESS_PARTS,
  type VcardAddressPart,
  VcardPayloadSchema,
  WifiAuthSchema,
  WifiEapMethodSchema,
  WifiPayloadSchema,
  WifiPhase2Schema,
  withoutControlCharacters,
} from './qr.js';
// QR design presets (v1.30.0) — neutral by default (self-hosters add their
// own), drift-guarded against SUPPORTED_DOMAINS.
export {
  deriveBrandForDomain,
  NEUTRAL_QR_DESIGN,
  QR_BRAND_PRESETS,
  QR_NEUTRAL_DOMAINS,
  type QrBrandPreset,
  uncoveredDomains,
} from './qr-brand-presets.js';
// Shared QR renderer — one renderer, three
// consumers (Worker image endpoint, MCP base64 SVG, dashboard preview and
// downloads). Pure string SVG output; runs identically in Worker + browser.
export {
  LOGO_SIZE_RATIO,
  qrContrastRatio,
  renderQrSvg,
  WIDE_LOGO_MIN_RATIO,
  WIDE_LOGO_WIDTH_RATIO,
  wideLogoMayNotScan,
} from './qr-render.js';
// R2 key normalization (v1.27.0) — lowercase + kebab-case, shared by the worker
// (write-time enforcement) and the dashboard (clean default + live preview).
export {
  isNormalizedR2Key,
  isServableR2Key,
  normalizeR2Key,
  sanitizeR2Key,
} from './r2-key.js'; // gitleaks:allow
// What a redirect may lead to: one rule for the Worker and the dashboard
export { REDIRECT_TARGET_MESSAGE, redirectTargetUrl } from './redirect-target.js';
// Schemas - export selectively to avoid conflicts with types.ts
export {
  ACKNOWLEDGE_CREDENTIAL_TARGET_DESCRIPTION,
  AcknowledgeCredentialTargetSchema,
  AcknowledgeCredentialTargetToolSchema,
  // R2 Storage schemas
  AllR2BucketSchema,
  ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH,
  AnalyticsListQuerySchema,
  // Analytics query schemas
  AnalyticsSummaryQuerySchema,
  // Audit log schemas
  AUDIT_ACTOR_FILTER_MAX_LENGTH,
  AUDIT_DETAILS_PARSE_MAX_LENGTH,
  AUDIT_FILTER_BLANK_MESSAGE,
  AUDIT_FILTER_ILL_FORMED_MESSAGE,
  AUDIT_MOVED_FROM_KEPT_LENGTH,
  AUDIT_OFFSET_MAX,
  AUDIT_PAGE_MAX_ITEMS,
  AUDIT_PATH_FILTER_MAX_LENGTH,
  type AuditAction,
  AuditActionSchema,
  type AuditLogAttribution,
  type AuditLogAttributionPage,
  AuditLogAttributionPageSchema,
  AuditLogAttributionSchema,
  AuditLogSchema,
  type AuditSource,
  AuditSourceSchema,
  auditMovedFrom,
  CreateRouteInputSchema,
  type CreateRouteToolInput,
  CreateRouteToolInputSchema,
  type DeleteRouteInput,
  DeleteRouteInputSchema,
  // Domain schemas
  DomainSchema,
  ExistingRoutePathSchema,
  GALLERY_FIELD_DESCRIPTIONS,
  type GetAnalyticsSummaryInput,
  GetAnalyticsSummaryInputSchema,
  type GetClicksInput,
  GetClicksInputSchema,
  type GetRouteInput,
  GetRouteInputSchema,
  type GetSlugStatsInput,
  GetSlugStatsInputSchema,
  type GetViewsInput,
  GetViewsInputSchema,
  galleryInputShape,
  isStoredWildcardTooDeep,
  isWildcardTooDeep,
  type ListAuditLogsInput,
  ListAuditLogsInputSchema,
  ListBucketsInputSchema,
  // Inferred types from schemas (renamed to avoid conflicts)
  type ListRoutesInput,
  // MCP Tool input schemas
  ListRoutesInputSchema,
  MAX_CACHE_CONTROL_LENGTH,
  MAX_HOST_HEADER_LENGTH,
  MAX_ROUTE_KEY_BYTES,
  MAX_ROUTE_RECORD_BYTES,
  MAX_ROUTE_TARGET_LENGTH,
  MAX_WILDCARD_DEPTH,
  MigrateRouteToolInputSchema,
  NewRoutePathSchema,
  normalizeRoutePath,
  OptionalDomainSchema,
  // Link preview fields (v1.48.0)
  PREVIEW_FIELD_DESCRIPTIONS,
  PreviewImageBucketInputSchema,
  previewCreateVideoShape,
  previewInputShape,
  previewModeShape,
  previewUpdateVideoShape,
  type R2DeleteObjectInput,
  R2DeleteObjectInputSchema,
  type R2GetObjectInput,
  R2GetObjectInputSchema,
  type R2ListObjectsInput,
  R2ListObjectsInputSchema,
  R2MoveInputSchema,
  R2MoveRequestSchema,
  type R2ObjectKeyInput,
  R2ObjectKeyInputSchema,
  R2PurgeCacheInputSchema,
  type R2RenameInput,
  R2RenameInputSchema,
  R2RenameRequestSchema,
  R2UpdateCommentInputSchema,
  R2UpdateCommentRequestSchema,
  type R2UpdateMetadataInput,
  R2UpdateMetadataInputSchema,
  R2UpdateMetadataRequestSchema,
  type R2UploadInput,
  R2UploadInputSchema,
  // Routes list query
  RECOVER_INVALID_DESCRIPTION,
  RedirectStatusCodeSchema,
  RequiredDomainSchema,
  ROUTE_PATH_MALFORMED_MESSAGE,
  ROUTE_PATH_TOO_DEEP_MESSAGE,
  ROUTE_WRITE_MAX_BYTES,
  RouteCacheControlSchema,
  RouteHostHeaderSchema,
  RouteSchema,
  type RoutesListQuery,
  RoutesListQuerySchema,
  RouteTargetSchema,
  // Route schemas
  RouteTypeSchema,
  routeKeyBytes,
  SlugStatsQuerySchema,
  type ToggleRouteInput,
  ToggleRouteInputSchema,
  TransferRouteToolInputSchema,
  UpdateRouteInputSchema,
  type UpdateRouteToolInput,
  UpdateRouteToolInputSchema,
} from './schemas.js';
// Search matcher (v1.38.0) — case- and separator-insensitive word matching
// plus the as-typed check, for route search and relevance order, QR list
// search (Worker + dashboard store), the QR route picker, and Cmd+K.
export {
  capSearchParam,
  LIST_QRS_TOOL_DESCRIPTION,
  LIST_ROUTES_TOOL_DESCRIPTION,
  matchesRouteSearch,
  matchesSearchFields,
  type ParsedSearchQuery,
  parseSearchQuery,
  QR_SEARCH_DESCRIPTION,
  qrSearchFields,
  ROUTE_SEARCH_DESCRIPTION,
  SEARCH_FIELD_MAX_LENGTH,
  SEARCH_PARAM_MAX_LENGTH,
  SEARCH_QUERY_MAX_LENGTH,
  SEARCH_QUERY_MAX_WORDS,
  type SearchableRoute,
  scoreRouteMatch,
  searchAndRankRoutes,
  tokeniseSearchText,
} from './search.js';
// The codes of storage answers a client acts on
export {
  STORE_MOVE_INCOMPLETE,
  STORE_NOTE_CHANGED,
  STORE_NOTE_UNREADABLE,
  STORE_OBJECT_CHANGED,
  STORE_OBJECT_EXISTS,
  STORE_WRITE_UNCONFIRMED,
} from './storage-codes.js';
// Stored route records (v1.38.0): the one tolerant read shape for the Worker
// guard and the dashboard, the listing row of an unreadable record, and the
// R2 object a route serves (v1.41.1)
export {
  DEFAULT_ROUTE_BUCKET,
  type InvalidRouteRow,
  InvalidRouteRowSchema,
  isInvalidRouteRow,
  isStoredRoute,
  parseStoredRoute,
  r2ObjectId,
  routeR2ObjectId,
  STORED_ROUTE_FIELDS,
  STORED_ROUTE_REQUIRED,
  type StoredRoute,
  StoredRouteSchema,
} from './stored-route.js';
// Unpaired-surrogate scans (v1.42.1): the QR write rule and the dashboard's edit form
export { hasBidiControl, hasLoneSurrogate, replaceLoneSurrogates } from './text-scan.js';
export type {
  JsonSchemaObject,
  JsonSchemaProperty,
  ToolDefinition,
} from './tools.js';
// Tool definitions
export {
  AUDIT_ACTOR_NOTE,
  AUDIT_MOVE_NOTE,
  AUDIT_STORAGE_NOTE,
  analyticsTools,
  getToolDefinition,
  getToolsByCategory,
  routeTools,
  storageTools,
  toClaudeTools,
  toMCPTools,
  toolCategories,
  toolDefinitions,
} from './tools.js';
// Types
export * from './types.js';
// A write refuses a field it does not know: one text for the API and the MCP tools
export {
  droppedFields,
  ROUTE_FIELDS_SET_BY_SERVER,
  UNKNOWN_FIELD,
  unknownArgumentsIn,
  unknownFieldsIn,
  unknownFieldsText,
} from './unknown-fields.js';
// Contact-card name rules (v1.42.0): the shown name (vCard FN) and the filled
// test, one source for the serializer, QR search, and the dashboard form.
export {
  isFilled,
  text as vcardText,
  type VcardNameFields,
  vcardFullName,
  vcardGivenAndSurname,
  vcardHasName,
  vcardShownNameHasLetterOrDigit,
} from './vcard-name.js';
