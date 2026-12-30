# Secrets

Every secret a deployment of Bifrost can have: where it is set, what it opens, and how to change it. Names only, **never a value**. A new secret gets its row in the same commit.

This is the template's list. In your own copy keep a private one beside it, which says in which vault each value lies and who may change it.

## The table

| Secret | Where it is set | What it opens | Needed |
|---|---|---|---|
| `ADMIN_API_KEY` | Secret of the Worker, one value for each environment, and `.dev.vars` for local work. The same value goes to everything that calls the admin API: the dashboard's container (`ADMIN_API_KEY` in its environment, or in `admin/auth.env` for the Tailscale image), each MCP server (`EDGE_ROUTER_API_KEY`), `admin/.env.local` (`DASHBOARD_DEV_ADMIN_API_KEY`), `scripts/scan-route-credentials.mjs` (`BIFROST_ADMIN_KEY`), and `scripts/check-routes-before-upgrade.mjs` (typed at its prompt) | Everything in Bifrost: routes, files, QR codes, backups, feedback, analytics | Yes |
| `CLOUDFLARE_API_TOKEN` of a deployment | The shell that runs `wrangler`, or a secret of the environment that only `main` and version tags reach when you use the CI/CD example (README), never of the repository | Deploys the Workers. Code that it deploys can read every secret of that Worker | To deploy |
| `CLOUDFLARE_API_TOKEN` of the schema upload | The shell that runs `scripts/upload-api-shield.mjs`; the CI/CD example gives it the token that deploys, which then needs this permission too | Changes API Shield of one zone (API Gateway > Edit) | With API Shield |
| `CLOUDFLARE_API_TOKEN` of the Worker | Secret of the Worker, and `.dev.vars` for local work | Clears the cache of the zones in `CLOUDFLARE_ZONE_IDS` (Zone > Cache Purge), nothing else. ⚠️ Another token than the two above, under the same name: never give the Worker the one that deploys. The Storage page says so when Cloudflare refuses it | No |
| `BIFROST_RESTORE_TOKEN` | Nowhere. It is made for one restore, given to one terminal, and deleted afterwards ([backup-restore.md](backup-restore.md#prepare)) | Reads and changes every KV store of the account (Workers KV Storage > Edit) | To restore links |
| `CF_AUDIT_API_TOKEN` | Secret of the Worker | Reads the audit log of the Cloudflare account, and with the permission it needs (Account > Account Settings > Read) also the account's settings and members. It has to be a user token (README, "Layer 2") | No |
| `SLACK_BOT_TOKEN` | Secret of the Worker | Posts to the Slack channels its app was invited to (README, "Optional: Slack notices") | No |
| `TAILSCALE_AUTHKEY` | `admin/auth.env`, for the Tailscale image | Enrols a machine in your tailnet, with what the key's tags may reach. That can be the dashboard, and through it the whole admin API | With that image |
| `TS_OAUTH_CLIENT_ID`, `TS_OAUTH_SECRET` | Secrets of the same environment, only with the CI/CD example's deployment over Tailscale | Joins your tailnet with the tag you gave the client. The example's deployment can log in to the dashboard's server with it, once you have set that step up; whoever is root there can read the admin key | No |
| `GITHUB_TOKEN` of a job | Made by GitHub for each job | What the job's `permissions` say. It ends with the job | Nothing to do |

**Not secret, though they look like it:** `CLOUDFLARE_ACCOUNT_ID`, `CF_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `BACKUP_ALERT_SLACK_CHANNEL`, `FEEDBACK_SLACK_CHANNEL`. Keep them out of a public copy all the same.

**Made from the admin key:** the address of a film for the dashboard is signed with a key derived from it (`src/utils/media-address.ts`). It lasts 120 seconds, and a new admin key ends it at once.

**Stored data that opens something:** Wi-Fi passwords in QR codes, and route targets with a key in them. They are in KV, and a backup can contain them.

## How to change one

- **First the new one, then the old one goes.** After a leak it is the other way round, and an outage is accepted.
- Never type a value into a command, and never print one. `wrangler secret put` asks for it at a prompt. From a password manager, for example 1Password:

  ```sh
  NEW="op://Your-Vault/your-item/your-field" \
  op run --account your-1password-account -- \
    sh -c 'printf %s "$NEW" | pnpm exec wrangler secret put YOUR_SECRET_NAME'
  ```
- `wrangler secret put` works at once, without a release (`--env dev` for a development Worker). `printf %s` keeps a line break out of the value.
- ⚠️ **Three tokens can share the name `CLOUDFLARE_API_TOKEN`.** Each has its own place, and none belongs in another's:

  | Token | Its place |
  |---|---|
  | The one that deploys (Workers Edit) | The shell that runs `wrangler`, or the secret of the deployment environment |
  | The one that uploads the API schema (API Gateway > Edit) | The shell that runs `scripts/upload-api-shield.mjs`, only for that run |
  | The one that clears the cache (Cache Purge) | The Worker, with `wrangler secret put CLOUDFLARE_API_TOKEN`, and `.dev.vars` |

  `wrangler secret put` signs in with the token in its shell, the one that deploys. What you type at its prompt is the one that clears the cache.

### The admin key

The Worker takes one key, so the old one stops the moment the new one is set, for the dashboard too.

1. Make a long random value of letters and digits only. The dashboard's container does not start with a space, a line break, `"`, `\`, `$`, or a character outside ASCII in the key (`admin/scripts/render-nginx-conf.sh`). Production and development never share a value.
2. Put it into every place of the table's row, so that no copy stays old.
3. Set `ADMIN_API_KEY` on the Worker, and at once create the dashboard's container again. ⚠️ A restart is not enough: it keeps the environment the container was made with, so the old key. With the Compose file you started it with:

   ```sh
   docker compose -f admin/docker-compose.tailscale.yml up -d --force-recreate   # reads admin/auth.env
   docker compose -f admin/docker-compose.yml up -d --force-recreate             # or docker-compose.prod.yml: ADMIN_API_KEY from the shell or an .env file
   ```

   A container from `docker run` is removed and run again with the new value.
4. Look: the dashboard lists its routes, and the old key gets a 401.
5. Restart every MCP client and script that uses the key.

⚠️ **A rollback can bring the old key back.** A version of the Worker keeps the secrets it had, so a rollback to one from before the change makes the old key valid again. After such a rollback set the new key again, and check that the old one gets a 401. The same holds for the other secrets of the Worker: after a leak, also end the old value where it was made.

## After a leak

Change what the lost thing could read, the widest first: the token that deploys, then the admin key, then the narrow tokens. **Change also what the lost thing leads to:** after the token that deploys, every secret of the Workers; after a Tailscale secret, the admin key, if the dashboard or its server can be reached with it. Then read the Audit page, and Cloudflare's own audit log, for changes that nobody expected.

- **Backups:** `r2_download` on the Audit page names the downloads through Bifrost. A read directly at Cloudflare (dashboard, API, Wrangler, S3) leaves no row there. After a leak of a token that can read R2, treat every backup as read.
- **Wi-Fi passwords, and route targets with a key in them:** change them after a leak of the admin key or of a token that can read KV or R2. A backup can contain them, and the admin key reads them from the lists of routes and QR codes, which leaves no row.
- **Who it was:** after a leak of the admin key, the name in an audit row proves nothing, because whoever holds the key can send any name. The address is the one of the connection to Cloudflare. It can be shared: all people behind one dashboard container have the container's. It is a hint, not proof of a person.
