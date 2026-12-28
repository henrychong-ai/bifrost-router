/**
 * Analytics tool handlers for MCP server
 */

import type {
  AnalyticsSummary,
  AuditLogAttribution,
  AuditLogAttributionPage,
  EdgeRouterClient,
  LinkClick,
  ListAuditLogsInput,
  PageView,
  PaginatedResponse,
  SlugStats,
} from '@bifrost/shared';
import {
  AUDIT_ACTOR_FILTER_MAX_LENGTH,
  AUDIT_OFFSET_MAX,
  AUDIT_PATH_FILTER_MAX_LENGTH,
  AuditLogPageError,
  EdgeRouterError,
} from '@bifrost/shared';
import { NO_DOMAIN_ERROR, requireDomain } from './domain.js';
import { errorText, quotedText, storedText } from './stored-text.js';
import { printableField } from './untrusted-text.js';

/**
 * Format a number with thousands separators
 */
function formatNumber(n: number): string {
  return n.toLocaleString();
}

/**
 * Format a timestamp as a relative time
 */
function formatRelativeTime(timestamp: number): string {
  const now = Math.floor(Date.now() / 1000);
  const diff = now - timestamp;

  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/**
 * Format analytics summary for display
 */
/**
 * The filters the summary applied (v1.47.0), from the answer itself, or
 * `null` when none narrowed it (the period and domain have their own lines).
 */
function appliedFilters(filters: AnalyticsSummary['filters'] | undefined): string | null {
  if (!filters) return null;
  const applied: string[] = [];
  if (filters.country) applied.push(`country ${storedText(filters.country)}`);
  if (filters.search) applied.push(`search ${quotedText(filters.search)}`);
  if (filters.includeMonitoring) applied.push('monitoring traffic included');
  return applied.length > 0 ? applied.join(', ') : null;
}

function formatAnalyticsSummary(summary: AnalyticsSummary): string {
  const filters = appliedFilters(summary.filters);
  const lines = [
    `Analytics Summary (${summary.period})`,
    `Domain: ${summary.domain}`,
    ...(filters ? [`Filters: ${filters}`] : []),
    '',
    '📊 Overview',
    `• Total Clicks: ${formatNumber(summary.clicks.total)}`,
    `• Unique Links: ${formatNumber(summary.clicks.uniqueSlugs)}`,
    `• Total Page Views: ${formatNumber(summary.views.total)}`,
    `• Unique Pages: ${formatNumber(summary.views.uniquePaths)}`,
  ];

  if (summary.topClicks.length > 0) {
    lines.push('', '🔗 Top Routes - Redirect');
    summary.topClicks.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.sourceUrl)} - ${formatNumber(item.count)} redirects`);
    });
  }

  if (summary.topProxies.length > 0) {
    lines.push('', '🔀 Top Routes - Proxy');
    summary.topProxies.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.sourceUrl)} - ${formatNumber(item.count)} requests`);
    });
  }

  if (summary.topPages.length > 0) {
    lines.push('', '📄 Top Website Pages');
    summary.topPages.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.sourceUrl)} - ${formatNumber(item.count)} views`);
    });
  }

  if (summary.topCountries.length > 0) {
    lines.push('', '🌍 Top Countries');
    summary.topCountries.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.name)} - ${formatNumber(item.count)}`);
    });
  }

  if (summary.topReferrers.length > 0) {
    lines.push('', '🔀 Top Referrers');
    summary.topReferrers.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.name)} - ${formatNumber(item.count)}`);
    });
  }

  if (summary.recentClicks.length > 0) {
    lines.push('', '⏱️ Recent Clicks');
    summary.recentClicks.forEach(click => {
      const country = click.country ? ` (${storedText(click.country)})` : '';
      lines.push(`• ${storedText(click.slug)}${country} - ${formatRelativeTime(click.createdAt)}`);
    });
  }

  return lines.join('\n');
}

/**
 * Format click list for display
 */
function formatClickList(
  response: PaginatedResponse<LinkClick>,
  domain: string | undefined,
): string {
  const { items, meta } = response;

  if (items.length === 0) {
    return `No clicks found${domain ? ` for ${domain}` : ''} in the specified time range.`;
  }

  const lines = [
    `Clicks${domain ? ` for ${domain}` : ''} (${meta.offset + 1}-${meta.offset + items.length} of ${formatNumber(meta.total)})`,
    '',
  ];

  items.forEach(click => {
    const country = click.country ? ` (${storedText(click.country)})` : '';
    const time = formatRelativeTime(click.createdAt);
    lines.push(`• ${storedText(click.slug)}${country} → ${storedText(click.targetUrl)} - ${time}`);
  });

  if (meta.hasMore) {
    lines.push('', `... ${formatNumber(meta.total - meta.offset - items.length)} more clicks`);
  }

  return lines.join('\n');
}

/**
 * Format view list for display
 */
function formatViewList(response: PaginatedResponse<PageView>, domain: string | undefined): string {
  const { items, meta } = response;

  if (items.length === 0) {
    return `No page views found${domain ? ` for ${domain}` : ''} in the specified time range.`;
  }

  const lines = [
    `Page Views${domain ? ` for ${domain}` : ''} (${meta.offset + 1}-${meta.offset + items.length} of ${formatNumber(meta.total)})`,
    '',
  ];

  items.forEach(view => {
    const country = view.country ? ` (${storedText(view.country)})` : '';
    const time = formatRelativeTime(view.createdAt);
    lines.push(`• ${storedText(view.path)}${country} - ${time}`);
  });

  if (meta.hasMore) {
    lines.push('', `... ${formatNumber(meta.total - meta.offset - items.length)} more views`);
  }

  return lines.join('\n');
}

/**
 * Format slug stats for display
 */
function formatSlugStats(stats: SlugStats): string {
  const lines = [
    `Statistics for ${storedText(stats.slug)}`,
    '',
    `📊 Overview`,
    `• Total Clicks: ${formatNumber(stats.totalClicks)}`,
    `• Target URL: ${storedText(stats.target || 'Unknown')}`,
  ];

  if (stats.topCountries.length > 0) {
    lines.push('', '🌍 Top Countries');
    stats.topCountries.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.name)} - ${formatNumber(item.count)} clicks`);
    });
  }

  if (stats.topReferrers.length > 0) {
    lines.push('', '🔀 Top Referrers');
    stats.topReferrers.slice(0, 5).forEach((item, i) => {
      lines.push(`${i + 1}. ${storedText(item.name)} - ${formatNumber(item.count)} clicks`);
    });
  }

  if (stats.clicksByDay.length > 0) {
    lines.push('', '📈 Recent Activity');
    // Show last 7 days
    stats.clicksByDay.slice(-7).forEach(day => {
      lines.push(`• ${day.date}: ${formatNumber(day.count)} clicks`);
    });
  }

  return lines.join('\n');
}

