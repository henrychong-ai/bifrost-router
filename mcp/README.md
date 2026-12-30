# @bifrost/mcp

MCP (Model Context Protocol) server for bifrost. Provides AI-powered route, analytics, and R2 storage management through Claude Code, Claude Desktop, and other MCP-compatible clients.

## Features

- **30 tools** for route management, analytics and the audit log, R2 storage, and QR codes
- **Multi-domain support** for managing multiple domains through a single interface
- **Stdio transport** with API-key auth for Claude Code/Desktop integration
- **Type-safe** with Zod validation for all inputs
- **Stored text is data:** outside the audit log, whose rows replace such characters, a stored value with a line break or a hidden character is printed as a JSON string followed by `[exact value as JSON]`; decode it to get the exact value for a next call. A note of several lines is a block whose lines start with `| `. The server tells the client so when it connects

## Install

> **Tip:** if you have this repo open in Claude Code, just ask it to **"install mcp"** — `AGENTS.md` (which `CLAUDE.md` imports) carries the instructions and it will configure both surfaces for you.

### Build

Node.js 24.22.1 or later, or 26.12.1 or later, for the build and for the `command` your client starts the server with. On Node 24 the install warns that the rest of the repository wants Node 26; the server works.

```bash
# From the monorepo root
pnpm install
pnpm -C shared build
pnpm -C mcp build
```

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `EDGE_ROUTER_API_KEY` | — | Admin API key (required) |
| `EDGE_ROUTER_URL` | `https://example.com` | Base URL of your deployed edge router |

There is no default-domain variable. `EDGE_ROUTER_DOMAIN` was removed in
v1.35.0: every route, QR and slug-stats call names its own domain, and a stale
key in the environment logs one stderr warning at boot and is otherwise
ignored.

### Claude Code

Add to your `~/.claude.json`:

```json
{
  "mcpServers": {
    "bifrost": {
      "type": "stdio",
      "command": "node",
      "args": ["/absolute/path/to/bifrost-router/mcp/dist/index.js"],
      "env": {
        "EDGE_ROUTER_API_KEY": "your-api-key",
        "EDGE_ROUTER_URL": "https://bifrost.example.com"
      }
    }
  }
}
```

Verify with `claude mcp list` — expect `bifrost … ✔ Connected`.

#### With 1Password Secrets

Avoid a plaintext API key by injecting it via `op run`:

