import {
  ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH,
  AuditActionSchema,
  AuditSourceSchema,
} from '@bifrost/shared';
import { Hono } from 'hono';
import { z } from 'zod';
import { createDb } from '../db';
import {
  getAnalyticsSummary,
  getAuditLogs,
  getClicks,
  getDownloadStats,
  getDownloads,
  getProxyRequests,
  getProxyStats,
  getSlugStats,
  getViews,
} from '../db/queries';
import type { AppEnv } from '../types';
import { errorName } from '../utils/error-name';
import {
  isUnifiedTrafficCaptureActive,
  parseUnifiedTrafficCutoverAt,
  parseUnifiedTrafficRetentionDays,
} from '../utils/unified-traffic';

/**
 * Analytics API routes
 *
 * All endpoints inherit auth from parent admin routes.
 * Rate limiting handled by Cloudflare WAF.
 */
export const analyticsRoutes = new Hono<AppEnv>();

/**
 * Query params schema for summary endpoint
 */
const SummaryQuerySchema = z.object({
  domain: z.string().optional(),
  days: z.coerce.number().min(1).max(365).default(30),
  country: z.string().length(2).toUpperCase().optional(),
  // The one cap, shared with the MCP tool (v1.47.0), after trimming
  search: z.string().trim().max(ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH).optional(),
  includeMonitoring: z
    .enum(['true', 'false'])
    .default('false')
    .transform(value => value === 'true'),
});

/**
 * Query params schema for list endpoints
 */
const ListQuerySchema = z.object({
  domain: z.string().optional(),
  days: z.coerce.number().min(1).max(365).default(30),
  limit: z.coerce.number().min(1).max(1000).default(100),
  offset: z.coerce.number().min(0).default(0),
  slug: z.string().optional(),
  path: z.string().optional(),
  country: z.string().length(2).toUpperCase().optional(),
});

/**
 * Query params schema for slug stats endpoint
 */
const SlugQuerySchema = z.object({
  domain: z.string().optional(),
  days: z.coerce.number().min(1).max(365).default(30),
});

/**
 * Query params schema for downloads list endpoint
 */
const DownloadsListQuerySchema = z.object({
  domain: z.string().optional(),
  days: z.coerce.number().min(1).max(365).default(30),
  limit: z.coerce.number().min(1).max(1000).default(100),
  offset: z.coerce.number().min(0).default(0),
  path: z.string().optional(),
  r2Key: z.string().optional(),
  country: z.string().length(2).toUpperCase().optional(),
});

/**
 * Query params schema for proxy list endpoint
 */
const ProxyListQuerySchema = z.object({
  domain: z.string().optional(),
  days: z.coerce.number().min(1).max(365).default(30),
  limit: z.coerce.number().min(1).max(1000).default(100),
  offset: z.coerce.number().min(0).default(0),
  path: z.string().optional(),
  targetUrl: z.string().optional(),
  country: z.string().length(2).toUpperCase().optional(),
});

/**
 * Query params schema for audit logs endpoint
 */
const AuditListQuerySchema = z.object({
  domain: z.string().optional(),
  // Single source: the canonical 21-value enum from @bifrost/shared. Was an
  // inline copy — a pattern that has drifted before (a stale inline list makes
  // filtering by the missing actions 400 at the edge), so the filter now
  // derives from the shared schema and can never fall behind.
  action: AuditActionSchema.optional(),
  actor: z.string().optional(),
  path: z.string().optional(),
  // Source pipeline filter (v1.28.0): bifrost | r2_event | cf_audit.
  source: AuditSourceSchema.optional(),
  days: z.coerce.number().min(1).max(365).default(30),
  limit: z.coerce.number().min(1).max(1000).default(100),
  offset: z.coerce.number().min(0).default(0),
});

/**
 * GET /api/analytics/summary
 *
 * Returns aggregate statistics for dashboard overview.
 * Includes totals, top items, time series data, and recent activity.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 */
