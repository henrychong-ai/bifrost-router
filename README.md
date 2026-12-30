# Bifrost — Self-Hosted URL Shortener & Edge Router for Cloudflare Workers

<p align="center">
  <img src="docs/images/bifrost-logo.webp" alt="Bifrost Logo" width="600" />
</p>

> A free, self-hosted alternative to bit.ly and Rebrandly — built on Cloudflare Workers with zero server costs

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.1-blue)](https://www.typescriptlang.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-orange)](https://workers.cloudflare.com/)

> **For full technical specifications and architecture details, see [AGENTS.md](AGENTS.md). For version history, see [CHANGELOG.md](CHANGELOG.md).**

A lightweight, high-performance edge router and URL shortener built on Cloudflare Workers and the Hono framework. Replace paid link shorteners like bit.ly, Rebrandly, and TinyURL with your own self-hosted solution. Manage URL redirects, reverse proxies, and R2 bucket file serving through a simple API — all configuration stored in Cloudflare KV for instant global propagation across 300+ edge locations.

### Why Bifrost?

| | **Bifrost** | **bit.ly / Rebrandly** | **YOURLS** | **Kutt** |
|---|---|---|---|---|
| **Cost** | Free (Cloudflare free tier) | $35-$300+/month | Free (self-hosted) | Free (self-hosted) |
| **Infrastructure** | Serverless (zero servers) | Managed SaaS | PHP + MySQL server | Node.js + Docker |
| **Latency** | ~30-90ms (edge cached) | ~100-200ms | ~200-500ms | ~100-300ms |
| **Global CDN** | 300+ Cloudflare locations | Yes | No (single server) | No (single server) |
| **Custom domains** | Unlimited | 1-10 (plan dependent) | 1 | Unlimited |
| **Reverse proxy** | Yes | No | No | No |
| **R2 file serving** | Yes | No | No | No |
| **API management** | Full REST API + MCP | REST API | REST API | REST API |
| **Setup time** | ~15 minutes | Instant (SaaS) | ~30 minutes | ~30 minutes |

## Features

- **Dynamic Routing** — Configure routes via API without redeployment
- **Three Route Types**:
  - `redirect` — URL redirects (301, 302, 307, 308) to an `https://`, `http://`, `mailto:` or `tel:` address
  - `proxy` — Reverse proxy to external URLs, for sites that need no sign-in and no cookies from their server
  - `r2` — Serve content from R2 buckets
- **Case-Insensitive Paths** — Visitors can use any case in the URL (`/LinkedIn`, `/LINKEDIN`, `/linkedin` all match the same route)
- **KV-Powered** — Route changes reach every location within about a minute
- **Admin API** — Full CRUD operations with API key authentication, search, and pagination
- **Forgiving Search** (v1.38.0) — route and QR search ignores case and separators (`summer sale`, `Summer_Sale` and `summersale` all find `/summer-sale`), takes words in any order, and lists the closest path matches first; the same matcher drives the API, the dashboard, Cmd+K and the MCP list tools
- **Admin Dashboard** — React SPA with Command Palette (Cmd+K), filters, analytics, R2 Storage browser with file preview (images, PDFs) and standalone target links
- **MCP Server** — AI-powered route and R2 storage management via Claude Code/Desktop, with a read-only audit log search (30 tools)
- **QR Codes** (v1.30.0; vCard 3.0 contact cards v1.42.0) — unified QR resource (URL / text / Wi-Fi / vCard 3.0 contact card with typed phones and an address) with optional route linking (re-point, never reprint), a preset registry for your own branding, live preview, SVG + PNG export, and authed-only image serving. Since v1.38.0 the editor links a code to an existing route or creates a new 302 redirect for it, and an edit sends only the fields you changed. A route or QR record stored in a shape that cannot be read is listed as "Unreadable record" with a Delete action, never served, and answers a coded 409 on any other read or write
- **UTM Tracking** (v1.38.0) — the route dialog edits the five UTM tags of a redirect target, lowercased, with a live final-target preview; an untouched stored target is never rewritten (dashboard only: the API and MCP see an ordinary target URL)
- **Link-Naming Advice** (v1.38.0) — the route and QR dialogs flag file extensions, dates and version words in a link's name, as advice that never blocks a save
- **User Guide** (v1.30.0) — in-dashboard guide (12 task-first sections) with a first-visit welcome dialog, contextual ? help links, an MCP integration tab, and dated changelog
- **Operational Analytics** — domain-aware full URLs, redirect/proxy/service-page leaders, recent activity, period comparisons, and actionable traffic signals; Cloudflare Health Checks are excluded by default
- **Wildcard Patterns** — Support for path patterns like `/blog/*`, at most eight levels deep before the `/*`
- **R2 Storage Management** — Browse, upload, download, rename, move, and delete R2 objects via API and dashboard
- **Range & Conditional R2 Serving** (v1.33.0) — byte-range resume and media seeking (206 with absolute `Content-Range`, suffix ranges included; `If-Range` strict since v1.49.0: one strong ETag or the exact `Last-Modified`, else the whole file; a range past the end gets 416), cache revalidation (304), and precondition failures (412), served straight from R2 with a quoted `ETag` and `Last-Modified` on every response. A HEAD is answered from the file's stored details, without reading the file. File routes answer GET and HEAD only: OPTIONS gets `204` and any other method `405`, both with `Allow: GET, HEAD, OPTIONS`
- **Link Previews for File Routes** (v1.48.0) — an `r2` route can carry a preview title, description, image and video size; WhatsApp, LinkedIn, Slack, iMessage and similar link-preview fetchers get an Open Graph card while people still get the file. Opt-in per route, and dormant until you configure it (see "Optional: Link previews for file routes"). A picture of the file itself on the card is possible too, off until you turn it on
- **Link Galleries** — one public page at the root of a link domain that lists only the links you mark for it, in your own colours, with a switch per domain for the page and for search engines. Off, and possible on no domain until you name one (see "Optional: Link galleries")
- **CDN Cache Purge** — Purge Cloudflare edge cache globally for R2 objects via Zone Cache Purge API, automatically on every route and object mutation as well as on demand
- **Route Domain Transfer** — Move routes between domains preserving configuration and audit trail
- **R2 Backup System** — Automated daily backups of routes and QR codes, only ever added, with health monitoring and optional Slack alerts; commands to check a downloaded backup, to try it on your computer, and to bring missing links and QR codes back (D1 covered by Time Travel). See [Backups](#backups-how-long-they-are-kept-and-whether-one-can-be-used)
- **API Shield** — OpenAPI schema validation at the Cloudflare edge
- **Built on Hono** — Fast, lightweight, TypeScript-first

### Security Features

- **Multi-Domain Routing** — Single worker handles multiple custom domains
- **Domain-Restricted Admin API** — Admin API only accessible from designated domain
- **Timing-Safe Auth** — API key comparison resistant to timing attacks
- **SSRF Protection** — Blocks proxy requests to private/internal IPs
- **Proxied sites kept apart** — The Worker sends a proxy target none of the visitor's cookies, sign-in or address headers, drops the cookies it sets, and refuses its service workers
- **Path Traversal Protection** — R2 keys sanitized to prevent directory traversal
- **Rate Limiting** — Via Cloudflare WAF (Worker middleware available if needed). **Recommended if you serve large public R2 objects:** add a WAF rate-limit rule scoped to your R2-serving paths and keyed on client IP. Range and conditional requests bypass the edge cache by design, and one that ends as a full 200 counts as a download, so the download count is no measure of people. Never key such a rule on a caller-controlled header.
- **Service-Binding Fetch Resilience** — Worker-to-Worker service-binding calls are wrapped in `try/catch` via the `safeServiceFetch` helper, so URL-parse errors and binding failures become 503s + warn logs instead of `scriptThrewException` worker errors
- **Credential Redaction in Analytics (v1.36.0)** — short links are routinely used as the landing URL of a magic-link or OAuth flow, so the four per-feature recorders store `[redacted]` for credential-named query values in both `query_string` and `referrer`. Campaign parameters (`utm_*` and the rest) stay byte-identical. See [Analytics credential redaction](#analytics-credential-redaction-v1360)
- **Route-Target Credential Guard (v1.36.0)** — creating, updating, re-enabling, seeding or transferring a route whose TARGET carries a credential-named parameter is refused unless the operator acknowledges it. A target is stored in KV, copied into the click analytics and exercised by every visitor to the short link

### Project Structure

```
bifrost/                         # pnpm monorepo
├── src/                         # Main edge router Worker
├── shared/                      # Shared types, schemas, HTTP client
├── mcp/                         # MCP server for AI route management
└── admin/                       # React SPA admin dashboard
```

## Fork & Deploy Guide

This repo is designed as a forkable template. Follow these steps to deploy your own instance.

### Prerequisites

- Node.js 26.12.1 or later (see `.nvmrc`). It ships no Corepack; the next line installs it. The MCP server alone also builds and runs on Node.js 24.22.1 or later
- [pnpm](https://pnpm.io/) 12, through Corepack 0.35.0 or newer: run `npm install --global corepack@0.37.0 && corepack enable` once (add `--force` if npm says that a `yarn` or `pnpm` command already exists). The version `package.json` pins then starts by itself inside the checkout. An older Corepack fails with `Cannot find module …/pnpm.cjs`
- A [Cloudflare account](https://dash.cloudflare.com/sign-up) with Workers enabled (free plan works)
- The [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/). Step 1 installs it with the other packages: write `pnpm exec wrangler` where a command below says `wrangler`, or install it globally. After Step 1 sign in once with `pnpm exec wrangler login`

### Step 1: Fork & Clone

```bash
# Fork via GitHub UI, then clone your fork
git clone https://github.com/YOUR-USERNAME/bifrost-router.git
cd bifrost-router
pnpm install
pnpm -C shared build   # the Worker, the dashboard and the MCP server use what this builds
```

> **⚠️ Upgrading from before v1.60.0? Do not deploy yet.** First follow "Before you
> deploy" in the [changelog of v1.60.0](CHANGELOG.md): run the check of your routes,
> and set the new Slack settings if you use the notices. Some proxies, redirects and
> wildcards stop working with it.
>
> **After every update of your checkout, run `pnpm install` once, then
> `pnpm -C shared build`.** Then deploy the Worker, rebuild the dashboard, and
> rebuild and reconnect the MCP server, in this order. Before `pnpm install` no
> script starts (`ERR_PNPM_VERIFY_DEPS_BEFORE_RUN`), so nothing is built or
> deployed with old packages. Without a terminal (a script, a server):
> `CI=true pnpm install --frozen-lockfile`. If your fork added settings under
> `pnpm` in `package.json` (an override, a patch), move them to
> `pnpm-workspace.yaml`: pnpm 12 does not read them in `package.json`.

### Step 2: Create Cloudflare Resources

Run these commands to create the required Cloudflare resources. Save the IDs printed by each command.

```bash
# KV namespace for route storage
wrangler kv namespace create ROUTES
wrangler kv namespace create ROUTES --preview    # For local dev

# D1 database for analytics
wrangler d1 create bifrost-analytics

# R2 buckets (create only the ones you need)
wrangler r2 bucket create files              # Default file serving
wrangler r2 bucket create assets             # Brand/static assets
wrangler r2 bucket create bifrost-backups    # Automated backups, kept until you delete them (see "Backups")
wrangler r2 bucket create bifrost-feedback   # Screenshots of the reports sent from the dashboard's Feedback page
# Optional per-user buckets:
# wrangler r2 bucket create files-user1
# wrangler r2 bucket create files-user2
```

### Step 3: Configure wrangler.toml

Replace all placeholder IDs with the values from Step 2:

```toml
# KV namespace (paste your IDs)
[[kv_namespaces]]
binding = "ROUTES"
id = "paste-your-kv-namespace-id"
preview_id = "paste-your-kv-preview-id"

# D1 database (paste your ID)
[[d1_databases]]
binding = "DB"
database_name = "bifrost-analytics"
database_id = "paste-your-d1-database-id"
preview_database_id = "paste-your-dev-d1-database-id"

# R2 buckets (remove any you don't need)
[[r2_buckets]]
binding = "FILES_BUCKET"
bucket_name = "files"
preview_bucket_name = "files-dev"

[[r2_buckets]]
binding = "ASSETS_BUCKET"
bucket_name = "assets"
preview_bucket_name = "assets-dev"

[[r2_buckets]]
binding = "BACKUP_BUCKET"
bucket_name = "bifrost-backups"
preview_bucket_name = "bifrost-backups-dev"

[[r2_buckets]]
binding = "FEEDBACK_BUCKET"
bucket_name = "bifrost-feedback"
preview_bucket_name = "bifrost-feedback-dev"

# Set your admin API domain, and the address that /.well-known/security.txt names
# (without it the file names security@example.com). Keep the other [vars]
[vars]
ENVIRONMENT = "production"
ADMIN_API_DOMAIN = "bifrost.yourdomain.com"
SECURITY_CONTACT_EMAIL = "security@example.com"   # your own address
```

Also update the `[env.dev]` section with your dev domain.

**Give every KV, D1 and R2 binding a preview value** (`preview_id`,
`preview_database_id`, `preview_bucket_name`). `wrangler dev --remote` binds
that one, and your **production** resource where there is none. Use the
resources `[env.dev]` binds. `pnpm run check` fails when a preview value is
missing or names a production resource. The resources need to exist only for
`--remote` and the `dev` environment (`wrangler d1 create
bifrost-analytics-dev`, `wrangler r2 bucket create files-dev`, and so on);
local `pnpm run dev` only names its own storage after them.

> **Remove what you do not have, in both environments.** Every bucket and every service that `wrangler.toml` names must exist, or the deployment fails: take out the `files-user…` buckets you did not create, and the `[[services]]` entry `your-site-worker`, or name a Worker of your own there. The Worker itself needs only KV (ROUTES) and D1 (DB). Without `BACKUP_BUCKET` there are no backups, and without `FEEDBACK_BUCKET` the Feedback page cannot store a report; `pnpm run check` expects both.

The example `[env.dev]` repeats every binding with isolated placeholder
resources because Wrangler environments do not inherit bindings. Replace both
production and development placeholders before using either deployment target;
keep the development D1/KV/R2/service resources separate from production.

### Step 4: Configure Your Domains

Edit `src/types.ts` to list your domains:

```typescript
export const SUPPORTED_DOMAINS = [
  'yourdomain.com',
  'link.yourdomain.com',
  'bifrost.yourdomain.com',    // Admin API domain
] as const;
```

This is one of several places. [AGENTS.md, "Adding a New Supported Domain"](AGENTS.md#adding-a-new-supported-domain) lists them all: without them the dashboard, the MCP tools or API Shield refuse the domain. Then run `pnpm -C shared build` again.

If you added or removed file buckets, change them everywhere: `R2_BUCKETS` in `src/types.ts` and `shared/src/types.ts`, `BUCKET_BINDINGS` and `Bindings` in `src/types.ts`, both environments of `wrangler.toml`, and the bucket lists in `openapi/bifrost-api.yaml`.

**Optional: CDN Cache Purge** — To enable global cache purge for R2 objects, configure zone IDs and R2 custom domains in `shared/src/types.ts` (since v1.48.0; the Worker's `src/types.ts` re-exports them), then rebuild `shared` (`pnpm -C shared build`):

```typescript
export const CLOUDFLARE_ZONE_IDS: Record<string, string> = {
  'yourdomain.com': 'your-zone-id-from-cloudflare-dashboard',
};

export const R2_BUCKET_CUSTOM_DOMAINS: Record<string, string[]> = {
  files: ['files.yourdomain.com'],  // If you have R2 custom domains
};
```

The same `R2_BUCKET_CUSTOM_DOMAINS` map decides which buckets can hold a link-preview image (see "Optional: Link previews for file routes"). The dashboard keeps its own copy for its file previews, `R2_BUCKET_CUSTOM_DOMAINS` in `admin/src/lib/constants.ts` (one domain per bucket): fill both.

### Step 5: Run Database Migrations

```bash
# Apply all migrations to production D1
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0000_large_slipstream.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0001_add_analytics_fields.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0002_analytics_indexes.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0003_add_query_string.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0004_file_downloads.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0005_proxy_requests.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0006_audit_logs.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0007_add_cache_status.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0008_file_comments.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0009_feedback.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0010_external_audit_capture.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0011_unified_traffic_events.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0012_feedback_priority_scale.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0013_qr_recent.sql
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0014_link_galleries.sql

# For local dev, use --local instead of --remote
# For the dev environment: wrangler d1 execute bifrost-analytics-dev --env dev --remote --file=…
```

> With `preview_database_id` set, Wrangler's output is misleading twice.
> `wrangler d1 execute … --remote` prints "Executing on preview database", yet it
> runs on `database_id`, your production database: the id it prints in brackets
> is the one used, and only `--preview` selects the preview database. And
> `wrangler deploy` lists the preview database's id beside the `DB` binding, yet
> it deploys the Worker with `database_id`.

> **Upgrading an existing deployment to the release with link galleries?**
> Apply `0014` to each environment **before** deploying that Worker there
> (`pnpm run db:migrate:v14:prod` for production, `pnpm run db:migrate:v14:dev`
> for the `dev` environment's own database, or the `0014` line above). It adds
> two empty tables and switches nothing on; a second apply changes nothing, and
> an older Worker ignores them.

> **Upgrading an existing deployment to v1.41.0?** Apply `0013` to each
> environment **before** deploying the v1.41.0 Worker there
> (`pnpm run db:migrate:v13:prod` for production, `pnpm run db:migrate:v13:dev`
> for the `dev` environment's own database, or the `0013` line above). It adds the
> `qr_recent` table, where each QR create records its code (and each delete
> marks it, one row per incarnation) so every listing shows it before KV's
> listing catches up. It is additive and idempotent
> (`IF NOT EXISTS`): a second apply changes nothing, and a Worker rolled back
> to v1.40.x ignores the table. A Worker deployed without it still works; a
> new QR code then shows only once KV's listing catches up (about a minute),
> with a warning naming the missing table per QR create and delete, and once
> per Worker isolate on QR listings.

> **Upgrading an existing deployment to v1.34.0?** `0012` is a **one-shot** data
> migration, not a plain schema add. It rescales `feedback.priority` to the
> P0-P3 scale (old `0` none and `4` low become `3`; old `1`, `2`, and `3` keep
> their numbers, so a `1` now reads P1 - Urgent, a `2` reads P2 - Important, and
> a `3` reads P3 - Routine), moves the column to `NOT NULL DEFAULT 3`, and
> **drops `severity`** — any stored severity values are lost, so export the
> table first if you want them (`GET /api/feedback/export?format=json`).
>
> **Deploy the v1.34.0 Worker to an environment FIRST, then apply `0012` to that
> environment in the same window, once per environment, never twice.** The
> migration drops `severity`, and the old Worker names that column on every
> feedback insert and read — apply it first and every feedback submit, list,
> detail, and export returns a 500 (`no such column: severity`) until the deploy
> lands. Deploying first is free: the new Worker never names `severity` and
> writes priority `3` explicitly on create, which the rescale leaves alone. Do
> not triage between the two steps, though — a priority set to `0` before the
> rescale runs is mapped down to `3` along with the legacy zeroes.
>
> **Never run it twice**: a replay maps every deliberate P0 back down to P3.
> Check first — `dflt_value` of `3` means it is already applied:
>
> ```bash
> wrangler d1 execute bifrost-analytics --remote \
>   --command "SELECT dflt_value FROM pragma_table_info('feedback') WHERE name='priority'"
> ```

### Step 6: Set Secrets & Deploy

```bash
# Set your admin API key (you'll be prompted to enter it)
wrangler secret put ADMIN_API_KEY

# Optional: Set Cloudflare API token for CDN cache purge
# (requires Zone > Cache Purge permission). The Storage page says so when
# Cloudflare refuses it
wrangler secret put CLOUDFLARE_API_TOKEN

# Optional: Slack notices. One bot token, and a channel id for each notice you
# want; a notice without a channel is off (see "Optional: Slack notices" below)
wrangler secret put SLACK_BOT_TOKEN
wrangler secret put BACKUP_ALERT_SLACK_CHANNEL
wrangler secret put FEEDBACK_SLACK_CHANNEL

# Deploy (after `pnpm -C shared build`, see Step 1)
pnpm run deploy
```

Then add each of your domains, the admin API's too, to the Worker as a [Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) in the Cloudflare Dashboard. Until then no address reaches it: `wrangler.toml` turns the `workers.dev` address off.

[docs/secrets.md](docs/secrets.md) lists every secret: what it opens, how to change it, and what to do after a leak.

### Step 7: Verify

```bash
# Health check
curl https://bifrost.yourdomain.com/health

# Create your first route (writes name their domain in ?domain= or X-Domain)
curl -X POST 'https://bifrost.yourdomain.com/api/routes?domain=yourdomain.com' \
  -H "X-Admin-Key: your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "path": "/github",
    "type": "redirect",
    "target": "https://github.com/YOUR-USERNAME",
    "statusCode": 302
  }'
```

### Optional: Admin Dashboard

The admin dashboard is a React SPA that connects to your Bifrost API.

Its home page is an operational overview rather than a raw event dump. It shows
canonical source URLs (domain plus path), **Top Routes - Redirect**,
**Top Routes - Proxy**, **Top Website Pages** for service-bound HTML, recent activity, period
comparisons, leading domains/countries/referrers, and actionable signals such as
proxy 5xx rates, low R2 cache-hit rates, scanner-like paths, and material traffic
changes. Cloudflare Health Checks are excluded by default and can be restored
with the labelled toggle. Dashboard analytics inherit the same admin API-key
middleware as route management. The route dialog can also make a file route's
link-preview image in the browser, from a moment of the route's film, the
first page of its PDF or an image on your computer (see "Optional: Link previews for file routes").

```bash
# Development: the Vite dev server proxies /api to your Worker and adds the key
cat > admin/.env.local << 'EOF'
DASHBOARD_DEV_API_URL=https://bifrost.yourdomain.com
DASHBOARD_DEV_ADMIN_API_KEY=your-admin-api-key
EOF
pnpm -C admin dev    # Runs on port 3001

# Production (Docker): build from the repository root (no build arguments)
docker build -f admin/Dockerfile -t bifrost-dashboard:latest .

docker run -p 127.0.0.1:3001:3001 \
  -e API_PROXY_ORIGIN=https://bifrost.yourdomain.com \
  -e ADMIN_API_KEY=your-api-key \
  -e R2_PREVIEW_ORIGINS="https://files.yourdomain.com" \
  bifrost-dashboard:latest
```

**The dashboard never holds the admin key (v1.39.0).** The browser calls only
the dashboard's own origin. The container's nginx proxies `/api/` to your Worker
and adds `X-Admin-Key` from the container's `ADMIN_API_KEY`, which it keeps in
a root-only file: the key is not in the image, the bundle, any file the browser
can load, or a log. Under `pnpm dev` the Vite dev server does the same from
`admin/.env.local` (`DASHBOARD_DEV_*`, never `VITE_*`, which Vite hands to the
browser).

| Container input | | |
|---|---|---|
| `API_PROXY_ORIGIN` | **required** | The Worker the `/api` proxy reaches: an https origin with no port or path, such as `https://bifrost.yourdomain.com` (your `ADMIN_API_DOMAIN`). The container must be able to reach it (outbound HTTPS and DNS); its certificate is verified. |
| `ADMIN_API_KEY` | **required** | The Worker's admin key, read at start. The container refuses to start without it, or with whitespace, `"`, `\` or `$` in it. |
| `DASHBOARD_HOSTNAMES` | optional | The host names the browser opens the dashboard by, besides `localhost` and `127.0.0.1` (space-separated, such as `dashboard.yourdomain.com`; a single-label LAN, Docker or Kubernetes service name is accepted; never the Worker's own host). Any other `Host` gets no answer (`/health` aside, answered for any `Host`, so a load balancer or Kubernetes probe by address works), so set it whenever the dashboard sits behind a front door with its own name, and have that front door **pass the browser's `Host` header through unchanged**: the proxy compares a request's `Origin` with it. Not needed by the `:tailscale` image. |
| `DASHBOARD_LISTEN_ADDRESS` | optional | The IPv4 address nginx listens on, port 3001 (default `0.0.0.0`, which Docker port publishing needs). Both plain compose files pass it from `.env` (v1.40.0), and their healthcheck reads the same value. Leave it unset with the `:tailscale` image. |
| `DASHBOARD_TAILSCALE_SERVE` | optional | `off` (default) or `on`, which the `:tailscale` image sets: Tailscale Serve, in the same container, is the one way in, so nginx listens only on a root-only Unix socket and trusts the `Tailscale-User-*` identity and `X-Forwarded-Host` Serve sets. Never set it where anything else can reach nginx: off, a client's `Tailscale-User-*` headers are ignored, never forwarded. |
| `CSP_MODE` | optional | `enforce` (default) or `report-only` for the page policy. `/api` answers always carry an enforced `default-src 'none'; sandbox` policy. |
| `CSP_REPORT_ORIGIN` | optional | The dashboard's own https origin. Set, browsers report policy violations to `<origin>/csp-report` (a bounded, rate-limited receiver that logs metadata only); unset, no reporting. |
| `R2_PREVIEW_ORIGINS` | optional | The R2 custom-domain origins the dashboard previews PDFs from (the hosts in `R2_BUCKET_CUSTOM_DOMAINS` in `admin/src/lib/constants.ts`), space-separated bare `https://host[:port]` origins, added to `object-src` and `frame-src`. |
| `API_PROXY_RESOLVER` | optional | IPv4 DNS resolvers nginx resolves the Worker with (default `1.1.1.1 1.0.0.1`). |

The container validates every value and refuses to start on a bad or missing
one. With Docker Compose, `admin/docker-compose.yml` builds the image and passes
these through from your shell or a `.env` file:
`API_PROXY_ORIGIN=https://bifrost.yourdomain.com ADMIN_API_KEY=your-api-key docker compose -f admin/docker-compose.yml up --build`.

> **⚠️ The dashboard's security boundary is whoever can reach it.** It has no
> login of its own, and its `/api` proxy authenticates every call with the admin
> key, so anyone who can open the dashboard can use the full admin API through
> it. Publish it only on a private network or behind an authenticating front
> door: Tailscale Serve (as the `:tailscale` image does), Cloudflare Access or
> similar, never directly on the internet. The compose files and the `docker
> run` example above bind it to `127.0.0.1`. A page on another site cannot use
> it through a visitor's browser: the proxy forwards only the dashboard's own
> requests (its `X-Bifrost-Dashboard` header, same-origin fetch metadata and
> `Origin`), except a same-origin film load from a signed media address (see
> "Films in the dashboard"), and only for the host names above.

**Audit rows and logs.** The Worker's audit rows name the actor from the
`Tailscale-User-Login` header: behind the `:tailscale` image that is the
viewer's Tailscale identity, set by Serve; anywhere else the proxy sends none,
so the actor is `api-key`. The row's IP address is the dashboard container's
egress address, not the viewer's. nginx logs request metadata only (method, a
fixed scope, status, sizes, timings), never the URL, query, Referer or a
forwarded header; its error log names the request line, the client address and
the Referer of a call that fails at the proxy. The `/api` proxy never forwards
the browser's `Cookie`, `Authorization`, `Proxy-Authorization`,
`Cf-Access-Jwt-Assertion` or `X-Forwarded-Access-Token` header (a front door's
session, credentials or token); a front door that adds another header should
drop it itself. `DASHBOARD_HOSTNAMES` takes DNS names (letters, digits, hyphens
and dots; no underscore).

> **⚠️ Upgrading the `:tailscale` dashboard to v1.41.0:** the healthcheck in
> `admin/docker-compose.tailscale.yml` asks nginx over its Unix socket only (no
> TCP fallback), so this compose file needs a **v1.39.0 or later** `:tailscale`
> image. To roll the image back to a release before v1.39.0, take that
> release's compose file too: with this one, Docker reports the older
> container unhealthy (it keeps serving, and nothing restarts it).

**Upgrading from v1.38 or earlier:** the image no longer takes the
`VITE_API_URL` build argument and no longer serves `/env-config.js`. Set
`API_PROXY_ORIGIN` (the URL you used for `VITE_API_URL`) and keep
`ADMIN_API_KEY` in the container's environment. Behind your own front door,
add `DASHBOARD_HOSTNAMES` for the name the browser uses and pass its `Host`
through unchanged. Every dashboard API call now reaches the Worker from the
container's egress IP: a per-IP rate limit on the admin host's `/api/` counts
all operators as one client (size it for all of them, or exempt that IP), and
any Cloudflare Access policy or IP rule there must let that IP through
([Cloudflare WAF](docs/cloudflare-waf.md#rule-2-rate-limit-the-admin-api)).
The `:tailscale` image now serves nginx on a Unix socket
that Tailscale Serve proxies to (no TCP port: tailscaled's userspace
networking would hand tailnet connections to a loopback port around Serve):
take the new `admin/docker-compose.tailscale.yml`, whose healthcheck uses the
socket; it needs no `DASHBOARD_HOSTNAMES`. Since v1.41.0 that healthcheck asks
the socket only (no TCP fallback), so the compose file needs a v1.39.0 or later
`:tailscale` image: rolling back further needs that release's compose file. Rename `VITE_API_URL` and
`VITE_ADMIN_API_KEY` in `admin/.env.local` to `DASHBOARD_DEV_API_URL` and
`DASHBOARD_DEV_ADMIN_API_KEY`. The admin API now allows no CORS origin: the
dashboard calls the Worker server-side.

### Optional: MCP Server

The MCP server lets you manage routes through Claude Code or Claude Desktop using natural language.

```bash
# Build the MCP server
pnpm -C shared build
pnpm -C mcp build
```

Add to your Claude Code config (`~/.claude.json`):

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "node",
      "args": ["/absolute/path/to/bifrost-router/mcp/dist/index.js"],
      "env": {
        "EDGE_ROUTER_API_KEY": "your-admin-api-key",
        "EDGE_ROUTER_URL": "https://bifrost.yourdomain.com"
      }
    }
  }
}
```

There is no default-domain variable: since v1.35.0 every route, QR and slug-stats call names its own domain, and only the analytics tools other than slug stats (summary, clicks, views and the audit log) take an optional domain (omit it for all domains).

For Claude Desktop, add the same entry (with full executable paths) to `~/Library/Application Support/Claude/claude_desktop_config.json` and restart the app. Or open this repo in Claude Code and ask it to **"install mcp"** — it will configure both surfaces for you.

See [`mcp/README.md`](./mcp/README.md) for full setup and the 30-tool reference.

### Optional: CI/CD

A GitHub Actions template is provided at `.github/workflows/ci-cd.yml.example`.

It runs the checks of `ci.yml` and then deploys, but only a version tag in its complete form (`v1.2.3`), or a manual run of `main` or of such a tag. Any other run, also of a tag such as `v1draft`, runs the checks and stops. A running deployment is never cancelled by a later one. One that is still waiting can be: only one can wait, and a newer one takes its place.

1. **Make an environment for the secrets first** (Settings → Environments, for example `production`), and allow only `main` and tags like `v*` under "Deployment branches and tags". A secret of the repository itself can be read by every branch that somebody pushes, because the branch brings its own workflow file; a rule for tags does not change that. In a private repository an environment with secrets needs GitHub Pro, Team or Enterprise, and a required review before each deployment needs Enterprise; in a public one every plan has both.
2. Add these secrets to the environment, not to the repository:
   - `CLOUDFLARE_API_TOKEN` — Cloudflare API token with Workers Edit scope
   - `CLOUDFLARE_ACCOUNT_ID` — Your Cloudflare account ID
   - `TS_OAUTH_CLIENT_ID` and `TS_OAUTH_SECRET` — for the last job, which reaches your server over Tailscale. It deploys nothing until you write your server's command into it; remove it if you deploy the dashboard another way
   - The dashboard image takes no build argument: set `API_PROXY_ORIGIN` and `ADMIN_API_KEY` in the container's environment on the server (for the Tailscale image, in `admin/auth.env`)
3. Copy the example to `ci-cd.yml` and keep it: a test compares it with `ci.yml`. In your copy take the comment off `environment: production` in the three deployment jobs. Then switch off the workflow "CI" on GitHub's Actions page, or every push is checked twice. From then on a tag that does not begin with `v` and a digit starts no run at all: `ci.yml` checked those.

**Before the first deployment:**

- **Decide who may deploy.** Whoever can push a version tag or start a run on `main` can. Make a ruleset (Settings → Rules → Rulesets) for tags like `v*`, so that only the people who release create, move and delete them, and one that protects `main`. In a private repository rulesets need Pro, Team or Enterprise.
- **Deploy the image by its digest, not by its tag.** It is the Tailscale image, pushed as `:tailscale`, which `admin/docker-compose.tailscale.yml` pulls. The environment does not cover it: whoever can push a branch can put another image under that tag, with the workflow's own token. The last job has the digest of the image that this run built.
- **Pin the actions** that are not GitHub's own (`gitleaks/…`, `docker/…`, `tailscale/…`) to a full commit, with the version as a comment: a tag such as `@v4` can be moved to other code, which then runs with your secrets.

**When you add a check to `ci.yml`,** add it to the example, and to your copy, too: `pnpm run test:gates` fails while the example lacks a step.

The active CI pipeline (`.github/workflows/ci.yml`) runs secret and public-sanitisation
scans, lint/format/type checks, tests with locked coverage floors, the dashboard
build and its size gates (`pnpm run check:changelog-chunk` and
`pnpm run check:dashboard-size`), analytics/routing/dormant-path performance gates, and production plus
development Wrangler dry-runs on branch pushes (a Dependabot branch by its PR only) and PRs to main; version-tag
pushes (v1.2.3) are skipped, and other tags still run it. It does not deploy.

**Public sanitisation in a fork.** The "Public sanitization gate" and
"Commit sanitization gate" steps (`pnpm run public:check`, see
[CONTRIBUTING.md](./CONTRIBUTING.md)) exist to keep a public repository free of
private values. If your fork is public, keep them. If it is a private
deployment that commits its real Cloudflare identifiers, its own binary files
or ticket keys in `TODO.md` or `CHANGELOG.md`, the check fails by design:
remove those two steps from your `.github/workflows/ci.yml`, and from `ci-cd.yml`
if you use it.

### Optional: External R2 operations audit capture (v1.28.0)

By default, the audit log only records operations made *through* Bifrost. This optional feature also captures R2 changes made **outside** it — Cloudflare dashboard uploads, Wrangler commands, direct S3/REST API keys — into the same audit page, labelled by source. It ships **dormant** (both flags `"off"`); enabling it is a two-layer opt-in:

**Layer 1 — object-level capture (requires the Workers Paid plan).** Cloudflare Queues are paid-plan-only. On the free plan, `wrangler queues create` fails with a payment-required error — that is the expected gate, not breakage; skip to Layer 2, which works on any plan.

```bash
# 1. Create the queues (60s delivery delay is load-bearing — do not omit it)
wrangler queues create bifrost-r2-events --delivery-delay-secs 60
wrangler queues create bifrost-r2-events-dlq

# 2. Attach notification rules to each bucket you want monitored
wrangler r2 bucket notification create <bucket> \
  --event-types object-create object-delete --queue bifrost-r2-events

# 3. Uncomment the [[queues.consumers]] block in wrangler.toml

# 4. Apply the migration (once per environment)
wrangler d1 execute bifrost-analytics --remote --file=./drizzle/0010_external_audit_capture.sql

# 5. Set R2_EVENT_AUDIT = "on" in wrangler.toml [vars] and deploy
```

External writes then appear on the audit page within ~2 minutes as **External (unattributed)** — Cloudflare's event payloads carry no actor identity on any plan, so *what/when/where* is captured but *who* is not (that's what Layer 2 adds for config changes). A file that a lifecycle rule removed appears as **Cloudflare Lifecycle Rule**.

**Layer 2 — config-change capture with real actor attribution (works on the free plan).** A `*/30` cron polls your account's audit logs for R2/queue-scoped changes (bucket settings, notification rules, token changes) and records them **with the actor's email/IP** — it also tamper-protects Layer 1, since deleting the notification rules is itself a captured change.

1. Create a Cloudflare API token — **two non-obvious traps here**:
   - It must be a **user-level token** (My Profile → API Tokens → Create Custom Token). Account-owned tokens (created from the account-level API Tokens page, `cfat_` prefix) are *rejected* by the audit-logs endpoint even when valid.
   - There is **no dedicated "audit logs" permission**. The permission you need is **Account → Account Settings → Read** ("Access: Audit Logs Read" is the Zero Trust product's login logs — the wrong one).
2. `wrangler secret put CF_AUDIT_API_TOKEN` (paste the token), set `CF_ACCOUNT_ID` in `[vars]`.
3. Apply the migration (step 4 above, if you haven't), set `CF_AUDIT_POLL = "on"`, deploy.

Rollback for either layer: flip its flag to `"off"` and redeploy (~90s). Notification rules and queues can stay.

### Optional: Slack notices

> **Upgrading from before v1.60.0?** `BACKUP_ALERT_SLACK_WEBHOOK` and
> `FEEDBACK_SLACK_WEBHOOK_URL` are no longer read, and no notice comes until the
> settings below are set. Then delete the old secrets and the webhooks themselves.

The Worker can post to Slack in three cases: a nightly backup that failed or is not healthy, a database that has grown large, and a new item on the dashboard's Feedback page. All ship off: without a channel nothing is sent.

1. **Make a Slack app** (api.slack.com/apps) with the bot scope `chat:write` and token rotation off, and install it in your workspace. Its bot token begins with `xoxb-`.
2. **Invite the app to each channel** it posts to (`/invite @your-app`). Copy the channel's id (`C…`) from the channel's details.
3. **Set the token and the channels** you want, each at the prompt (add `--env dev` for a development Worker):

   ```bash
   wrangler secret put SLACK_BOT_TOKEN
   wrangler secret put BACKUP_ALERT_SLACK_CHANNEL   # backups, and the size of the database
   wrangler secret put FEEDBACK_SLACK_CHANNEL       # new feedback; it can be the same channel
   ```

They take effect without a redeploy. To turn a notice off, delete its channel (`wrangler secret delete …`).

**Why a bot token and not an incoming webhook:** Workers traces, which the example `wrangler.toml` enables, record the address of every outgoing request, and the address of a webhook is its secret. Here the address is always the same, and the token travels in a header.

A channel that is not an id, or a token that is not a bot token, logs one line and sends nothing. A failed delivery logs one line with the HTTP status or a fixed word such as `not_in_channel` or `timeout`, never the token, the channel or Slack's answer. A failed delivery never changes the outcome of a backup or a submission. The backup alert is sent before the outcome is logged, so a slow Slack delays that line by up to 10 seconds; a submission does not wait for its notice.

### Backups: how long they are kept, and whether one can be used

**Backups are kept until you delete them,** with links and QR codes that you have deleted since, and the Wi-Fi passwords in them. To limit that, set a lifecycle rule on the bucket, for example 90 days. ⚠️ Cloudflare then also deletes the backups you have now that are older than that, for good:

```bash
wrangler r2 bucket lifecycle add bifrost-backups expire-backups daily/ --expire-days 90
```

**Bifrost only adds backups:** the first one of a day stays, also when the run is repeated. If you want Cloudflare to refuse any change to a stored backup, by mistake or by another program, add a bucket lock. This is optional:

```bash
wrangler r2 bucket lock add bifrost-backups keep-backups daily/ --retention-days 90
```

The lock must not be longer than the rule, else the rule removes nothing until the lock ends. ⚠️ It also keeps deleted links and the Wi-Fi passwords of deleted QR codes that long. To lift it: `wrangler r2 bucket lock remove bifrost-backups --name keep-backups`.

The nightly backup holds the routes and QR codes, but for a record that is not JSON, is longer than 1 MiB or has a number too large to keep; the backup health says when it left one out. That check reads at most two older backups each time it is asked, so after an upgrade it takes a few calls until it has read the last eight. `pnpm run backup:drill` checks a downloaded one, and `pnpm run backup:try` serves it on your own computer: [docs/backup-restore.md](docs/backup-restore.md). `pnpm run backup:restore` puts links and QR codes that are missing back into the store. It never deletes one, and writes nothing where it sees that something is; nobody may edit links or QR codes meanwhile. Rehearse it on your development or a scratch store before you need it: the same page says how.

### Optional: Backup failure alerts

With `BACKUP_ALERT_SLACK_CHANNEL` set, the nightly KV backup posts when a run fails, or when the health check it then runs after a successful backup reports a warning or critical result. The first alert can come with the next nightly run (8 PM UTC). That check looks at the backup just stored and at days without one. ⚠️ A loss of records, and faults of earlier backups, are named by `GET /api/backups/health` only: poll it once a day, and read `status` in its JSON answer (`healthy`, `warning` or `critical`). The HTTP status is 200 for a critical backup too.

The alert of a failed run carries the status and the reason. That of a backup that is not healthy carries the status, the issues, and the last backup's date, age and route count. Neither carries a route key or a stored value. The health check warns when the backup holds fewer than 100 routes (`minExpectedRoutes`), so a small deployment gets that warning every night once alerting is on.

### Optional: Feedback Slack notice

With `FEEDBACK_SLACK_CHANNEL` set, the Worker posts one message for each new item submitted on the dashboard's Feedback page, so someone sees it without watching the queue.

The message reads `New feedback F-12: bug, P3 - Routine. Triage it on the dashboard's Feedback page.`: the item's short id, type and priority, and nothing a submitter wrote (title, description, steps, attachments, submitter) or that identifies a person, since feedback text is untrusted. It carries no link: the Worker does not know where your dashboard is served. The notice is scheduled without awaiting it, so it may start before the submission's answer is returned and never delays it, with a 3-second limit. A notice that is not sent logs `feedback-slack-notice-failed` with a `category`, such as `config_invalid`, `timeout`, `network` or `http_status`.

### Optional: Link previews for file routes

A link to a file route (`r2`) shared in a chat app normally shows a bare URL. Since v1.48.0 a route can carry preview details, and recognised link-preview fetchers (Facebook and WhatsApp, Signal, iMessage, LinkedIn, X, Slack, Discord, Telegram, Teams, Bluesky, Mastodon, Google Messages, Iframely, Embedly, Pinterest, Snapchat) get a small `no-store`, `noindex` HTML document of Open Graph and Twitter Card tags instead of the file. People, browser navigations, search engines, AI crawlers and `curl` get the file exactly as before, and a preview fetch is never counted as a download.

It changes nothing until you act: a route gets a card once it has a `previewTitle`, or by itself on a domain you name for it (step 6), no picture of a file is ever published unless you turn that on (step 7), and with the template's empty configuration no route can name an image, so a card is text only.

1. **Text-only cards need nothing.** Set `previewTitle` (up to 120 characters) and optionally `previewDescription` (up to 240) on an `r2` route that serves one file (`POST`/`PUT /api/routes`, seed, migrate with changes, or MCP `create_route` / `update_route`). A wildcard route never gets a card, and an image file is served as itself.
2. **Images need a bucket with an R2 custom domain.** A preview image must have a public address outside the Worker, so it must live in a bucket listed in `R2_BUCKET_CUSTOM_DOMAINS` in `shared/src/types.ts` (for example `assets: ['assets.example.com']`, with the bucket's custom domain set up in Cloudflare R2). Add the zone of that domain to `CLOUDFLARE_ZONE_IDS` too: when a bucket has several custom domains, the card uses the one in the same zone as the short link. Rebuild `shared` and redeploy. Then upload a JPEG or PNG of at most 600,000 bytes (1200 x 630 recommended) and set `previewImageBucket` and `previewImageKey`; the Worker reads the image's pixel size from the file itself when the route is saved. Or let the dashboard make one (v1.49.0): **Create image from file** in the route dialog draws a 1200 x 630 JPEG from a moment of the route's film (played from a 120-second signed address by byte range, never downloaded) or the first page of its PDF, and **Use a local image** from an image on your computer, and uploads it (on a route whose file is an image, a shared link shows the image itself and no card is sent, so the maker is shown disabled, with that reason); it needs the dashboard opened over HTTPS (or on localhost).
3. **Site names (optional).** `PREVIEW_SITE_NAMES` in `shared/src/link-preview.ts` gives the `og:site_name` per supported domain; every domain ships `null` (no site name).
4. **A default image per domain (optional).** `PREVIEW_DEFAULT_IMAGES` in the same file names the image a titled route with no image of its own shows on that domain: `{ bucket, key, width, height }`, a JPEG or PNG in a preview image bucket, with its real pixel size (nothing measures it at serve time). Every domain ships `null`. An entry a route could not serve (a bucket with no custom domain, an invalid key, a size out of range) is skipped, never served.
5. **Video (optional).** For an MP4 or WebM file, `previewVideoWidth` and `previewVideoHeight` add playback tags that point at the file's custom-domain address.

6. **Automatic cards (optional, off).** Name a domain in `AUTOMATIC_CARD_DOMAINS` (`shared/src/automatic-card.ts`) and every link on it that serves one PDF or one film, and has no `previewTitle`, gets a card by itself: a title read from the link's address (`/brochures/garden-tools` gives "Garden tools") and the domain's default image, so step 4 is needed first. **This shows words of your links' addresses in chat apps, for all such links on the domain at once, old ones too**: leave out a domain whose addresses are not meant to be read. A code that mixes letters and digits, such as `/d/a7f3k9`, gives only "Document"; a random address of letters alone, or one split into short parts, is read as words, so leave out a domain with such addresses. The card never says where the file is stored. Wildcard and disabled links have none, and some apps go on getting the file itself so that they can show or play it (Telegram, and Discord and Slack for films). For one link without a card choose "No card" in the route dialog or send `previewMode: "none"`. How names are written (`KNOWN_WORDS`) and the languages are in `shared/src/automatic-title.ts`. Rebuild `shared`, and redeploy the Worker and the dashboard.
7. **A picture of the file on the card (optional, off).** Name a domain in `AUTOMATIC_PICTURE_DOMAINS` (`shared/src/automatic-picture.ts`) and the route dialog can put the first page of a PDF, or a moment of a film, on the card of a link there. **This publishes content of your files:** the picture lies at a public address in the file's own bucket and is shown in every chat the link is posted in, to people who never open it. So leave out a domain whose files are not meant for that.
   - It needs step 2 for the bucket the files are in (a custom domain), and a card to be on: an automatic one (step 6), or one with a `previewTitle`. Open the dashboard over HTTPS.
   - **Set `CLOUDFLARE_API_TOKEN` (Zone > Cache Purge), and the zone of the bucket's domain in `CLOUDFLARE_ZONE_IDS`,** if you have not yet. Without them a removed picture can stay at its public address for up to a day, in Cloudflare's cache; the dashboard then names the address each time.
   - Rebuild `shared`, deploy the Worker, then rebuild the dashboard. There is no migration.
   - Nothing is published by turning it on. The dashboard draws the picture for a link you make or point at another file, and offers one for the others. It is stored only after you have seen that very picture and chosen "Save with this picture".
   - It is removed when its file is deleted, replaced or moved to another bucket, when the link is saved without it, and when a save with it did not go through. A card never shows one of an earlier file. If a removal fails, the Dashboard and Storage pages say so. **What a chat app has fetched already cannot be called back.** A file you change directly in Cloudflare leaves its picture at its address: delete it there under `previews/auto/` too.
   - Whoever holds the admin API key can store any image under such a name, as with any other preview image: the question is asked by the dashboard, not by the API.
   - To turn it off, take the domain out again and redeploy. The cards show the domain's image at once. The pictures stay public in the bucket under `previews/auto/` until their file goes or you delete them, and the dashboard no longer says which could not be removed, so look at its warnings first. While it is off, the feature costs one R2 list request for each file that is deleted, replaced or moved away.

A test (`shared/src/link-preview.test.ts`) fails until every supported domain is classified in both maps, so a new domain cannot ship undecided.

**Films in the dashboard (v1.49.0).** The dashboard's nginx (and `pnpm dev`) lets exactly one request through without its dashboard header: a same-origin `<video>` GET or HEAD of the storage download carrying only `?media=<signed token>`; the Worker checks the token again behind the admin key. The page policy gains `media-src 'self'`, and the Worker's Cloudflare logs drop query strings (`redact_query_string`). Deploy the Worker before the dashboard. MP4 and WebM films play in Chrome's engine and MP4 films in Safari's (a headless WebKit build); WebM in Safari and every film in Firefox are unverified.

**In the dashboard.** The route dialog of an `r2` route that serves one file has a Link preview section for these fields, offering only the buckets with a custom domain, and a live card showing what a save would send (or why no card would be sent). The Storage dialog marks a route that uses the object as its preview image and warns before Replace File.

**Images in use are protected.** An object a route (or a domain default) shows as its preview image cannot be replaced, deleted, renamed or moved through the API, the dashboard or MCP: the answer is 409 `STORE_PREVIEW_IMAGE_IN_USE`, naming the routes and domains that use it. To change a card's image, upload the new one under a new key and point the route at it. A change made directly in Cloudflare cannot be refused; with the optional R2 event audit on, its audit row records whether a route uses the object and whether the route's stored size still matches.

**Limits.** The fetcher's user agent can be spoofed; the document only repeats what you wrote for the card, or for an automatic one the link's own address. Cloudflare edge rules in front of the Worker apply to fetchers as to anyone. Platforms cache cards on their side: after changing a card, use the platform's own refresh tool where it has one.

### Optional: Link galleries

A gallery is one public page at the root of a link domain. It lists only the links you mark for it, never what a link opens. It is off, and possible on no domain, until you do these steps:

1. **Apply migration `0014`** (Step 5), before the Worker.
2. **Name the domain and its look** in `GALLERY_SITES`, `shared/src/gallery-config.ts`. Copy the neutral example and change what you like (colours, typeface, picture, footer links):

   ```typescript
   'links.example.com': {
     ...EXAMPLE_GALLERY_SITE,
     name: 'Example Ltd',
     website: { label: 'example.com', url: 'https://example.com/' },
   },
   ```

   Only a link domain: a bare domain (`example.com`, `example.co.uk`), a domain with a website behind a service binding, and the Admin API's host never have one, and `pnpm test` says which entry is wrong. The `website` is another host, where visitors go while the page is empty.
3. **Rebuild `shared`, and redeploy the Worker and the dashboard** (and the stdio MCP server, if you use it). `*/30 * * * *` must stay in the crons of `wrangler.toml`: it puts right what a failed write left behind.
4. **Mark links.** Open a link of that domain on the Routes page, switch on "Show in the link gallery" and give it a public title. Over the API: `showInGallery`, `galleryTitle`, and optionally `galleryDescription`, `galleryGroup`, `galleryKind` and `galleryFeatured`.
5. **Look first, then switch on.** The Link Gallery page has a preview of what visitors would get, and two switches: the page itself, and search engines. An enabled link at `/` wins over the gallery.

**Everything on the page is public.** Links to the Admin API or a private network, wildcards, and links whose target looks like it carries a credential are refused. A link you unmark, disable or delete is gone at the next load; if a note says that the list could not be updated, it is gone after about a minute. A listed link that you point at another public target stays listed under the title it has. The page has no script, and as shipped asks no other host for anything. How it works: [docs/link-galleries.md](docs/link-galleries.md).

## Usage

### Add a Redirect

```bash
curl -X POST 'https://bifrost.yourdomain.com/api/routes?domain=yourdomain.com' \
  -H "X-Admin-Key: your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "path": "/github",
    "type": "redirect",
    "target": "https://github.com/your-username"
  }'
```

### Add a Proxy

```bash
curl -X POST 'https://bifrost.yourdomain.com/api/routes?domain=yourdomain.com' \
  -H "X-Admin-Key: your-api-key" \
  -H "Content-Type: application/json" \
  -d '{
    "path": "/blog/*",
    "type": "proxy",
    "target": "https://your-blog.com",
    "preservePath": true,
    "cacheControl": "public, max-age=60"
  }'
```

The Worker sends a proxied site none of the visitor's cookies, sign-in or address
headers, only the site and never the page the visitor came from (`Referer`), and drops the cookies its server sends, so a site that needs a sign-in does not work behind a
proxy route. Its scripts do run on your host: proxy only sites you trust.

### Migrate a Route

```bash
curl -X POST "https://bifrost.yourdomain.com/api/routes/migrate?domain=yourdomain.com&oldPath=/old&newPath=/new" \
  -H "X-Admin-Key: your-api-key"
```

To change other fields in the same move, send them as the body (an update
body); the route is written once, at the new path:

```bash
curl -X POST "https://bifrost.yourdomain.com/api/routes/migrate?domain=yourdomain.com&oldPath=/old&newPath=/new" \
  -H "X-Admin-Key: your-api-key" -H "Content-Type: application/json" \
  -d '{"statusCode": 301}'
```

### Delete an unreadable route record

A route listed as `{ "path": …, "invalid": true }` is stored in a shape that
cannot be read. Delete exactly that key (the path as listed, never
normalised; a readable route there is refused), then create it again:

```bash
curl -X DELETE "https://bifrost.yourdomain.com/api/routes?domain=yourdomain.com&path=%2FPromo&recover=invalid" \
  -H "X-Admin-Key: your-api-key"
```

## API Reference

All admin endpoints require `X-Admin-Key` header or `Authorization: Bearer <key>`.

Route and QR writes (create, update, delete, seed, migrate) must name their
domain in `?domain=` or the `X-Domain` header; without one, or with the two
disagreeing, the API answers 400 and writes nothing. There is no default
domain for writes.

On POST, PUT, PATCH and DELETE a body must be sent with `Content-Type:
application/json` (any parameters, such as `; charset=utf-8`), or not at all,
and an upload (`POST /api/storage/:bucket/upload`, `POST /api/feedback`) as
`multipart/form-data`; any other type answers 415 `UNSUPPORTED_MEDIA_TYPE`
before anything is read or written (v1.39.0). An edit (`PUT /api/routes`)
answers 409 `ROUTE_SOURCE_CHANGED` when the route changed after the request
read it, and 404 when it was deleted, and saves nothing. A route path, object
key or slug in a URL goes segment by segment, each percent-encoded, slashes
kept (`pathSegments` and `objectKeySegments` in `@bifrost/shared`; a key with
a leading slash, an empty segment or a `.` or `..` segment is refused rather
than sent). The admin API allows no CORS origin.

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/routes` | List routes, newest first (`?search=` ranked by relevance, at most 2,048 characters; `?type=`, `?enabled=`, `?limit=`, `?offset=`, `?domain=`; an invalid value answers 400) |
| `GET` | `/api/routes?path=` | Get single route |
| `POST` | `/api/routes` | Create route |
| `PUT` | `/api/routes?path=` | Update route |
| `DELETE` | `/api/routes?path=` | Delete route (`&recover=invalid`: delete an unreadable record by its exact key) |
| `POST` | `/api/routes/migrate` | Migrate route to new path (optional update body, written in the same write) |
| `POST` | `/api/routes/transfer` | Transfer route between domains. A 500 from a migrate or a transfer means that storage failed part-way: look at both places before trying again |
| `POST` | `/api/routes/normalize-case` | One-time migration: convert all route paths to lowercase (run after upgrading to v1.22.0+ if you have pre-existing uppercase routes). A route deleted or changed while it runs is reported in `errors` (`ROUTE_NOT_FOUND`, `ROUTE_SOURCE_CHANGED`) and left alone. Read `errors` before you move or edit one of these routes: one that is named there was refused and is unchanged, or the storage failed half-way, and then both keys can be there. Look at both. A converted route can go live, because its capital letters kept it from ever answering. `warnings` names each converted wildcard that is too deep to be found |
| `GET` | `/api/routes/by-target` | Find routes that use an R2 object (`?bucket=&target=`, both required; `bucket` a storage bucket): each with `usage: file` (it serves the object) or `usage: preview-image`, and `previewImage: true` on every route that shows it as its link-preview image (v1.48.0). `unreadable` counts the stored routes that could not be read and may use it too |
| `GET` | `/api/changelog` | The engineering changelog as Markdown (`text/markdown`, `private, max-age=300`) |
| `POST` | `/api/routes/seed` | Bulk import routes |
| `GET` | `/api/gallery` | The link galleries: switches, listed links, how many are left out (`?domain=` for one) |
| `GET` | `/api/gallery/preview?domain=` | The page a visitor would get, as text in JSON |
| `PUT` | `/api/gallery/settings?domain=` | Change a gallery's switches: `enabled`, `indexable` |
| `GET` | `/api/analytics/summary` | Domain-aware operational overview (`?domain=&days=&country=&search=&includeMonitoring=`) |
| `GET` | `/api/analytics/clicks` | Click records (paginated) |
| `GET` | `/api/analytics/views` | View records (paginated) |
| `GET` | `/api/analytics/clicks/:slug` | Stats for specific link (the slug without its leading `/`, as path segments; the root slug is `/api/analytics/clicks/`) |
| `GET` | `/api/analytics/downloads`, `/api/analytics/proxy` | File downloads and proxy requests (paginated); with `/:path`, the stats of one |
| `GET` | `/api/analytics/audit` | The audit log (paginated) |
| `GET` | `/api/backups/health` | Backup health; read `status` in the answer (see "Optional: Backup failure alerts") |
| `GET` | `/api/metadata/og?url=` | Open Graph preview of an address |
| `GET` | `/api/storage/buckets` | List all R2 buckets |
| `GET` | `/api/storage/purge-check` | Whether Cloudflare takes the key of the cache purges, asked with an address that no file or link belongs to |
| `GET` | `/api/storage/pictures-left` | Pictures of files that could not be removed |
| `GET` | `/api/storage/:bucket/objects` | List objects (`?prefix=`, `?cursor=`, `?limit=`, `?delimiter=`; `?offset=` selects offset mode, which adds `meta` and `capped`: a folder of more than 1,000 direct entries answers `capped: true` and `meta.totalIsExact: false`, its `meta.total` a floor) |
| `GET` | `/api/storage/:bucket/meta/:key` | Get object metadata |
| `GET` | `/api/storage/:bucket/objects/:key` | Download object |
| `POST` | `/api/storage/:bucket/upload` | Upload object (multipart, 100MB max). A new key is written create-only; an existing key without `overwrite` answers 409 with `code: STORE_OBJECT_EXISTS`; an overwrite of a link-preview image answers 409 `STORE_PREVIEW_IMAGE_IN_USE` (v1.48.0) |
| `DELETE` | `/api/storage/:bucket/objects/:key` | Delete object (409 `STORE_PREVIEW_IMAGE_IN_USE` for a link-preview image, v1.48.0) |
| `POST` | `/api/storage/:bucket/rename` | Rename object within bucket (create-only; a link-preview image is refused, v1.48.0) |
| `POST` | `/api/storage/:bucket/move` | Move object to different bucket (create-only; a link-preview image is refused, v1.48.0) |
| `PUT` | `/api/storage/:bucket/metadata/:key` | Update object HTTP metadata |
| `PUT` | `/api/storage/:bucket/comment/:key` | Set or clear the note on an object |
| `POST` | `/api/storage/:bucket/media-address` | A signed address of one film, for the dashboard (120 seconds) |
| `POST` | `/api/storage/:bucket/purge-cache/:key` | Purge CDN cache for R2 object (not of a read-only bucket: 403) |
| `GET`, `POST` | `/api/qr` | List and create QR codes |
| `GET`, `PUT`, `DELETE` | `/api/qr/:id` | Read, change and delete one; `GET /api/qr/:id/image` is its SVG |
| `GET` | `/api/qr/from-route?path=` | The QR code of a route as an SVG, stored nowhere |
| `GET`, `POST` | `/api/feedback` | List and submit feedback; `GET /api/feedback/export` exports it |
| `GET`, `PATCH`, `DELETE` | `/api/feedback/:id` | Read, triage and delete one; `/attachment/:key` has its files |

Parameters and answers are described in [`openapi/bifrost-api.yaml`](openapi/bifrost-api.yaml).

### Analytics credential redaction (v1.36.0)

The four per-feature recorders — `link_clicks`, `page_views`, `file_downloads`
and `proxy_requests` — never store a credential-named parameter's VALUE. Both
`query_string` and `referrer` are sanitised, and every non-sensitive parameter
is stored byte-identically, because these tables are your campaign-attribution
source.

Legacy and unified analytics share one bounded, name-based credential policy.
Credential-named fields, including `code`, `state`, `session`, and `ticket`, are
masked regardless of value shape. Use `utm_campaign`, `promo`, or `tier` for
campaign attribution. Nested content is inspected in raw form and at most two
percent-decoded levels; suspicious outer fields are masked wholesale. Harmless
fields retain their original bytes. Inputs beyond the inspection budget are
conservatively masked. Stored destination copies are sanitised without changing
live redirects or proxy requests. See [credential policy](docs/credential-redaction.md)
for limits and trade-offs. Existing records are not rewritten.

### Route-target credential guard (v1.36.0)

A route TARGET is not request data: it is stored in KV, copied into the click
and proxy analytics, and exercised by everyone who opens the short link. A write that would leave such a target ENABLED is refused:

```json
{
  "success": false,
  "error": "ROUTE_TARGET_CREDENTIAL",
  "message": "This route target carries credential-named parameter (token); ...",
  "details": { "parameters": ["token"] }
}
```

Re-send the same write with `"acknowledgeCredentialTarget": true` to store it
anyway. The flag is request-only and never persisted. Parameter NAMES are
returned; values never are.

Disabling a route is never refused, `r2` targets are object keys rather than
URLs and are not examined, and a transfer needs its own acknowledgement because
it re-publishes the target to a different audience. A seed asks for one
acknowledgement for the batch, and only for the entries it will create
(v1.47.0): an entry it skips, because the route exists already or a duplicate
earlier in the batch wins, is never written, so re-running a seed file needs
no acknowledgement for it. The guard is write-time only — targets stored
before v1.36.0 were never examined.

**Upgrading from before v1.36.0:** review the stored targets, scrub the older
analytics rows and repair any legacy `?`/`#` route key by its exact key, as
[After upgrading to v1.36.0 or later](docs/upgrade-operations.md) describes.

### Optional: unified request analytics (v1.32.0)

Migration `0011` adds a privacy-bounded request stream that can measure public
traffic beyond the four legacy event tables. It ships dormant and does not alter
headline totals. To evaluate it safely, apply the migration, set an RFC3339 UTC
`UNIFIED_TRAFFIC_CUTOVER_AT`, then set `UNIFIED_TRAFFIC_MODE = "shadow"`. The
stream stores domain, normalised path, response classification, coarse country,
cache status, and bounded latency; it does not store query strings, IP addresses,
referrers, User-Agent strings, or target URLs. Set the mode back to `"off"` to
stop capture. On an environment with the daily `0 20 * * *` cron, retention
pruning continues after a valid cutover even while capture is off. The example
development environment has no cron triggers; add that schedule if you keep a
development shadow stream enabled beyond short-lived testing.

### Route Configuration

```typescript
{
  path: string;           // Route path (e.g., "/blog", "/docs/*"); a wildcard: at most 8 segments before "/*"
  type: "redirect" | "proxy" | "r2";
  target: string;         // Target URL or R2 key; a redirect's begins with https://, http://, mailto: or tel:
  statusCode?: 301 | 302 | 307 | 308;  // Redirect status (default: 302)
  preserveQuery?: boolean; // Pass query params (default: true)
  preservePath?: boolean;  // Preserve path for wildcards (default: false)
  hostHeader?: string;    // Override Host header for proxy routes
  forceDownload?: boolean; // Force download for R2 routes (default: false)
  bucket?: string;        // R2 bucket name (default: "files")
  cacheControl?: string;  // Cache-Control header
  enabled?: boolean;      // Enable/disable (default: true)
  previewMode?: "none";   // no link-preview card; '' clears it
  // Link preview (v1.48.0; r2 routes that serve one file). See
  // "Optional: Link previews for file routes"
  previewTitle?: string;        // up to 120 characters; '' clears every preview field but previewMode
  previewDescription?: string;  // up to 240 characters
  previewImageBucket?: string;  // a bucket with an R2 custom domain
  previewImageKey?: string;     // a JPEG or PNG of at most 600,000 bytes
  previewImageWidth?: number;   // read from the image, never accepted
  previewImageHeight?: number;  // read from the image, never accepted
  previewVideoWidth?: number;   // video files; null clears on update
  previewVideoHeight?: number;
  // Link gallery (only on a domain named for it; see "Optional: Link galleries")
  showInGallery?: boolean;      // listed on the public page (default: false)
  galleryTitle?: string;        // public, up to 80 characters; needed while listed
  galleryDescription?: string;  // public, one line, up to 160 characters
  galleryGroup?: "forms" | "brochures" | "reports" | "other";
  galleryKind?: "pdf" | "document" | "form" | "video" | "page";
  galleryFeatured?: boolean;    // shown first
}
```

## Development

```bash
pnpm run dev          # Local dev server (localhost:8787)
pnpm run check        # Full quality, test, build, performance, and dry-run gate
pnpm run check:affected # Quick check while working; never replaces the one above
pnpm run typecheck    # TypeScript check of the Worker and the root tests
pnpm run lint         # Lint all packages
pnpm run deploy:dev   # Deploy to dev environment
```

For the admin API on `localhost:8787`, put these two lines into `.dev.vars` (git ignores it), and apply the migrations of Step 5 with `--local`. Without the second line the API answers only on the host in `wrangler.toml`:

```
ADMIN_API_KEY=any-key-for-local-work
ADMIN_API_DOMAIN=localhost
```

## Tech Stack

| Layer | Technology | Version |
|-------|------------|---------|
| **Language** | TypeScript | 7.1.2 |
| **Framework** | [Hono](https://hono.dev/) | 4.13.28 |
| **Runtime** | Cloudflare Workers | — |
| **CLI** | Wrangler | 4.177.0 |
| **Validation** | Zod | 4.6.7 |
| **ORM** | Drizzle ORM | 0.45.4 |
| **Storage** | Cloudflare KV | — |
| **Database** | Cloudflare D1 (analytics) | — |
| **Object Storage** | Cloudflare R2 | — |
| **Testing** | Vitest + @cloudflare/vitest-plugin | 5.1.2 / 1.13.2 |
| **Linting** | Oxlint + Biome (formatter) | — |
| **Package Manager** | pnpm (workspaces) | 12.30.1 |
| **Admin Dashboard** | React 19 + Vite 8 + Tailwind CSS 4 + shadcn/ui | — |

## License

MIT

---

*Built with Cloudflare Workers and Hono*