```json
{
  "mcpServers": {
    "bifrost": {
      "type": "stdio",
      "command": "op",
      "args": [
        "run",
        "--account", "your-1password-account",
        "--",
        "node",
        "/absolute/path/to/bifrost-router/mcp/dist/index.js"
      ],
      "env": {
        "EDGE_ROUTER_API_KEY": "op://Your-Vault/Cloudflare/ADMIN_API_KEY",
        "EDGE_ROUTER_URL": "https://bifrost.example.com"
      }
    }
  }
}
```

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "bifrost": {
      "command": "/usr/local/bin/node",
      "args": ["/absolute/path/to/bifrost-router/mcp/dist/index.js"],
      "env": {
        "EDGE_ROUTER_API_KEY": "your-api-key",
        "EDGE_ROUTER_URL": "https://bifrost.example.com"
      }
    }
  }
}
```

**Notes:**
- Claude Desktop requires **full executable paths** (e.g. `/usr/local/bin/node` or `/opt/homebrew/bin/node` instead of `node`) — it does not inherit the shell PATH.
- Fully restart Claude Desktop (Cmd+Q on macOS) after editing — stdio servers load at app launch.
- Desktop's **Settings → Connectors** UI is for remote (HTTP/OAuth) MCP servers only and does not apply to this stdio server. `claude_desktop_config.json` is the stdio path.

## Available Tools (30)

**Domain (v1.35.0):** `domain` is REQUIRED and enumerated on every route tool,
every QR tool and `get_slug_stats` — there is no default and nothing fills a
missing one in. `transfer_route` requires both `from_domain` and `to_domain`.
Only `get_analytics_summary`, `get_clicks`, `get_views` and `list_audit_logs`
take an optional `domain`, where omitting it means all domains.

### Route Management (8 tools)

| Tool | Description |
|------|-------------|
| `list_routes` | List all routes for a domain (search ignores case and separators, words in any order; ranked by relevance) |
| `get_route` | Get details for a specific route |
| `create_route` | Create a new route (redirect, proxy, or r2) |
| `update_route` | Update an existing route |
| `delete_route` | Delete a route permanently |
| `toggle_route` | Enable or disable a route |
| `migrate_route` | Migrate a route to a new path (preserves createdAt). `ROUTE_MOVE_INCOMPLETE`, here and for a transfer: storage failed half-way; the message says what is at each address |
| `transfer_route` | Transfer a route to a different domain |

**Credential-bearing targets (v1.36.0).** A route TARGET is stored in KV, copied
into the click analytics, and exercised by everyone who opens the short link. `create_route`, `update_route`, `toggle_route` and
`transfer_route` are refused with `ROUTE_TARGET_CREDENTIAL` when the target's
query or fragment carries a credential-named parameter, and the error names the
parameters. Each of those four tools takes an optional
`acknowledgeCredentialTarget` to proceed anyway.

> ⚠️ **Ask the human before setting it.** The refusal exists so a person looks at
> the parameter. Surface the names, ask, and set the flag only on their answer —
> never on your own initiative. It is request-only and is never stored on the
> route.

`migrate_route` moves the slug within one domain and needs no acknowledgement; a
transfer does, because it re-publishes the same target to a different audience.

**`toggle_route` fails closed (v1.36.0).** `enabled` accepts a real boolean or
the usual string forms (`"true"`/`"1"`/`"yes"`, `"false"`/`"0"`/`"no"`), so
`"false"` DISABLES. Anything else — `"off"`, `"disabled"`, `"n"` — is answered
with an error and the route is left untouched.

### Analytics (5 tools)

| Tool | Description |
|------|-------------|
| `get_analytics_summary` | Get overview with totals and top items; filters `country` (2-letter code), `search` (domain, path, target or referrer, up to 500 characters) and `include_monitoring` (Cloudflare Health Checks, off by default) |
| `get_clicks` | Get paginated list of link clicks |
| `get_views` | Get paginated list of page views |
| `get_slug_stats` | Get detailed stats for a specific slug |
| `list_audit_logs` | Search the audit log: who changed what and when, newest first (v1.50.0). Read-only. Filters: optional `domain`, `action`, `actor` (exact login, sent as given: not trimmed, whitespace only refused), `path` (literal substring), `source`, `days` (default 30), `limit` (1–100, default 50), `offset` (0–10000). `limit`, `offset` and `days` are whole numbers; `path` is matched literally; case-insensitive for ASCII letters only (`%` and `_` are text), and also matches a migrate entry's old path (v1.51.0) and the old place of a renamed or moved file. Attribution only (time, action, domain, path, actor, source, id): without the entry's recorded IP address or raw change details, and a failure prints fixed text only. One line per entry, `time \| action \| domain \| path \| actor \| source \| id N`, a move ending `\| moved from X` (a migrate's old path, a transfer's source domain, or a file's old bucket and key, when recorded; v1.51.0); stored values have control, format and default-ignorable characters, line breaks, `\|` and anything that normalises to it replaced (and `<` `>` and their compatibility forms in the actor), so a value cannot forge a row. The actor is as recorded when the change was made: a change sent directly with the admin key carries the login its caller declared. A moved link's entry is filed under its new path and domain; a transfer is filed under the destination domain, so to follow a link across domains search its path without `domain`. A file rename or move is filed under its new bucket and key, ends with the old ones, and is found by either. File changes are recorded under `storage`, so leave `domain` out to see them. |

### R2 Storage (11 tools)

| Tool | Description |
|------|-------------|
| `list_buckets` | List available R2 buckets |
| `list_objects` | List objects in a bucket (prefix, cursor, limit) |
| `get_object` | Download an object, whole: one that changed while it was read is an error |
| `get_object_meta` | Get object metadata |
| `upload_object` | Upload a file (optional route creation) |
| `rename_object` | Rename an object within a bucket |
| `move_object` | Move an object to a different bucket |
| `delete_object` | Delete an object |
| `update_object_metadata` | Update HTTP metadata on an object |
| `update_object_comment` | Set or clear the free-text comment on an object (null/'' clears) |
| `purge_cache` | Purge the CDN cache for an object globally |

### QR Codes (6 tools)

| Tool | Description |
|------|-------------|
| `list_qrs` | List QR codes for a domain (filter by type/tag/search, paginated; search ignores case and separators) |
| `get_qr` | Get a QR code record (payload, design, linked route) |
| `create_qr` | Create a QR code (url/text/vcard/wifi; url may link a route for dynamic-QR semantics; vcard is encoded as vCard 3.0) |
| `update_qr` | Update description/tags/payload/design/route link (type is immutable) |
| `delete_qr` | Delete a QR code for good. A copy goes to the audit log if it can be written there, without the password and user names of a Wi-Fi code; of a code that cannot be read, at most its address |
| `get_route_qr` | Render an ephemeral QR SVG for an existing route |

**Contact cards (v1.42.0).** A `vcard` payload is encoded as a vCard 3.0. Fields: `firstName`, `surname`, `displayName` (optional; the name the phone shows, default "First Surname"), `org` (company), `title`, `phones` (up to 3, each `{number, type}`: `work` is the person's own number and becomes the preferred one, `main` the office line, `cell`, and `fax`), `email`, `url` (a bare domain gets `https://`, and `//example.com` becomes `https://example.com`), and `address` (`street`, `city`, `region`, `postcode`, `country`). At least one of `firstName`, `surname`, or `displayName`, and the name the card shows (`displayName`, else first name and surname) needs a letter or digit in any script, so a name of only invisible characters, symbols or emoji is refused; each field at most 128 characters; the encoded card at most 1,024 bytes. The legacy `name` (instead of the name fields) and `phone` (instead of `phones`) are still accepted. `update_qr` replaces the payload whole. Example:

```json
{
  "domain": "links.example.com",
  "type": "vcard",
  "id": "card-jane-doe",
  "payload": {
    "firstName": "Jane",
    "surname": "Doe",
    "org": "Example Widgets, Inc.",
    "title": "Head of Operations",
    "phones": [
      { "number": "+1 555 0100", "type": "work" },
      { "number": "+1 555 0199", "type": "main" }
    ],
    "email": "jane.doe@example.com",
    "url": "example.com",
    "address": { "street": "Suite 12, 100 Main Street", "city": "Springfield", "country": "Exampleland" }
  }
}
```


> Feedback-queue triage has no MCP tools — use the REST API or the dashboard Feedback page (see `AGENTS.md`).

## Usage Examples

```
"List all routes for links.example.com"
"Create a redirect from /twitter to https://twitter.com/example"
"Upload this PDF to the files bucket and create a route for it"
"Show me the analytics summary for the last 7 days"
"Get detailed statistics for the /linkedin link"
```

## Development

```bash
# Build
pnpm -C mcp build

# Run tests
pnpm -C mcp test

# Type check
pnpm -C mcp typecheck

# Watch mode for tests
pnpm -C mcp test:watch
```

## Architecture

```
mcp/
├── src/
│   ├── index.ts           # Entry point (stdio)
│   ├── server.ts          # The MCP server
│   ├── dispatch.ts        # Validates each call's arguments, then runs its tool
│   └── tools/
│       ├── routes.ts      # Route management handlers
│       ├── analytics.ts   # Analytics and audit log handlers
│       ├── storage.ts     # R2 storage handlers
│       ├── qr.ts          # QR code handlers
│       └── *.test.ts      # Handler tests
├── package.json
├── tsconfig.json
└── README.md
```

## Supported Domains

The MCP server can manage routes for any domain configured in `shared/src/types.ts` `SUPPORTED_DOMAINS` — tool schemas are generated from that list, so rebuild `shared/` after changing it (`pnpm -C shared build`).

## Security

- API key is required for all operations
- Supports 1Password secret injection (`op run`) to keep the key out of config files
- The server checks the arguments of every call with the tool's shared schema before it sends anything (`src/dispatch.ts`), and refuses a missing domain (`requireDomain()` / `NO_DOMAIN_ERROR`); the REST API validates again
- Rate limiting handled by Cloudflare WAF

## Dependencies

- `@modelcontextprotocol/server` - MCP server implementation
- `@bifrost/shared` - Shared types, schemas, and client
- `zod` - Runtime validation

## License

MIT — see [LICENSE](../LICENSE)