/**
 * Get analytics summary
 */
export async function getAnalyticsSummary(
  client: EdgeRouterClient,
  args: {
    domain?: string | undefined;
    days?: number | undefined;
    country?: string | undefined;
    search?: string | undefined;
    include_monitoring?: boolean | undefined;
  },
): Promise<string> {
  // `domain` is an optional SCOPE, not a default: omitting it means all domains.
  const domain = args.domain;

  try {
    const summary = await client.getAnalyticsSummary({
      domain,
      days: args.days,
      // The summary endpoint's own filters (v1.47.0)
      country: args.country,
      search: args.search,
      includeMonitoring: args.include_monitoring,
    });
    return formatAnalyticsSummary(summary);
  } catch (error) {
    return `Error getting analytics summary: ${errorText(error)}`;
  }
}

/**
 * Get paginated clicks
 */
export async function getClicks(
  client: EdgeRouterClient,
  args: {
    domain?: string | undefined;
    days?: number | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
    slug?: string | undefined;
    country?: string | undefined;
  },
): Promise<string> {
  const domain = args.domain;

  try {
    const response = await client.getClicks({
      domain,
      days: args.days,
      limit: args.limit,
      offset: args.offset,
      slug: args.slug,
      country: args.country,
    });
    return formatClickList(response, domain);
  } catch (error) {
    return `Error getting clicks: ${errorText(error)}`;
  }
}

/**
 * Get paginated page views
 */
export async function getViews(
  client: EdgeRouterClient,
  args: {
    domain?: string | undefined;
    days?: number | undefined;
    limit?: number | undefined;
    offset?: number | undefined;
    path?: string | undefined;
    country?: string | undefined;
  },
): Promise<string> {
  const domain = args.domain;

  try {
    const response = await client.getViews({
      domain,
      days: args.days,
      limit: args.limit,
      offset: args.offset,
      path: args.path,
      country: args.country,
    });
    return formatViewList(response, domain);
  } catch (error) {
    return `Error getting page views: ${errorText(error)}`;
  }
}