analyticsRoutes.get('/summary', async c => {
  const queryResult = SummaryQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
    country: c.req.query('country'),
    search: c.req.query('search'),
    includeMonitoring: c.req.query('includeMonitoring'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const unifiedTrafficMode: 'off' | 'shadow' =
      c.env.UNIFIED_TRAFFIC_MODE === 'shadow' ? 'shadow' : 'off';
    const summary = await getAnalyticsSummary(db, {
      ...queryResult.data,
      unifiedTrafficEnabled: isUnifiedTrafficCaptureActive(
        c.env.UNIFIED_TRAFFIC_MODE,
        c.env.UNIFIED_TRAFFIC_CUTOVER_AT,
      ),
      unifiedTrafficMode,
      unifiedTrafficCutoverAt: parseUnifiedTrafficCutoverAt(c.env.UNIFIED_TRAFFIC_CUTOVER_AT),
      unifiedTrafficRetentionDays: parseUnifiedTrafficRetentionDays(
        c.env.UNIFIED_TRAFFIC_RETENTION_DAYS,
      ),
    });

    return c.json({
      success: true,
      data: summary,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics summary query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch analytics summary',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/clicks
 *
 * Returns paginated list of link clicks with filtering.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 * - limit: Results per page (default: 100, max: 1000)
 * - offset: Pagination offset (default: 0)
 * - slug: Filter by slug (optional)
 * - country: Filter by country code (optional, 2-letter ISO)
 */
analyticsRoutes.get('/clicks', async c => {
  const queryResult = ListQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    slug: c.req.query('slug'),
    country: c.req.query('country'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const result = await getClicks(db, queryResult.data);

    // Add total count header for pagination
    c.header('X-Total-Count', String(result.meta.total));

    return c.json({
      success: true,
      data: result.items,
      meta: result.meta,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics clicks query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch click analytics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/views
 *
 * Returns paginated list of page views with filtering.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 * - limit: Results per page (default: 100, max: 1000)
 * - offset: Pagination offset (default: 0)
 * - path: Filter by path (optional)
 * - country: Filter by country code (optional, 2-letter ISO)
 */
analyticsRoutes.get('/views', async c => {
  const queryResult = ListQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    path: c.req.query('path'),
    country: c.req.query('country'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const result = await getViews(db, queryResult.data);

    // Add total count header for pagination
    c.header('X-Total-Count', String(result.meta.total));

    return c.json({
      success: true,
      data: result.items,
      meta: result.meta,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics views query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch view analytics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/clicks/:slug
 *
 * Returns detailed statistics for a specific link slug.
 *
 * Path params:
 * - slug: The link slug without its leading slash, as path segments, each
 *   percent-encoded (`pathSegments` in @bifrost/shared; v1.39.0): a
 *   multi-segment slug keeps its slashes, which the dashboard's /api proxy
 *   requires (it refuses `%2F`), and the root slug `/` is the empty
 *   remainder (`/api/analytics/clicks/`). A slug sent as one segment with
 *   `%2F` still reads the same.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 */
analyticsRoutes.get('/clicks/:slug{.*}', async c => {
  const slug = '/' + c.req.param('slug');

  const queryResult = SlugQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const stats = await getSlugStats(db, slug, queryResult.data);

    if (stats.totalClicks === 0) {
      return c.json(
        {
          success: false,
          error: `No clicks found for slug: ${slug}`,
        },
        404,
      );
    }

    return c.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics slug stats query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch slug statistics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/downloads
 *
 * Returns paginated list of file downloads with filtering.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 * - limit: Results per page (default: 100, max: 1000)
 * - offset: Pagination offset (default: 0)
 * - path: Filter by path (optional)
 * - r2Key: Filter by R2 key (optional)
 * - country: Filter by country code (optional, 2-letter ISO)
 */
analyticsRoutes.get('/downloads', async c => {
  const queryResult = DownloadsListQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    path: c.req.query('path'),
    r2Key: c.req.query('r2Key'),
    country: c.req.query('country'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const result = await getDownloads(db, queryResult.data);

    // Add total count header for pagination
    c.header('X-Total-Count', String(result.meta.total));

    return c.json({
      success: true,
      data: result.items,
      meta: result.meta,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics downloads query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch download analytics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/downloads/:path
 *
 * Returns detailed statistics for a specific file download path.
 *
 * Path params:
 * - path: The download path without its leading slash, as path segments,
 *   each percent-encoded, as for slug stats (v1.39.0): the root path `/` is
 *   the empty remainder (`/api/analytics/downloads/`); bare
 *   `/api/analytics/downloads` is the list
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 */
analyticsRoutes.get('/downloads/:path{.*}', async c => {
  const path = '/' + c.req.param('path');

  const queryResult = SlugQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const stats = await getDownloadStats(db, path, queryResult.data);

    if (stats.totalDownloads === 0) {
      return c.json(
        {
          success: false,
          error: `No downloads found for path: ${path}`,
        },
        404,
      );
    }

    return c.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics download stats query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch download statistics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/proxy
 *
 * Returns paginated list of proxy requests with filtering.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 * - limit: Results per page (default: 100, max: 1000)
 * - offset: Pagination offset (default: 0)
 * - path: Filter by path (optional)
 * - targetUrl: Filter by target URL (optional)
 * - country: Filter by country code (optional, 2-letter ISO)
 */
analyticsRoutes.get('/proxy', async c => {
  const queryResult = ProxyListQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
    path: c.req.query('path'),
    targetUrl: c.req.query('targetUrl'),
    country: c.req.query('country'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const result = await getProxyRequests(db, queryResult.data);

    // Add total count header for pagination
    c.header('X-Total-Count', String(result.meta.total));

    return c.json({
      success: true,
      data: result.items,
      meta: result.meta,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics proxy query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch proxy analytics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/proxy/:path
 *
 * Returns detailed statistics for a specific proxy path.
 *
 * Path params:
 * - path: The proxy path without its leading slash, as path segments, each
 *   percent-encoded, as for slug stats (v1.39.0): the root path `/` is the
 *   empty remainder (`/api/analytics/proxy/`); bare `/api/analytics/proxy`
 *   is the list
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - days: Time range in days (default: 30, max: 365)
 */
analyticsRoutes.get('/proxy/:path{.*}', async c => {
  const path = '/' + c.req.param('path');

  const queryResult = SlugQuerySchema.safeParse({
    domain: c.req.query('domain'),
    days: c.req.query('days'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const stats = await getProxyStats(db, path, queryResult.data);

    if (stats.totalRequests === 0) {
      return c.json(
        {
          success: false,
          error: `No proxy requests found for path: ${path}`,
        },
        404,
      );
    }

    return c.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics proxy stats query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch proxy statistics',
      },
      500,
    );
  }
});

/**
 * GET /api/analytics/audit
 *
 * Returns paginated list of audit logs with filtering.
 *
 * Query params:
 * - domain: Filter by domain (optional)
 * - action: Filter by action type — any canonical AuditActionSchema value (optional)
 * - actor: Filter by actor login (optional)
 * - path: Substring of the path, matched literally; case-insensitive for ASCII letters only (`%` and `_` are text; v1.50.0); also matches a migrate entry's old path (v1.51.0) and the old place of a renamed or moved file (optional)
 * - source: Filter by source pipeline: bifrost, r2_event, cf_audit (optional)
 * - days: Time range in days (default: 30, max: 365)
 * - limit: Results per page (default: 100, max: 1000)
 * - offset: Pagination offset (default: 0)
 */
analyticsRoutes.get('/audit', async c => {
  const queryResult = AuditListQuerySchema.safeParse({
    domain: c.req.query('domain'),
    action: c.req.query('action'),
    actor: c.req.query('actor'),
    path: c.req.query('path'),
    source: c.req.query('source'),
    days: c.req.query('days'),
    limit: c.req.query('limit'),
    offset: c.req.query('offset'),
  });

  if (!queryResult.success) {
    return c.json(
      {
        success: false,
        error: 'Invalid query parameters',
        details: queryResult.error.issues,
      },
      400,
    );
  }

  try {
    const db = createDb(c.env.DB);
    const result = await getAuditLogs(db, queryResult.data);

    // Add total count header for pagination
    c.header('X-Total-Count', String(result.meta.total));

    return c.json({
      success: true,
      data: result.items,
      meta: result.meta,
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: 'error',
        message: 'Analytics audit query failed',
        errorName: errorName(error),
      }),
    );

    return c.json(
      {
        success: false,
        error: 'Failed to fetch audit logs',
      },
      500,
    );
  }
});