/**
 * Get slug-specific statistics
 */
export async function getSlugStats(
  client: EdgeRouterClient,
  args: { slug: string; domain?: string | undefined; days?: number | undefined },
): Promise<string> {
  // Required: the same slug can exist on several domains and an unscoped read
  // silently merges their clicks into one total.
  const domain = requireDomain(args.domain);
  if (!domain) {
    return NO_DOMAIN_ERROR;
  }

  try {
    const stats = await client.getSlugStats(args.slug, {
      domain,
      days: args.days,
    });
    return formatSlugStats(stats);
  } catch (error) {
    return `Error getting slug statistics: ${errorText(error)}`;
  }
}

// =============================================================================
// list_audit_logs (v1.50.0)
// =============================================================================

/** Printed cap of a path: the path filter's own limit. */
const AUDIT_PATH_PRINT_MAX = AUDIT_PATH_FILTER_MAX_LENGTH;
/** Printed cap of a name, a login and the short fields (action, domain, source). */
const AUDIT_NAME_PRINT_MAX = AUDIT_ACTOR_FILTER_MAX_LENGTH;
/** The range `Date` can represent, in milliseconds either side of the epoch. */
const DATE_RANGE_MS = 8.64e15;

/** A stored Unix time in seconds as ISO 8601 UTC; a value `Date` cannot hold reads `invalid time`. */
function auditTime(createdAt: number): string {
  const ms = createdAt * 1000;
  if (!Number.isFinite(ms) || Math.abs(ms) > DATE_RANGE_MS) return 'invalid time';
  return new Date(ms).toISOString();
}

/** A stored text field, or undefined when it is null or blank. */
function presentText(value: string | null): string | undefined {
  return value === null || value.trim() === '' ? undefined : value;
}

/** An actor's name or login as printed: cleaned, capped, `<` and `>` replaced. */
function actorPart(value: string): string {
  return printableField(value, AUDIT_NAME_PRINT_MAX, { angleBrackets: true });
}

/**
 * Who made the change: `name <login>`, just the one that is present, or
 * `unknown`. `actorLogin` and `actorName` are the row's stored attribution,
 * and what they hold depends on the pipeline that wrote the row: a dashboard,
 * MCP or API write stores the `Tailscale-User-Login` header (or `api-key`)
 * and the `Tailscale-User-Name` header; the Cloudflare audit poller stores
 * the Cloudflare actor's address or id (or `cloudflare-unknown`) and
 * `Cloudflare <actor type>` when the type is known; an R2 event row stores a
 * fixed label (`external-unattributed`, `cloudflare-lifecycle`,
 * `bifrost-scheduled-backup` or `bifrost-feedback-pipeline`, each with its display name). `<` and `>` in
 * either print as U+FFFD too, so a stored name cannot imitate the
 * `name <login>` form.
 */
function auditActor(entry: AuditLogAttribution): string {
  const name = presentText(entry.actorName);
  const login = presentText(entry.actorLogin);
  const printedName = name === undefined ? undefined : actorPart(name);
  const printedLogin = login === undefined ? undefined : actorPart(login);
  if (printedName !== undefined && printedLogin !== undefined) {
    return `${printedName} <${printedLogin}>`;
  }
  return printedName ?? printedLogin ?? 'unknown';
}

/**
 * One entry as one line; every stored text field printed through
 * `printableField`: `{time} | {action} | {domain} | {path or -} | {actor} | {source} | id {id}`,
 * then ` | moved from {value}` on a move entry that recorded one (v1.51.0).
 */
function auditRow(entry: AuditLogAttribution): string {
  const path = presentText(entry.path);
  const fields = [
    auditTime(entry.createdAt),
    printableField(entry.action, AUDIT_NAME_PRINT_MAX),
    printableField(entry.domain, AUDIT_NAME_PRINT_MAX),
    path === undefined ? '-' : printableField(path, AUDIT_PATH_PRINT_MAX),
    auditActor(entry),
    printableField(entry.source, AUDIT_NAME_PRINT_MAX),
    `id ${entry.id}`,
  ];
  // Where a moved route came from (a migrate's old path, a transfer's source
  // domain), as one last segment, cleaned and capped as `path` is; a row
  // without it is unchanged
  const movedFrom = presentText(entry.movedFrom ?? null);
  if (movedFrom !== undefined) {
    fields.push(`moved from ${printableField(movedFrom, AUDIT_PATH_PRINT_MAX)}`);
  }
  return fields.join(' | ');
}

/**
 * The page as text: a header, one line per entry in the API's order (newest
 * first; a move entry ending ` | moved from {value}`), and a footer naming
 * the next offset when more entries remain (capped at the furthest offset the
 * tool takes; a page starting at it is told to narrow the search instead). No
 * rows reads "no match" only when nothing matches at all; a page past the
 * last match says how many match.
 * `offset` and `days` are the values the tool sent.
 */
function formatAuditLogs(page: AuditLogAttributionPage, offset: number, days: number): string {
  const count = page.items.length;
  const { total } = page.meta;
  if (count === 0) {
    // An empty page is not an empty result: rows match, but the offset is
    // past them
    return total === 0
      ? 'No audit log entries match.'
      : `No audit log entries at offset ${offset}: ${total} match (last ${days} days). Call again with a lower offset.`;
  }
  const lines = [
    `Audit log entries ${offset + 1}-${offset + count} of ${total} (last ${days} days)`,
    ...page.items.map(auditRow),
  ];
  const next = offset + count;
  if (next < total) {
    // A page that starts before the furthest offset and ends past it is told
    // to call again AT that offset (v1.51.0); only a page starting at it is
    // told to narrow the search
    const resume =
      next <= AUDIT_OFFSET_MAX ? next : offset < AUDIT_OFFSET_MAX ? AUDIT_OFFSET_MAX : undefined;
    lines.push(
      resume === undefined
        ? `More entries: offset stops at ${AUDIT_OFFSET_MAX}, so narrow the filters or the days to see them.`
        : `More entries: call again with offset ${resume}.`,
    );
  }
  return lines.join('\n');
}

/**
 * The failure text of a request that did not give a page, chosen from the
 * HTTP status (or the error's type) only: an error's own message, an
 * answer's `message`, `error` or `details` and the status text are text a
 * server, or a store behind it, chose, so none is printed. Each begins with
 * `Error ` (`isRefusal` in `server.ts`), so the call is answered as failed.
 */
export const AUDIT_FAILURE_TEXT = {
  invalid: 'Error listing audit logs: the request was refused as invalid.',
  forbidden: 'Error listing audit logs: not permitted.',
  badPage: 'Error listing audit logs: the answer was not a valid audit log page.',
  unreadable: 'Error listing audit logs: the audit log could not be read.',
} as const;

function auditFailureText(error: unknown): string {
  if (error instanceof AuditLogPageError) return AUDIT_FAILURE_TEXT.badPage;
  if (error instanceof EdgeRouterError) {
    if (error.status === 400) return AUDIT_FAILURE_TEXT.invalid;
    if (error.status === 401 || error.status === 403) return AUDIT_FAILURE_TEXT.forbidden;
  }
  return AUDIT_FAILURE_TEXT.unreadable;
}

/**
 * Search the audit log: who changed what, and when (v1.50.0). Read-only.
 *
 * The dispatcher has already validated the arguments with
 * `ListAuditLogsInputSchema` (`mcp/src/dispatch.ts`), so `days`, `limit` and
 * `offset` hold the caller's values or the schema's defaults and are always
 * sent: the API never applies its wider page size. The client method returns
 * attribution only (the IP address and the raw `details` are dropped at its
 * boundary; from `details` only a move entry's `movedFrom` is read, v1.51.0),
 * and every stored value is printed through `printableField`, so
 * a value cannot forge a row or a line. A failed request answers one of four
 * fixed texts ({@link AUDIT_FAILURE_TEXT}).
 */
export async function listAuditLogs(
  client: EdgeRouterClient,
  args: ListAuditLogsInput,
): Promise<string> {
  // `domain` is an optional SCOPE, not a default: omitting it means all domains.
  const { domain, action, actor, path, source, days, limit, offset } = args;

  try {
    const page = await client.listAuditLogs({
      domain,
      action,
      actor,
      path,
      source,
      days,
      limit,
      offset,
    });
    return formatAuditLogs(page, offset, days);
  } catch (error) {
    return auditFailureText(error);
  }
}
