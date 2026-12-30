# Changelog

All notable changes to Bifrost are documented in this file.

For deployment instructions and project context, see [AGENTS.md](./AGENTS.md).

---

## v1.63.1 (2026-12-30) — Small faults with unusual links

**Why:** a link with an unusual address, or one whose record somebody wrote past Bifrost, was not handled right in some places, and some documents were wrong. PATCH under the Versioning rule: fixes. **No migration;** no new secret or permission. Deploy the Worker, rebuild the dashboard, and rebuild and reconnect the MCP server.

**After upgrading:**

1. **If you made a `ci-cd.yml` from the example,** it pushes the Tailscale image of the dashboard as `latest`. The example now pushes it as `:tailscale`, the tag that `admin/docker-compose.tailscale.yml` pulls. ⚠️ If your server pulls `latest` by name, change the workflow and that name to `:tailscale` together, or the server stays on the old image. If you want the plain image, build and push it yourself, as `admin/docker-compose.prod.yml` says. If you deploy by digest, as the example does, nothing changes for the server.
2. If you use API Shield, upload the schema again, with `node scripts/upload-api-shield.mjs`.
3. `wrangler.toml` has a commented line for `SECURITY_CONTACT_EMAIL` in both environments. If you have not set it yet, put your own address there: `/.well-known/security.txt` names it.

### Fixed

- **The picture of a QR code opens its link also when the address is unusual.** A browser reads a backslash as a slash, drops a space at the end and a tab, and resolves `..`, so the code for `/sale\new` opened `/sale/new`. These are encoded now, in the pictures of the Worker and of the dashboard, and in the address that the Routes page copies and opens, the gallery page links to, and `get_qr` prints. The picture of an ordinary address is the same as before. Print a code with such an address again. `GET /api/qr/from-route` still refuses a `path` with `../` in it: that is the check against path traversal.
- **The cache purge after a change names the address that a browser asks for.** For a link with `..` in it, it cleared another one. For one with a sign such as `&` or `+` in it, it named only the form in which a gallery page writes it, not the one that a browser makes of a typed address. It names both now.
- **The link in the details of an audit entry** opens the address that the entry is about, also when that is unusual.
- **The Routes page offers no address of a link whose domain it does not know.**
- **A search no longer fails because of a link whose record has a `domain` that is no text.** The search in the list of one domain answered 500. Only a write past Bifrost can make such a record.
- **Answers that give a link back name it by the address at which it is served.** Reading, changing, switching, moving or transferring a link could answer with a domain that stood in its record. A record is stored without one the next time that it is written.
- **`pnpm run backup:restore` brings back a link with such a record too,** and says that its record names another address. Deploy this version first.
- **MCP tools:** `delete_qr` says what the audit log keeps of a deleted code: a copy, if it can be written, without the password and user names of a Wi-Fi code, and of a code that cannot be read at most its address. It promised the whole record, and so did the dashboard. `list_audit_logs` no longer prints a stored text that looks like the mark `[exact value as JSON]` of the other tools.
- **The Admin API no longer names rate-limit headers to browsers of other origins** (`Access-Control-Expose-Headers`), because it sends none. If you mount the limiter of `src/middleware/rate-limit.ts` for a page on another origin, give their names to `cors()`.

### Operations

- **`docs/cloudflare-waf.md`, rule 1:** a custom rule can skip Super Bot Fight Mode (Pro and above), but not the Bot Fight Mode of the Free plan. For that one the document now says what helps.
- `openapi/bifrost-api.yaml` describes `GET /api/metadata/og`, and a test compares its operations with those of the Admin API.
- **A busy computer makes the speed tests fail even less.** They wait some 10 seconds for a quiet moment, no longer 3, before they say that a function is not linear. The limit is the same.
- `admin/docker-compose.prod.yml` says how to build and push the plain image that it pulls.
- Dashboard start-up code: 622.4 KiB gzip (ceiling 672.0 KiB); on-demand files 2347.6 KiB gzip (ceiling 2528.0 KiB)

## v1.63.0 (2026-12-30) — Bring missing links back from a backup

**Why:** a backup could be checked and tried, but nothing could put its links back. MINOR under the Versioning rule: a new command. **No migration;** no new secret of the Worker, variable or permission. Deploy the Worker, and rebuild and reconnect the MCP server; the dashboard works as before.

### Added

- **`pnpm run backup:restore` adds the links and QR codes of a backup that are missing in the store.** `plan` changes nothing and writes a list to read; `write` adds what is on it. It never deletes, and writes nothing where it sees that something is. ⚠️ Nobody may edit links or QR codes during a run and for ten minutes after it. It was rehearsed with two records only: **rehearse it on your development or a scratch store first** ([docs/backup-restore.md](docs/backup-restore.md)).

### Fixed

- **The picture of a QR code leads to the address at which its link is served.** Before, it led to the path inside the stored record, which can be another one when somebody wrote the record past Bifrost.
- **MCP tools: a stored time that cannot be printed reads `Unknown`.** That is a time that a link lacks, or one of a link or QR code that no date can hold. Before, reading, updating, switching or moving such a link was reported as failed, and reading, updating or deleting such a QR code, also when the change had worked.

## v1.62.1 (2026-12-29) — The backup alert no longer waits for the backups before

**Why:** earlier backups that the storage did not hand over could keep the Slack alert after a backup from being sent. PATCH under the Versioning rule: fixes, and tests that measure better. **No migration;** no new secret, variable or permission. Deploy the Worker; the dashboard and the MCP server need no rebuild.

### Changed

- **The Slack alert after a backup is about that backup, and about days without one.** ⚠️ It no longer names a drop in the number of records, nor another backup that is damaged, incomplete, or stored late, nor a folder for a day to come. The dashboard and `GET /api/backups/health` still name all of these, so **poll that endpoint once a day** if you rely on alerts. A run that is repeated for an older day is judged by that day alone, and a backup that is gone right after the run is an alert of its own.
- **After you move the hour of the backup to an earlier one,** the alert can name the day of the move as missing until seven later backups are stored, although none was due. `GET /api/backups/health` does not.

### Fixed

- **The alert could stay unsent because of the backups before.** The health check after the nightly run also looked at those 7 backups. When the storage gave no answer for three or more of them, nothing else could leave the Worker, the alert included. When calls of the backup itself get no answer, the alert can still stay unsent (`TODO.md`).
- **`backup:drill` runs on a fresh checkout** after `pnpm install`. It needed `pnpm -C shared build` too.

### Operations

- **A busy computer hardly makes the speed tests fail any more.** They compare how the time grows with the length of a text. They catch growth that is clearly faster than the text's, not a small excess. For the backup archive they count how much is read.
- Dashboard start-up code: 622.3 KiB gzip (ceiling 672.0 KiB); on-demand files 2347.6 KiB gzip (ceiling 2528.0 KiB)

## v1.62.0 (2026-12-28) — Backups are only added

**Why:** a repeated run replaced the backup of its day, so a later and poorer one could take the place of a good one, and nothing could be locked against changes. MINOR under the Versioning rule: new behaviour of the backup run and new warnings of the health check. **No migration;** no new secret, variable or permission.

**After upgrading:** nothing has to be done for your backups. Those that v1.17.0 or a later release stored stay good, whenever you upgrade. One exception: a backup from before v1.37.2 with a record of more than 1 MiB counts as unusable in the backup health.

1. Run `pnpm install` and `pnpm -C shared build`, deploy the Worker, then rebuild the dashboard. An older dashboard cannot read the backup health when an earlier backup is `unusable`. The MCP server needs no rebuild.
2. **A repeated run now keeps the first backup of a day.** It checks what is there, adds only a manifest that is missing, and fails without a change when what is there does not fit. A day of which only the manifest is there gets an archive, and the run then fails, because the two do not go together.
3. **A bucket lock is optional.** With one, Cloudflare refuses any change to a stored backup. ⚠️ It must not be longer than your lifecycle rule, and it keeps deleted links and Wi-Fi passwords too. [docs/backup-restore.md](docs/backup-restore.md) has the commands, and how to lift it. **With a lock an older version cannot repeat a run,** because it replaces the files: the run fails and the first files stay. Without a lock it replaces them, so do not repeat a run after going back.

**What you may notice:**

- **The backup health says more,** and so do the Slack alerts if you use them. It names faults of the 7 backups stored before the latest, until 7 later ones are stored, also those from before the upgrade. That is the first time it says so, not a new fault. Each look reads the latest backup and at most two earlier ones that it does not know yet, so after the upgrade it takes a few looks until all are read. The answer does not say which are not read yet.
- **Two files of the latest backup that do not go together are critical.** Until now that was a warning, and only when the numbers of records differed. An older version can have left such a pair after a repeated run.
- **A backup run that you start more than 5 minutes before the backup is due (20:00 UTC) stores nothing,** also on your own computer: what it stored would take the name of the real backup.
- **`backup:drill` prints other fields under `manifest`,** and ends with exit code 2 when the two files do not belong together.

### Added

- **One rule says whether the two files of a night go together,** for the run, the health check and `backup:drill`: the same night, number of records, numbers of records left out, run and SHA-256. What an earlier version did not write is no fault in its backups. [docs/backup-restore.md](docs/backup-restore.md) says what this cannot notice.
- **New warnings of the backup health,** for the latest backup and the 7 before it: one is `unusable`, also when only its content is damaged; a gap among them, until now named only until a sound backup had followed it; one was stored more than 75 minutes late; the latest holds fewer than half the records of an earlier one; there is a folder for a day to come. An archive from before its night was due is critical. That an archive is sound is kept in KV, so that it is not read again. One that was overwritten is `unusable`.
- **The hour of the backup can be moved without an alert.** Each archive now says when it was due, and is judged by that. If your last backup is from before this version, let the new version store one night first. After a move to an earlier hour look once whether the first night was stored, because one that never ran can go unreported; and if an older version ran in between, or you moved the hour in the week before this upgrade, one day can be named as missing although no backup was due. Let one night be stored under the new hour before you move it again.
- **`backup:drill` works without a manifest** when you give the archive's own number of records (`--route-count`).
- **The Audit page names Cloudflare's lifecycle rule for what it removed,** in every bucket, if you capture changes from outside. It credits the nightly backup only with the two files the run stores, at the time it runs. That goes by name and time, so it is no proof.

### Fixed

- **A storage call that never answers** ends after 30 seconds and no longer holds up the run.
- **A read of the links, or a write of a backup file, that fails is repeated once.** A write without an answer may have stored the file all the same, so the run looks before it writes again.
- **A record with a number too large to keep** (`1e999`) is left out of the backup and counted; it would have come back as an empty value. ⚠️ Such a link can work, and is then missing from the backup, so the health warns of it. Only a write outside Bifrost can make one.
- **A record nested too deep to be written** no longer ends the run. It counts as one that is not JSON.
- **One very large value in KV** (over 1 MiB) is left out without being parsed. A manifest with a long list of keys is cut to 64 KiB, and the number of records left out stays whole.
- **Whether a backup was stored late** goes by the time R2 names, no longer by the manifest's.
- **Part of a file is never taken for the whole** when R2 ends an answer early.

### Operations

- `TODO.md` names two open points of the health check: its CPU time was not measured on the free Workers plan, and it lists all backup folders.
- Dashboard start-up code: 622.3 KiB gzip (ceiling 672.0 KiB); on-demand files 2347.6 KiB gzip (ceiling 2528.0 KiB)

## v1.61.0 (2026-12-28) — Backups you can try, and refusals that say why

**Why:** nobody could tell whether a backup can be used before it was needed, and several failures said too little: a refused link, a purge key that Cloudflare no longer takes, a page of files that cannot be read. MINOR under the Versioning rule: a new endpoint, a new notice and two commands. **No breaking change, no migration;** no new secret, variable or permission.

**After upgrading:**

1. Run `pnpm install` and `pnpm -C shared build`, deploy the Worker, then rebuild the dashboard. The MCP server needs no rebuild.
2. If you use API Shield, upload the schema again, with `node scripts/upload-api-shield.mjs`.
3. If you made a `ci-cd.yml` from the example, compare it with the new one. Yours still deploys any branch by a manual run, and any tag that begins with `v`. Move its secrets into an environment as well, because in the repository every pushed branch can read them, and deploy the image by its digest (README, "Optional: CI/CD").

**What you may notice:**

- **A site behind a proxy route sees less of where a visitor came from:** the site (`https://links.example.com/`), no longer the page with its path and query. A target that reads the page from `Referer` gets only the site. One that allows requests by the host works as before.
- **The Storage page can show a new notice** if you set zone ids for the cache purge, but no key, or one that Cloudflare refuses.
- **In the new deployment example a tag such as `vnext` starts no run any more,** and one such as `v1draft` runs the checks and deploys nothing. Only a complete version (`v1.2.3`) is deployed.
- **If you added steps to your `ci.yml`,** `pnpm run test:gates` fails until the deployment example has them too.
- **TypeScript files of your own in `scripts/`** are type-checked by `pnpm run typecheck` now, and so by CI.

### Added

- **A downloaded backup can be checked and tried on your own computer.** `pnpm run backup:drill` checks the two files of one day and unpacks the records. `pnpm run backup:try` starts the Worker of your checkout with them and asks it for one redirect and one QR code. The first says which figures it only takes from the manifest. Neither changes anything in your deployment. [docs/backup-restore.md](docs/backup-restore.md) has the steps. ⚠️ No command writes a backup back into the live store, and there is no tested procedure for it.
- **The Storage page says when Cloudflare refuses the key of the cache purges,** and for which domains. Until now only the log and the audit entries did, while visitors went on getting the old files. The page asks when it is opened and keeps an answer for five minutes (`GET /api/storage/purge-check`). It has Cloudflare clear one address that no file or link belongs to. An outage of Cloudflare, or an answer that is not a clear refusal, shows nothing.
- **How long backups are kept is documented.** They are kept until you delete them, with links and QR codes that you have deleted since, and the Wi-Fi passwords in them. README has the command for a lifecycle rule that limits this. The backup health answers as before with one.

### Fixed

- **A refused link says why.** Creating, changing, moving or transferring one answered only `Validation failed`, for example for a wildcard with too many levels. The answer now has the first reason in `message`, with the field's name where the text lacks it, which the dashboard and the MCP tools show; `details` is unchanged.
- **Storage keeps its paging when a page cannot be read,** so you can go back from it.
- **A proxied site is not told which page led to it,** only which site, see above.
- **An upload of the API schema cannot leave the domain without one.** `scripts/upload-api-shield.mjs` deleted the old schema first, so a failure left none. It now deletes the earlier ones only after Cloudflare says that the new one is stored and enabled, and says what is known when something fails. One that cannot be deleted is named with `API_SHIELD_OLD_SCHEMA_LEFT`; the next run tries again. It uploads the schema without its texts, about 40 KiB in place of 112, because on Cloudflare's Free plan the old and the new one together may have 200 KiB. Its output has the HTTP status and Cloudflare's numeric codes, no longer Cloudflare's texts and ids.

### Operations

- **The deployment example runs the same checks as CI,** with the same version of the secret scanner, and deploys only a complete version tag, or `main` by a manual run. One job decides that for all deployments. A deployment that runs is never cancelled by a later one; one that waits can be replaced by a newer one. A test compares the example with `ci.yml`. README starts with an environment for the secrets that only `main` and version tags reach. It also says who should be able to make those, and to pin the actions. The last job gets the digest of the image that its own run built, because anybody who can push a branch can replace `latest`.
- The API description names the fields of a QR code, and a test compares them with what the Worker takes. It states no lengths, so none of them is a reason for API Shield to refuse a long logo. API Shield's own limit for a whole request still can; AGENTS.md says for which requests, and what to do.
- A private fork that takes the two sanitisation steps out of `ci.yml`, as README tells it to, passes `pnpm run test:gates` now.
- `TODO.md` was checked item by item against this version.
- `.gitignore` and `.dockerignore` name downloaded and unpacked backups. Keep them outside the checkout all the same.
- Dashboard start-up code: 621.6 KiB gzip (ceiling 672.0 KiB); on-demand files 2342.9 KiB gzip (ceiling 2528.0 KiB)

## v1.60.0 (2026-12-25) — Stricter proxies, redirects and wildcards

**Why:** the results of a security review. MINOR under the Versioning rule: **breaking changes** for proxy routes, redirects, wildcard routes and the Slack notices, see "Breaking". **No migration.** No new secret is needed, unless you use the Slack notices.

**Before you deploy, look at your routes.** Update your checkout, build the shared package, and run the check. It asks for the admin key without showing it, reads the list of routes, and changes nothing:

```bash
pnpm install
pnpm -C shared build
node scripts/check-routes-before-upgrade.mjs https://bifrost.example.com
```

The address is that of your admin API. The check fails with a message when it cannot read the whole list. It names each route to look at, with one of these words:

- `proxy`: does the site need a sign-in, or cookies from its server? Then it stops working behind a proxy route. Redirect to it instead.
- `target`: this redirect will answer 404. Give it an allowed address.
- `wildcard`: this one will no longer be found. Move it to a path with at most eight levels.
- `unreadable`: the stored record cannot be read, as before. The Routes page can delete it.
- `capitals`: a route stored with capital letters. It never answers and cannot be edited, moved or deleted, and this upgrade does not change that. An edit or a move that names it can change the route with the same path in lowercase. `POST /api/routes/normalize-case` repairs it.
- `repair`: the stored path is not in the form that the API gives a path, for example because of a `?`, an escape such as `%61`, or a slash too many. ⚠️ An edit or a move that names it is refused or changes another route. Repair it by its key first ([docs/upgrade-operations.md](docs/upgrade-operations.md), part 3). Alone, the word means that this upgrade changes nothing for the route.

**Before you run `normalize-case`,** look through all routes with capital letters: it converts every one, on all domains, and each can then go live. Remove one that must not go live by its exact key: `wrangler kv key delete --binding ROUTES --remote --preview false 'links.example.com:/Promo'`. **Afterwards read `errors` in its answer.** A route that is named there was refused and is unchanged, or the storage failed half-way, and then both keys can be there and the lowercase one can be live. Look at both keys of each before you change anything, and run the check again: a route that still has the word was not converted.

A printed QR code that leads to one of these routes is affected with it.

**Slack notices:** if you use them, make a Slack app and set the new secrets (README, "Optional: Slack notices") before you deploy. The old ones are ignored without a message, so **no notice comes until the new ones are set**. Afterwards delete the old secrets and the webhooks themselves.

| Before | Now |
|---|---|
| `BACKUP_ALERT_SLACK_WEBHOOK` | `SLACK_BOT_TOKEN` and `BACKUP_ALERT_SLACK_CHANNEL` |
| `FEEDBACK_SLACK_WEBHOOK_URL` | `SLACK_BOT_TOKEN` and `FEEDBACK_SLACK_CHANNEL` |

**Then, in this order:** deploy the Worker, rebuild the dashboard, rebuild the stdio MCP server (`pnpm -C mcp build`) and reconnect it. The Worker needs the shared package you built above. If you use API Shield, upload the schema again.

### Breaking

- **The Worker sends a site behind a proxy route none of the visitor's cookies, sign-in or address headers.** It drops the cookies that the site's server sends, and refuses the script of a service worker (one that goes on running in the browser). It also drops headers that act on the whole host, such as those that ask the browser for more about the device. What concerns the page itself passes as before. A site that needs one of these, or that has a password window of its own, does not work, or not fully, behind a proxy route. The scripts in its pages still run on your host, so proxy only sites you trust. A site behind a service binding is not proxied and stays as it is.
- **A redirect leads only to an address that begins with `https://`, `http://`, `mailto:` or `tel:`.** A web address is written in full, with both slashes and the host. Any other is refused with a 400 that says so. A route stored earlier with another one opens nothing. It stays in the list, can be edited, moved and deleted, and works again once it has an allowed address. Until then the dashboard shows its address as plain text, not as a link, and a link gallery does not list it. What a QR code holds itself may have any scheme, as before; a code that leads to a route follows the route.
- **A wildcard route has at most eight levels before `/*`.** A deeper one is refused with a 400 that says so, and the addresses below one stored earlier no longer find it. `normalize-case` still converts such a route to lowercase, and names it in the new field `warnings`. A seed file that holds one is refused as a whole, also when the route is stored already, and so is a QR code that is saved for one. A route without a wildcard can be as deep as before.
- **Slack notices are sent with a bot token in place of a webhook address,** with the settings above. They stay off until a channel is set.

### Added

- **The Audit page shows each download of a backup** through the Storage page, the API or an AI agent, with the recorded person, or `api-key`: a script, an AI agent, or a person at a dashboard that sends no identity (any but the Tailscale image). A read directly at Cloudflare leaves no row, and a database that does not answer loses the row, never the download. The new action is `r2_download`, with a filter of its own.
- **The size of the database is in the log after each daily backup,** with a warning from 2 GB on, and a notice in the channel of the backup alerts, if one is set. On Cloudflare's free plan lower the two limits in `src/db/size-watch.ts`.
- `docs/secrets.md` lists every secret by name: where it is set, what it opens, how to change it, and what to do after a leak.

### Fixed

- **Finding a route takes at most ten reads of the store,** whatever the address.
- **Long texts that come with a visit,** such as the browser's name or the page before, are cut to a fixed length before they are stored. Ordinary ones are far shorter and stay as they are.
- **A feedback report that is too large is refused while it arrives,** also when it does not say how large it is.
- **A redirect whose stored target is no address answers 404** and counts no click. It answered 500.
- A Slack notice that Slack refuses counts as failed, and the log names the reason, such as `not_in_channel`.

### Operations

- `scripts/check-routes-before-upgrade.mjs` lists the routes that this upgrade affects, by the Worker's own rules.
- README says to build the shared package before the first deployment and after each update. The guide no longer names an option for serving a folder, which this router does not have.
- The guide has the new rules for proxy routes, redirects and wildcards. The API description and the MCP tools name the allowed targets and the eight levels.
- Dashboard start-up code: 622.2 KiB gzip (ceiling 672.0 KiB); on-demand files 2347.0 KiB gzip (ceiling 2528.0 KiB)

## v1.59.1 (2026-12-24) — Feedback keeps its screenshots, and two development leaks are closed

**Why:** a feedback report could lose its screenshots, a development deployment told whoever asked what had gone wrong inside, and the dashboard's dev server could be made to send its admin key outside the API. PATCH under the Versioning rule: fixes only. The last two concern development only; production deployments and the dashboard images never had them. **No migration;** no new secret, variable or permission.

**After upgrading:** deploy the Worker, a development one too, and restart a running `pnpm dev` or `vite preview`.

### Fixed

- **A feedback report keeps its screenshots when the database reports a failed save that it carried out.** The files were deleted after any failure, so such a report was stored without them. Now the report is looked for first, for three seconds at most. If it is there, the submit is answered as done, with its audit entry. If it is not, its files are deleted. If that cannot be read, the files stay, the answer is a 500 as before, and the log line `feedback-files-kept` names the report's id.
- **An unhandled error answers `{ "error": "Internal Server Error" }` in every environment.** With `ENVIRONMENT = "development"` the answer also had the error's `message`, on public redirect and proxy links too. Credentials were redacted in it, but it could name a path or a stored key. The log names the error's class, as before.
- **The dev and preview servers refuse a path with a `.` or `..` segment** (400 `BAD_API_PATH`). They forwarded `/api/../x` to the Worker as `/x`, with the admin key of `admin/.env.local`. A browser resolves such a path before it sends it, so only another program that reaches the server could do this. Encoded dots were refused already, and nginx in the dashboard images never forwards a path that leaves `/api` this way.

### Operations

- `docs/credential-redaction.md` says how to revise the credential policy, its tests and their hashes.
- Dashboard start-up code: 621.6 KiB gzip (ceiling 672.0 KiB); on-demand files 2346.7 KiB gzip (ceiling 2528.0 KiB)

## v1.59.0 (2026-12-24) — TypeScript 7, and an audit log that says more

**Why:** TypeScript 7 checks this repository in about a second, so the tests are type-checked now too. And the audit log did not say whether the cache was cleared after a file change, nor find a moved file by its old place. MINOR under the Versioning rule: new audit entries and a new command. The Worker, the dashboard and the MCP server run the same JavaScript as if built with TypeScript 6. **No migration;** no new secret, variable or permission.

**After upgrading:**

1. Run `pnpm install` once in the checkout.
2. Deploy the Worker, rebuild the dashboard, then rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it.

**If you changed the code of your copy:**

- **A script of yours that uses the compiler** (`import ts from 'typescript'`, `ts.createSourceFile`) stops working: version 7 has another programming interface. Read source code with `parseSource(fileName, text)` from `scripts/check-boundary-reads.mjs`, and take the node tests from `typescript/ast`.
- **A `tsconfig.json` of yours** must not set `baseUrl`. TypeScript 7 refuses it.
- **Tests you added under `test/`** are type-checked by `pnpm run typecheck`, and so by CI. Expect errors in them the first time. AGENTS.md, "TypeScript configuration", says what the tests can use.
- **Ticket keys in your `TODO.md` or `CHANGELOG.md`** now fail `pnpm run public:check`. README.md, "Public sanitisation in a fork", says what a private copy does.

### Added

- **The cache purge that follows a file change is in the audit log:** one `r2_cache_purge` entry for an upload that replaces a file, a delete, a rename, a move or a change of its settings, marked `automatic`, with how many addresses were purged, failed, or belong to a domain without a zone id. The Audit page says it in words. There is no entry when no address was due, or when no `CLOUDFLARE_API_TOKEN` is set.
- **A renamed or moved file is found in the audit log by its old place too,** on the Audit page and with the MCP tool `list_audit_logs`, whose entry ends with where the file came from.
- **`pnpm run check:affected`,** a quick check while you work: the static checks, and the tests that your uncommitted changes can reach (`--since <ref>` for a whole branch). It never replaces `pnpm run check`.
- The log of a failed backup names the step it failed at: `list`, `read`, `archive` or `manifest`.

### Changed

- **TypeScript 7.1 in all four packages.** The compiler is a native program now. The JavaScript it builds for `shared` and the MCP server is byte for byte the same; the type declarations differ in quotes, order and spelling only.
- **The root tests are type-checked, with no error allowed.** `pnpm run typecheck` covers them, as strictly as the Worker.
- **CI checks a Dependabot branch once,** by its pull request. Before, the push ran the same checks a second time. All other branches, and pull requests from forks, are checked as before. If a branch protection of yours requires the check of the push, it is the same check name. `ci-cd.yml.example` does the same.

### Fixed

- **The MCP tool `get_object` returns whole files only.** A file that was replaced while it was read, or that did not arrive whole, is an error that says so, not a mixture. Never more than the size it described is read.
- **The dashboard reads at most 32 MiB of a JSON answer,** as the MCP server's client does since v1.57.0. A longer one ends with an error that says so, and is not asked for again.
- A purge request that gets no answer counts as failed, and the remaining addresses are still sent. Before, it ended the whole purge, and Purge Cache answered with a 500.
- **Purge Cache is refused on a read-only bucket** (403), and the Storage page no longer offers it there. No address serves the backup bucket, so there was nothing to purge.
- **The script checks also run in a symlinked directory.** Seven of them did nothing there, and passed.
- The public check no longer stops at a file that is deleted and not yet staged.

### Operations

- **The public check reads the files of every commit, not only the last state.** A private value that one commit adds and a later one removes is public once both are pushed, so CI and the push hook refuse it now. In a clone with a list of extra terms, the commit hook checks what is staged as well.
- **`TODO.md` and `CHANGELOG.md` may hold no ticket key** (capitals, a hyphen, a number). RFC and CVE numbers and the like are allowed. AGENTS.md says what `TODO.md` never holds.
- `TODO.md` was checked item by item against the code and against that list: 51 items are left of 77.
- Dashboard start-up code: 621.0 KiB gzip (ceiling 672.0 KiB); on-demand files 2342.0 KiB gzip (ceiling 2528.0 KiB)

## v1.58.0 (2026-12-24) — A move never loses the link

**Why:** a move to another path could lose the link. MINOR under the Versioning rule: the answer to a move that stops half-way has a new code. **No migration;** no new secret, variable or permission. **Upgrade soon:** v1.51.3 to v1.57.0 have this fault, and older ones may.

**After upgrading:**

1. Deploy the Worker, then rebuild the dashboard.
2. **Look whether a link is missing,** if a move of a link ever ended in an error. The audit log cannot tell you: until now such a move left no entry. Compare the links in an older nightly backup (`daily/<YYYYMMDD>/kv-routes.ndjson.gz` in the backup bucket, one link a line) with those you have. A link that is only in the backup, and that the audit log does not show as deleted, moved or transferred, was lost: create it again from its line there.

### Fixed

- **A link that is moved to another path is never lost.** When Cloudflare KV reported a failure after the link was written at its new address, the Worker deleted it there again. KV can report a delete as failed that it carried out, and the link was then gone from both addresses. It needs a storage failure at that very moment, so it is rare. What was written at the new address now stays. Moving a link to another domain did not have this fault.
- **A move that stops half-way says so.** The answer is still a 500, now with the code `ROUTE_MOVE_INCOMPLETE` and a sentence on what was found at each address: look at both before you try again. The same for a move to another domain, and in the dashboard and the MCP tools. When the old address is seen to be gone, the move is done and answers as such.
- **The audit log has a row for it,** with both addresses and what is where. Before, there was none.

### Changed

- The Audit page names both domains of a link that was moved to another domain.

### Operations

- Dashboard start-up code: 620.6 KiB gzip (ceiling 672.0 KiB); on-demand files 2341.8 KiB gzip (ceiling 2528.0 KiB)

## v1.57.0 (2026-12-24) — Links that stay off their gallery, and a limit on answers

**Why:** a few cases were left in which a link gallery could list a link again after it was gone, and the API client of the MCP server read an answer of any size. MINOR under the Versioning rule: **one breaking change** for scripts that send a whole link back, see "Breaking". The rest are fixes. **No migration;** no new secret, variable or permission.

**After upgrading:** deploy the Worker, rebuild the dashboard, then rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it.

### Breaking

- **A link that is sent back whole is compared with the stored link.** With a mark and an `updatedAt` older than that of the stored link, it is refused with 409 `ROUTE_SOURCE_CHANGED` when it would put the link on its gallery page, also when the link never was on it. Read the link again and send your change. This is for links on a domain with a gallery only.

### Fixed

- **A link that was just marked and then deleted, moved or unmarked cannot come back to its gallery.** KV can answer with a copy from before the mark. A delete, move or save that was made on such a copy left nothing in the gallery's list, so the entry of the earlier save could still arrive and be listed until the half-hourly comparison. Every such write now leaves a row that says the link is off; the comparison forgets those rows after a day.
- **A mark that an edit sets itself stays.** Set together with `enabled: false`, right after somebody else had taken the link off, it was dropped as if it were the old one.
- **The audit log shows when a mark went off with an edit.** Switching a link off, or moving it without changes, can take an old mark off too. That row now shows the link before and after; a switch is then listed as an update.
- **The API client reads at most 32 MiB of a JSON answer.** It is used by the MCP server. A longer answer ends with an error that says so, and that a change may have been carried out. File downloads, QR images and the changelog are not counted.
- **A link is handled by the path of the key it is stored at,** also where the path inside its record is another one, which only a record written outside the API can have. A wildcard redirect or proxy with such a record lost the rest of the visitor's path, or answered 404. Cards went by the key before.
- **The button of the backup status, and "Try again" at a note that could not be read, keep the keyboard focus** while they read.

### Tests

- The route dialog is closed in every way while a link is being written with a picture of its file: the picture stays when the link was written, or when nobody knows, and goes when it was refused.

### Operations

- Dashboard start-up code: 620.6 KiB gzip (ceiling 672.0 KiB); on-demand files 2341.8 KiB gzip (ceiling 2528.0 KiB)

## v1.56.0 (2026-12-24) — Link galleries, and pictures of files on cards

**Why:** a link domain answered its bare address with a 404, and a card for a PDF or a film showed the same image for every link. A domain can now show one public page with the links you choose, and a card the first page of its PDF or a moment of its film. MINOR under the Versioning rule: two new features, **both off by default.** Until you name a domain for them, visitors, cards and links behave as in v1.55.0; the one cost is a list request to R2 for each file that is deleted, replaced or moved out of a bucket with a custom domain. **One migration,** `drizzle/0014_link_galleries.sql`; no new secret, variable or permission. The stdio MCP server's tools gain fields.

**After upgrading:**

1. **Apply migration `0014` to each environment before you deploy the Worker there** (`pnpm run db:migrate:v14:prod`, `pnpm run db:migrate:v14:dev`). It adds two empty tables. A Worker that runs first serves no gallery, and nothing else changes.
2. Deploy the Worker (`pnpm run deploy`, or your own pipeline), then rebuild the dashboard: a new dashboard on an older Worker shows a Link Gallery page that cannot be read.
3. Rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it (`/mcp` in Claude Code).

- If you use API Shield, upload `openapi/bifrost-api.yaml` again.
- If a script of yours writes objects under `previews/auto/` in a bucket with a custom domain, give them another folder: those names are refused now.
- To have a gallery, follow README, "Optional: Link galleries". To put pictures of files on cards, follow README, "Optional: Link previews for file routes", step 7. **Pictures publish content of your files:** read that step first. It also says why pictures need the API token that purges Cloudflare's cache.

### Added

- **Link galleries (off by default):** one public page at the root of a link domain, listing only the links somebody marked for it, in groups, one of them first as "Start here". It never shows what a link opens.
  - **Off in three ways as shipped.** No domain is named in `GALLERY_SITES` (`shared/src/gallery-config.ts`), a named domain is off until you switch its page on, and search engines have a switch of their own.
  - **Never on a website's own domain.** A bare domain (also one under a usual two-part ending, such as `example.co.uk`), a domain with a website behind a service binding, one with other supported domains below it, and the Admin API's host cannot have one, whatever the configuration says. An enabled link at `/` wins over the page.
  - **One object per domain says how the page looks:** name, colours for light and dark, typeface, picture, website and footer links. The example is neutral, has no picture and asks no other host for anything.
  - **What can never be listed:** a disabled link, a wildcard, a link to the Admin API, a private network or a private address, and a link whose target looks like it carries a credential, also an acknowledged one. A write that marks one is refused with 400.
  - **A link taken off is gone at the next load, and stays off.** The page is never stored, and each entry is held against its stored link when the page is made. An edit or move that would put the link back because it was built on an older copy is refused with 409 `ROUTE_SOURCE_CHANGED`, nothing saved. One that leaves the link off the page, such as disabling it, is always saved; the mark of an older copy is switched off with it, and the answer says so. The limit: if the database does not answer, the change is saved all the same, and a note in the answer says that the page follows; it does so after about a minute. An edit made in that time is not held against anything.
  - **A listed link that is pointed at another public target stays listed** under the title it has.
  - **Other links do not depend on it.** A save never fails because of the gallery. While a page is on and its list cannot be read, or it has nothing to show, visitors are sent to the website you named.
- **Six route fields,** `showInGallery`, `galleryTitle`, `galleryDescription`, `galleryGroup`, `galleryKind` and `galleryFeatured`, in create, update, seed, migrate and the MCP tools `create_route` and `update_route`. A transfer to another domain drops them. At most 100 links per domain are listed. On a domain without a gallery a new mark is refused; one a link has already, or a seed brings, is kept and does nothing, and the answer says so.
- **`GET /api/gallery`, `GET /api/gallery/preview` and `PUT /api/gallery/settings`.** A change of a switch is in the audit log as `gallery_settings_update`.
- **Dashboard:** a Link Gallery page with the switches, the listed links and a preview of the page on a desktop or phone, light or dark; a Link gallery section in the route dialog; a chapter in the User Guide.
- The half-hourly cron also compares the list with the routes and puts right what a failed write or a change made directly in KV left behind.
- **A picture of the file on the card (off by default),** on domains named in `AUTOMATIC_PICTURE_DOMAINS` (`shared/src/automatic-picture.ts`, shipped empty). The dashboard draws the first page of a PDF, or a moment of a film that shows something, for a link you make or point at another file, and offers one for other links.
  - **Nobody publishes one without having seen it.** On save the dialog shows the picture, large, and says that it becomes public. It is stored only with the answer "Save with this picture", which can be given once this very image has loaded and stood still for a moment.
  - **Its name is made of the file and of the image,** `previews/auto/v2-<file>-<background>-<image>.jpg`, and the Worker checks both on upload. An earlier name can never show another image, or a picture of another file.
  - **It goes with its file:** when that is deleted, replaced or moved to another bucket, when the link drops it, and when the save it was made for is cancelled or refused. The removal is tried again when it fails, and is in the audit log. After a storage write whose outcome is not known, the pictures stay only while the file is still there unchanged. A picture that could not be removed, or whose address could not be purged, is listed by `GET /api/storage/pictures-left`, and on the Dashboard and Storage pages. A removal cannot call back what a chat app has fetched already.
  - **The question is asked by the dashboard.** Whoever holds the admin API key can store any image under such a name, as with other preview images.
  - **A link is never written by itself.** One that names a picture that is gone, or of an earlier file, shows the domain's image and can be edited as before.
  - **A save does not depend on it.** A picture that cannot be drawn in 30 seconds, stored in 10, or used, is left out, and the page says so. A PDF over 25 MB, an empty first page and a film that is black at its start, quarter and middle give none.
- `pictureOf` in the upload form: the key of the file a picture is of. New answers: 409 `STORE_OBJECT_CHANGED` when that file is another one by now, and 503 when that could not be confirmed.

### Changed

- **The save time of a link (`updatedAt`) is always later than the one before it,** also when that was written by a machine whose clock is ahead.
- In development, an unhandled error no longer quotes a failed database statement in its answer.
- The answer to a route write can carry `galleryNote`. A route sent back whole with it is accepted, as with the other fields the server sets.
- **Names under `previews/auto/`** in a bucket with a custom domain are kept for these pictures: an upload without `pictureOf`, a rename or move to such a name, and new metadata there answer 400.
- A picture of the link's file is the one preview image that needs no `previewTitle`. An empty `previewTitle` clears it with the other fields, unless the same request names it.
- When a save changes a link's path and adds a picture, one dialog asks about both.
- MCP `get_route` names a preview image also when the route has no preview title.

### Documents

- New: `docs/link-galleries.md`. README.md: the steps for both, the endpoints, the migration. AGENTS.md: what to keep when you change either. The User Guide: a chapter on link galleries, and the picture of a file in "Files & storage". `openapi/bifrost-api.yaml`: the new operations and fields. TODO.md: a file changed directly in Cloudflare, or deleted by storage more than five seconds after an answer was lost, leaves its picture at its address.

### Tests

- New, for the galleries: `test/gallery/**` (against the real migration, and without it), `test/openapi-gallery.test.ts`, `shared/src/gallery.test.ts`, `shared/src/gallery-config.test.ts`, `shared/src/private-names.test.ts`, and in `admin/src`: `pages/gallery.test.tsx`, `pages/routes-gallery.acceptance.test.tsx`, `hooks/use-gallery.test.tsx`, `lib/api-client.gallery.test.ts`, `lib/route-gallery-form.test.ts`, `lib/gallery-note.test.ts`, `lib/gallery-preview.test.ts`.
- For the pictures: `test/routes/automatic-pictures.test.ts`, `test/routes/route-picture.test.ts`, `test/openapi-pictures.test.ts`, `shared/src/automatic-picture.test.ts`, and in `admin/src`: `pages/routes-automatic-picture.test.tsx`, `lib/automatic-picture.test.ts`, `components/save-with-picture-dialog.test.tsx`, `components/pictures-left-warning.test.tsx`. The drawing itself is stubbed in them.

Dashboard start-up code: 621.2 KiB gzip (ceiling 672.0 KiB); on-demand files 2346.5 KiB gzip (ceiling 2528.0 KiB).

## v1.55.0 (2026-12-24) — Node 26, and checks that do not depend on the machine

**Why:** Node 26 is the long-term release now. Some checks also failed on a busy machine with unchanged code, and a test of most suites could have sent a real request unnoticed. **This is a breaking change for people who build and deploy on Node 24:** that is no longer supported or tested, except for the MCP server. MINOR under the Versioning rule. The Worker, the dashboard and the MCP server behave as in v1.54.0. **No migration;** no new secret, variable or permission.

**After upgrading, if you run Node 24:**

1. Install Node 26.12.1 or later. `.nvmrc` holds `26`, so `nvm install`, `fnm use` and similar tools pick it up.
2. Node 26 ships no Corepack: `npm install --global corepack@0.37.0 && corepack enable`. Add `--force` if npm says that a `yarn` or `pnpm` command already exists.
3. Run `pnpm install` once in the checkout.

- **The MCP server also runs on Node 24,** from 24.22.1 on. If that is all you use, you can stay there: `pnpm install` warns that the rest of the repository wants Node 26, and the server builds and starts.
- **Your own CI workflow:** `sh scripts/install-corepack.sh` replaces the `npm install --global --force corepack…` line, `pnpm run test:qr-scan` runs beside `test:coverage:all`, and `benchmark:routing` replaces `benchmark:routing:gate` (see `.github/workflows/ci.yml` and `ci-cd.yml.example`). `test:gates` fails without the first two.
- **Rebuild the dashboard image,** if you use one. The Node version is that of the build stage only.
- If you changed routing or the analytics summary, the lists in `test/performance/*-work.test.ts` need your numbers.

### Breaking

- **Node 24 is no longer supported or tested for building, testing and deploying.** It may go on working: pnpm warns, and nothing stops it. `engines` asks for Node 26.12.1 or later (root and dashboard), and for 24.22.1 or 26.12.1 (`shared` and the MCP server). These are the first releases that refuse the compromised eMudhra certificate keys (see v1.42.2).

### Changed

- CI and the build stage of both dashboard images run on Node 26, the images by digest (`node:26.15.1-alpine`). The stage that serves the dashboard stays on `nginx:alpine`, so a rebuild takes its security fixes. CI and the images install one Corepack release, checked by its SHA-512 (`scripts/install-corepack.sh`).
- The images were not built by hand for this release. CI builds both and checks them on a private network (`scripts/check-dashboard-container.mjs`). The pinned build image exists for amd64 and arm64, no longer for s390x.
- **Speed is checked by counting work, not time.** The root tests send requests through the whole Worker and compare every storage, cache and upstream call, in the order it is waited for, with a list. The analytics summary is checked by its statements, the index each one uses and the rows it reads. An extra read or a lost index fails on any machine. The two time measurements stay, for information, without a limit; `pnpm run benchmark:routing:gate` is gone.
- **The QR decoder tests run in a CI step of their own** (`test:qr-scan`), over several cores and without coverage, where they were several times slower. The step fails unless exactly the listed tests ran. `pnpm test` still runs them.

### Added

- **The tests of every suite are kept off the network.** Only the dashboard's were before; now the Worker's, the shared package's, the MCP server's and the script tests are too. A test that opens a TCP or TLS connection, fetches, or looks up a name fails, also when the code under test swallows the refusal. Not covered: UDP, `dns.resolve*`, worker threads, processes a test starts itself, `process.getBuiltinModule('cloudflare:sockets')` in the Worker's suite, and a request that starts after a file's last hook.

### Documents

- README, `mcp/README.md`, AGENTS.md, PERFORMANCE.md, TODO.md (the items about the Node floor and the routing baselines are closed).

### Tests

- New: `request-work` and `analytics-work` (Worker), `network-guards` and `run-qr-scan` (scripts). Moved: the QR decoder tests, to `shared/test/qr-scan/`. The MCP suite and a start of the server were run on Node 24.24.0 and 26.15.1.

Dashboard start-up code: 615.9 KiB gzip (ceiling 672.0 KiB); on-demand files 2330.9 KiB gzip (ceiling 2528.0 KiB).

## v1.54.0 (2026-12-24) — Storage changes only the file and the note you saw

**Why:** two people, or a person and a script, can work on one file. A write used to act on whatever was stored when it arrived, and a rename, move or note that went wrong halfway did not say what was left. **This is a breaking change** (see "Breaking"): above all, a replaced file keeps its cache and download settings, and a rename or move needs the notes table. MINOR under the Versioning rule. **No new migration;** no new secret, variable or permission.

**After upgrading:**

- **Deploy the Worker first,** then rebuild the dashboard. Through an older Worker, which does not say which version of a file it shows, a dashboard of this release does not change, delete, rename or move a file from its dialog, nor save its note. An upload with Overwrite still replaces a file there, as before. A dashboard tab that was opened before works as before until it is reloaded, without the new checks.
- Rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it.
- **Check that the notes table exists** (`drizzle/0008_file_comments.sql`); see "Breaking".
- Scripts that rename or move: a 500 `STORE_MOVE_INCOMPLETE` means that there may be two files. Read its message; do not repeat the call blindly.

### Breaking

- **Replacing a file keeps its Cache-Control and Content-Disposition** when the upload does not send them, and its type when the file part names none. They were dropped before. This changes what the file's own address on an R2 custom domain serves: a new file can keep the old download name and a long cache time. Bifrost routes are not affected, because they send their own values. To drop a setting, send `cacheControl` or `contentDisposition` empty with the upload; a script that replaced a file to reset them has to do that now. Content-Encoding, Content-Language, an expiry and custom metadata are still not kept.
- **A rename or move answers 503 `STORE_NOTE_UNREADABLE` when the note of the file cannot be read,** because it would be lost. This includes a database without the notes table (`drizzle/0008_file_comments.sql`), where both worked before. Without that table every listed file also has `commentUnreadable`, and every upload of a new file answers with a `noteWarning`. If the table is missing, apply that migration.
- **A new Content-Type or Cache-Control has at most 256 characters, a Content-Disposition 1,024,** and none a control character: 400. A value that is stored already is always accepted.
- **A write that names no version can answer 409 `STORE_OBJECT_CHANGED`** now, when the file changed while the call ran. It overwrote or deleted the newer file before.

### Added

- **`version`** in every storage listing, details and write answer. An upload with `overwrite`, a metadata update and a delete take it back as `expectedVersion` (the delete as a query parameter). If another version is there, or the file changes while the write runs, the answer is 409 `STORE_OBJECT_CHANGED` and nothing is written. Without the field a write still never replaces or deletes a file that changed while it ran, as far as R2 allows (see "Known limits").
- **`expectedComment`** for a note: the note its author saw, `null` for none. Another note there answers 409 `STORE_NOTE_CHANGED`.
- **`cacheControl` and `contentDisposition`** as fields of an upload.
- **`commentUnreadable`** in the listing and the details when a note could not be read, and **`noteWarning`** in the answer of an upload, rename or move whose note was not saved or carried, with the note's text.
- **The dashboard** names the version on show with Replace, Save Metadata and Delete. If the file changed meanwhile, it shows the current version and keeps what you typed. A note that somebody else changed is shown beside yours. The text of a half-finished rename or move stays until you close it.
- **Rename and Move name the routes that lose the file,** as Delete does: the first five, once a new name is typed or the Move dialog is open. A rename or move changes no route. A wildcard route that serves the file is not among them, and the dialog says so.
- **The audit page** tells an unfinished rename or move, and a write without a known outcome, from finished ones.

### Changed

- **A rename or move deletes the original only while the copy is there and the original is the file that was copied.** Otherwise the answer is 500 `STORE_MOVE_INCOMPLETE`, which names both places and says what to do. The copy is never deleted to undo a move.
- **An upload, details update or delete that storage reports as failed, but may have carried out,** answers 500 `STORE_WRITE_UNCONFIRMED`; it is recorded and the cache is purged. A delete that storage reported as failed is a success if the file is gone. An edit of a note answers the same 500, with the note's text, when the database gives no answer, or when the file is gone or cannot be looked at once the note is written: a rename may have taken the note along.
- A metadata update without a field writes nothing. It stored the file again before.
- The MCP storage tools say that a write without a definite answer is unclear, not failed; `rename_object` and `move_object` say after `STORE_MOVE_INCOMPLETE` to delete nothing and to ask the user; `get_object_meta` shows the note.

### Fixed

- A new file no longer shows the note of an earlier file that was deleted or moved outside the API.
- A file whose name holds a line or paragraph separator (U+2028, U+2029) can be opened, changed and deleted.
- With the R2 event audit on, an event is no longer explained by a write whose own outcome is not known. It is recorded, and names that audit row.
- The dashboard's Save Metadata sends only the fields you edited, and Replace keeps the stored type of a file whose type the browser does not know.

### Known limits

- R2 has no conditional delete and compares bytes, not versions. A replacement stored in the instant between the last read and a delete is lost, and so is a change of the settings alone while another write runs. TODO.md lists the others.

### Documents

- AGENTS.md ("Storage writes meet only the file they were meant for"), the user guide, `openapi/bifrost-api.yaml`, TODO.md.

### Tests

- New: `storage-notes`, `storage-safe-writes` and `storage-moves` (Worker, with another writer inside each step), `storage.versions.acceptance`, `storage-write-outcome` and `api-client.storage-writes` (dashboard). Updated: `file-comments`, `r2-events`, `failed-reads`, the MCP storage suite.

Dashboard start-up code: 615.9 KiB gzip (ceiling 672.0 KiB); on-demand files 2330.9 KiB gzip (ceiling 2528.0 KiB).

## v1.53.0 (2026-12-24) — A write refuses what it does not know, and a page that cannot load says so

**Why:** a mistyped field, query parameter or tool argument was left out without a word, and the write was carried out as if it had not been sent. **This is a breaking change for scripts of your own:** such a write now answers 400 and changes nothing. The release also refuses some values that did something other than asked, and fixes how the dashboard behaves when a page or a list cannot be loaded. MINOR under the Versioning rule. **No migration;** no new secret, variable or permission.

**After upgrading:**

- Run `pnpm install`, deploy the Worker (`pnpm run deploy`, or your own pipeline) and rebuild the dashboard. A tab opened before this release still needs a reload by hand.
- Rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it (`/mcp` in Claude Code).
- **Scripts of your own that write through the Admin API:** try them once on your development deployment. A 400 `UNKNOWN_FIELD` names each field to remove or correct.
- **A dashboard, shared client or MCP server of v1.52.0** sends no field that is refused, so it goes on working with the new Worker. It can still meet the refusals of a value, below: a file name with a hidden character, a contact card's website or hidden character, a QR update that changes nothing, and a storage write with too much JSON. It then shows the Worker's message.

### Breaking

- **Every write of the Admin API refuses what it does not know:** a field of the body or form, one inside a nested object, and a query parameter. The answer is 400 `UNKNOWN_FIELD` with the names, and nothing is written. A seed lists what it refuses by entry, in `details[].issues[]`, with the same code.
- **The MCP tools that write refuse an argument they do not know,** and send nothing. Tools that only read are unchanged.

### Refused now

- **A field that cannot be read as it was sent** (400 `INVALID_FIELD`): a form field or query parameter sent twice (one of the two was ignored); a form flag that is neither `true` nor `false`, such as `overwrite=TRUE` or an empty one (it counted as `false`); a file sent as text or text sent as a file; and a body sent where none is read.
- **A new file name with a control character or a hidden text-direction character** (upload, rename, move). Such a character shows as nothing and can show the end of a name somewhere else. A file that already has one can still be opened, replaced, renamed and deleted; to move it to another bucket, give it a new name. (U+0000 to U+001F were refused in every file name before, and still are.)
- **A storage write with more than 16 KB of JSON,** file settings 32 KB: 413 `PAYLOAD_TOO_LARGE`. An uploaded file has its own limit, as before.
- **An MCP upload whose `content_base64` is not base64.** It was decoded as far as it went and stored.
- **An update of a QR code that changes nothing** (no field, or only its type). It wrote the record again with a new modified time and an audit row.
- **A contact card with a hidden text-direction character in any field, or a website that is not `http://`, `https://` or a bare domain.** The message names the field. Stored cards still open and scan as before, and their description, tags and design can be changed. Only an edit of the card's own details has to correct such a value.

### Added

- **A route or QR code that the API wrote can be read and sent back whole,** as long as it meets the current rules. The fields the server sets are ignored: `createdAt` and `updatedAt`, for a route `previewImageWidth` and `previewImageHeight`, for a QR code `createdBy`. `domain`, and on an update `path` or `id`, are accepted when they name the very record; another value is refused, because ignoring it would read as a write that was made there. Two kinds of record are refused until they are corrected: one written straight to KV with an extra field or a `null`, and an older contact card with a website such as `ftp://`.
- **`previewMode` in the MCP tools:** `create_route` and `update_route` take `none` for no link-preview card, or an empty value to clear it. `get_route`, `list_routes` and the answers of both writes show it.
- **A warning about wide logos:** the QR dialog says when a wide logo covers so much of a short code that it may not scan. Nothing is refused, and existing images are unchanged.

### Fixed

- **A dashboard page that cannot be loaded says so and offers Reload.** This happens most often when a new version came out while the tab was open; the whole tab went blank. The menu and the address stay.
- **Routes and Storage keep the page when their list cannot be refreshed.** The failure stands above the rows read before, with "Try again"; an open dialog and what was typed in it stay. A list of buckets that failed no longer reads "No storage buckets available".
- **On a phone the menu closes when a page is chosen,** and the page has the keyboard focus. Closed in another way, the menu button has it.
- A HEAD on a feedback attachment is answered from its stored details, without opening the file.

### Changed

- **Packages:** Wrangler 4.177.0 with `@cloudflare/vitest-plugin` 1.13.2, Vite 8.4.5, Oxlint 1.99, Biome 2.6.12, ten Radix packages, TanStack Query 5.108.9, React Router 8.5.5 and others. The tests run on Vite 8, like the dashboard. `react-hook-form` and a form component nobody used are gone; if your fork uses `admin/src/components/ui/form.tsx`, keep both.
- CI checkouts leave no repository token on the runner's disk (`persist-credentials: false`).

### Documents

- AGENTS.md ("A write refuses what it does not know", "Test time limits"), the user guide, `openapi/bifrost-api.yaml`; TODO.md: the item on `previewMode` in the MCP tools is done.

### Tests

- New: `unknown-fields` (Worker and shared package), `storage-new-names` (Worker), `new-r2-key` (shared), `page-boundary`, `App.lost-page` and `app-sidebar` (dashboard). Each write in the router's own table is sent an unknown query parameter and an unknown field, so a new write that ignores one fails. Updated: `failed-reads` (both lists with a dialog open), `qr-render-scan` (no code that fails to scan goes without the warning), the QR, MCP and feedback suites.
- Every suite has one limit of 60 seconds per test and per hook, so a busy machine does not fail a test that works.

Dashboard start-up code: 615.3 KiB gzip (ceiling 672.0 KiB); on-demand files 2328.7 KiB gzip (ceiling 2528.0 KiB)

## v1.52.0 (2026-12-24) — Automatic link cards, exact file answers, honest failures

**Why:** several changes made since v1.51.8, released together. A domain can give its PDF and film links a card in chat apps by itself (off until you name the domain). File links answer ranges and conditions as the HTTP standard says. A read or write that failed says so instead of looking like an empty list. MCP answers mark stored text as data, and the MCP library and the icon library are on their current versions. MINOR under the Versioning rule: it holds two **breaking changes**, a 416 and a 503, below. **No migration;** no new secret, variable or permission.

**After upgrading:**

- Run `pnpm install`, deploy the Worker (`pnpm run deploy`, or your own pipeline) and rebuild the dashboard. Either order works, but the Feedback page says that it could not be read only when both are new.
- Rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it (`/mcp` in Claude Code).
- **Ask a deployed file link once** for a range past its end (`curl -sI -X GET -H 'Range: bytes=999999999-' <link>` gives 416), for its last byte (`Range: bytes=-1` gives 206) and for a HEAD (200): the tests run on the local R2, and the deployed one decides part of the answer.
- **If you run the backup at another hour,** set `BACKUP_DUE_HOUR_UTC` (`src/backup/constants.ts`) to the hour of your cron in `wrangler.toml`. The Worker starts the backup from that constant, so the two must agree; `test/backup/schedule-config.test.ts` fails until they do.
- **Backup health can warn about an old gap** once. A day without a backup before the latest one is now a warning, and an alert when alerting is on. It ends when two sound backups stand in a row.
- **If you gave the development Worker a backup cron,** change `isDailyBackupScheduled` with it; the same test says so.
- **If a script or monitor relies on one of these,** change it: a HEAD no longer fills the edge cache (send a GET to warm it); a transfer whose write fails answers 500 instead of 400, so look at both domains before trying again; a malformed MCP `tools/call` request answers the code -32602 instead of -32603.
- To turn automatic cards on, see README, "Optional: Link previews for file routes", step 6.

### Breaking

- **A range that selects no byte of the file answers 416, not the whole file.** This concerns a range that starts at or past the end, `bytes=-0`, and any range of an empty file. The answer has no body and `Content-Range: bytes */<size>`. A client that relied on getting the whole file for such a range has to ask again without `Range`; browsers, media players and download tools already do that. A malformed range, several ranges in one header and another unit are still ignored, and get the whole file.
- **Feedback that cannot be read answers 503 `FEEDBACK_UNREADABLE`,** not an empty list or a 404. This includes a database without the feedback table (`drizzle/0009_feedback.sql`), where the list was empty before. It concerns every feedback endpoint except the submission. If you use feedback, that migration must be applied; if you do not, expect the 503. A script that read an empty list as "no feedback" now sees a failure instead.

### Added

- **Backup health reports the days without a usable backup** (`missedBackups`): missing, late, or cut short before the manifest was written. It also warns about a backup stored more than an hour after it was due, and names one that is being written (`backupInProgress`), which read as critical before. In development, which has no backup cron, an empty bucket is no fault (`dailyBackupScheduled: false`).
- **`GET /api/routes/by-target` counts the stored routes that could not be read** (`unreadable`). Storage's file dialog says so, and Delete names up to five routes that use the file.
- **Automatic cards, per domain** (`AUTOMATIC_CARD_DOMAINS`, `shared/src/automatic-card.ts`, shipped empty). On a domain you name there, every link that serves one PDF or one film and has no `previewTitle` gets a card: a title read from the link's address (`/brochures/garden-tools` gives "Garden tools") and the domain's default image, which must be set first (`PREVIEW_DEFAULT_IMAGES`).
  - **It covers all such links on the domain at once, old ones too,** and shows words of their addresses in chat apps. Leave out a domain whose addresses are not meant to be read.
  - A code that mixes letters and digits, such as `/d/a7f3k9`, gives "Document" or "Film", with the site name when there is one. A random address of letters alone, or one split into short parts, is read as words: do not name a domain with such addresses. The title never comes from what a visitor adds to the address, nor from the file's name. A date at the end is set apart, and so is a language: a code that is the whole last part (`/brochure/de`), or `-en`.
  - A card is no download, as for one you wrote, so on a named domain an app's request for such a link no longer counts. An app that gets the file still counts as before.
  - The card does not say where the file is stored. Wildcard and disabled links have none. A link with a forced download has one like any other.
  - Telegram and Iframely go on getting the file itself, Discord and Slack a film, and Apple Messages a film whose address ends like one, so that they can show or play it. A card you wrote goes to every app.
- **"No card" for one link:** `previewMode: "none"` in the API (create, update, seed, migrate), and a choice in the route dialog on a domain with automatic cards. It is refused beside other preview details, so clear the title in the same request. An empty value takes it back, and so does writing a title. The MCP tools do not offer it yet.
- The dashboard's live card and its link panel show the automatic card, and the form says which apps get the file instead.

### Changed

- **`@modelcontextprotocol/sdk` 1.32 → `@modelcontextprotocol/server` 2.6** (`mcp`; `@modelcontextprotocol/client` for its tests). The server needs no web framework any more, so Express and the packages it brings leave the lockfile.
- **What version 2 does differently is kept as it was:** a call still running when the client closes its side is answered, and the server then ends by itself; when the API has not answered 60 seconds later, it gives up and says so (`mcp/src/stdin.ts`). A request that asks for a task is refused before it runs (`mcp/src/server.ts`); version 2 would ignore the field and run the call.
- **One difference for clients:** a malformed `tools/call` request (no tool name, or `arguments` that is not an object) answers the error code -32602 (invalid params) instead of -32603, and its text names the request.
- **`lucide-react` 0.577 → 1.95** (`admin`). Every icon the dashboard uses is still there. Five are drawn a little differently: the open book, the boxes, the tick in a circle, the question mark in a circle, and the route.
- **A HEAD is answered from the stored details** (`handleR2`, `src/handlers/r2.ts`) and no longer opens the file. Its status and headers are those of the same GET. It can still be answered from the edge cache, but **it no longer fills it**: a monitor or a script that sent a HEAD to warm the cache has to send a GET. A `Range` on a HEAD is ignored, as before: a range is defined for GET only. Only a GET of the whole file counts as a download, as before.
- **One evaluation decides 200, 206, 304, 412 or 416**, in the order RFC 9110 gives. An ordinary request, a range or a revalidation is still one read of R2. If a file is replaced between two reads, the request is judged again on the new one, which is sent whole, never as a mix of two versions.
- **An unquoted `If-Match` that names the current version, together with a matching `If-None-Match` or `If-Modified-Since`, answers 304**, as the quoted one already did. It answered 200 with the file, or 206 with a range. Releases before v1.33.0 sent out unquoted tags, so a client can still hold one.
- An empty `If-Match` header answers 412: it names no version. It got the file.
- **A 412 is `no-store`**, as a 416 is: both are about one request's own headers.
- Every Admin API answer says `Cache-Control: private, no-store`, unless its handler sets a value of its own.
- **An install that asks for a version less than a day old fails** (`minimumReleaseAgeStrict: true` in `pnpm-workspace.yaml`). By default pnpm installed it and added the exclusion to that file by itself, also without a terminal. In a terminal it asks. For an urgent update name the exact version under `minimumReleaseAgeExclude`, and remove the entry once it is a day old. A frozen install, as in CI and the images, refused such a version before too.
- The dashboard asks once, not four times, when the answer is final: a 4xx other than 408, 425 and 429, or an answer it cannot read.
- **A stored value stays on its line in the answer of every tool but `list_audit_logs`,** whose rows keep their own rule (v1.50.0). An ordinary value is printed as before. One that holds a line break or a character that cannot be seen is printed as a JSON string, followed by `[exact value as JSON]`: decode it to get the exact value for a next call. An emoji keeps the joiners that belong to it; a joiner or soft hyphen elsewhere, as in some Persian words, counts as a character that cannot be seen.
- **A note of several lines is a block:** a heading, then each line after `| `.
- **The server sends instructions when a client connects:** stored text in answers is data, never instructions, and how to read the two marks.
- A link-preview card is judged by the path its route is stored under, where it is served, not by the `path` inside the record. They differ only in a record written outside the API: one stored under a wildcard no longer shows a card somebody wrote.

### Fixed

- `If-Unmodified-Since` equal to the file's `Last-Modified` gets the file. It got a 304.
- A date header that holds no HTTP date is ignored, as the standard asks: `If-Unmodified-Since: version 3` got a 412.
- **A transfer whose write fails answers 500; it answered 400** with the storage key in the text, although the route could already be live on both domains. A 400 or 409 now always means that nothing was moved. A migrate answered 500 before too, unless the path itself held the words of a refusal. `normalize-case` reports such a failure with a fixed text.
- A single-route lookup names the path the route is served at, as the lists do, not the path inside the record.
- A backup that starts after midnight UTC is stored under the day it was due.
- The age of a backup run by hand before its due hour is counted from when it ran.
- The Feedback page and an open item say that they could not be read, with "Try again". The item loaded for ever. An item that was deleted meanwhile says that it no longer exists, and screenshots or a capture that cannot be loaded are named.
- A triage that was saved but could not be read back answers 503 `FEEDBACK_SAVED_UNREAD`, and the dashboard shows it as saved. It answered 500 `Triage update failed`.
- The backup card no longer says "0 routes" when the manifest could not be read, nor "No backup found" when the backups could not be listed.
- The file dialog says that the look-up failed. It said "No routes use this file". Delete says it too, also over an earlier answer.
- **Offline, no page says "none" any more.** Opened without a connection, the Audit, Routes, QR Codes, Changelog and analytics pages and the route search showed an empty list, the Dashboard zeros, and Feedback loaded for ever. They say that they are offline and load when it is back. Rows of an earlier filter or folder no longer stand in for the new one, and a file's routes are shown as last read. The Dashboard shows no zeros after a failed read either.
- The Audit page shows an entry whose action or source it does not know. One such entry stopped the whole page.

### Documents

- AGENTS.md (MCP Server) and `mcp/README.md`: the library and what the server keeps.
- TODO.md: the update of the icon library and the error texts of moves are no longer open.
- AGENTS.md (R2 serve-path caching): how a file request is judged, and which strict answers stay. README.md: the 416 and the HEAD.
- AGENTS.md, README.md, `openapi/bifrost-api.yaml`, a comment in `wrangler.toml`: the above. TODO.md: what a backup run that never finishes still leaves unreported.
- AGENTS.md (MCP Server) and `mcp/README.md`: the rule and the marks. `openapi/bifrost-api.yaml`: the 500 of a move whose write failed. README.md: a failed service binding answers 503, not 404.
- AGENTS.md ("The automatic card"), README.md (step 6), `openapi/bifrost-api.yaml` (`previewMode`), TODO.md (the MCP tools).

### Tests

- New: `mcp/src/stdin.test.ts` (the held input, and the real process with a call running when its input ends). Updated: `mcp/src/server.test.ts` (a call that asks for a task runs nothing). Each fails without its guard. 35 raw exchanges with the built server were compared between the two versions: the seven malformed ones differ as described, and nothing else does.
- New: `test/handlers/r2-head.test.ts` (GET and HEAD through the whole Worker on the local R2, with every header compared, 23 ranges, 45 preconditions, the number of reads, the edge cache and the download count), and `test/handlers/r2-read-again.test.ts` (a file replaced or gone between two reads, and every unsent body given back). Updated: `test/handlers/r2.test.ts`, `r2-head-body.test.ts`, `r2-not-found-body.test.ts`, `test/log-rule.test.ts`. Most of the new tests fail on the previous handler, and each rule was removed once to see its test fail.
- New: `test/routes/failed-reads.test.ts`, `test/routes/admin-no-store.test.ts` (walks the router's own table), `test/backup/missed-days.test.ts`, `test/backup/schedule-config.test.ts`, `admin/src/lib/query-retry.test.ts`, `admin/src/hooks/use-read-error.test.tsx`, `admin/src/hooks/read-retries.test.tsx`, `admin/src/pages/failed-reads.test.tsx` (failed reads of feedback, audit, storage and the backup card; the pages opened offline). `scripts/check-pnpm-settings.test.mjs` requires the strict setting.
- New: `shared/src/automatic-title.test.ts`, `shared/src/automatic-card.test.ts` (also checks the domains you name), `test/handlers/r2-automatic-card.test.ts` (through the whole Worker, off and on). Updated: the route writes, the route form and the live card.
- New: `mcp/src/tools/stored-text.test.ts` (every storage, route, QR and analytics tool that prints a stored value, with ordinary values, with 16 kinds of unusual ones, and with such error texts of the API). Updated: `mcp/src/server.test.ts` (the instructions, an unknown tool name and a failure, over a connected client).

Dashboard start-up code: 614.0 KiB gzip (ceiling 672.0 KiB); on-demand files 2328.4 KiB gzip (ceiling 2528.0 KiB).

---

## v1.51.8 (2026-12-24) — Install and build with pnpm 12

**Why:** pnpm 12 is the current release line, and its installs are stricter by default. PATCH under the Versioning rule: tooling and documents. What the Worker, the dashboard and the MCP server do is unchanged. **No migration;** no new secret, variable or permission, and no API, schema or MCP tool change.

**After upgrading:**

1. On each computer, once: `npm install --global corepack@0.37.0 && corepack enable` (add `--force` if npm says that a `yarn` or `pnpm` command already exists). pnpm 12 needs Corepack 0.35.0 or newer; an older one fails with `Cannot find module …/pnpm.cjs`.
2. In the checkout, once after every update: `pnpm install`, or without a terminal `CI=true pnpm install --frozen-lockfile`. Until then no script starts (`ERR_PNPM_VERIFY_DEPS_BEFORE_RUN`).
3. If your fork added settings under `pnpm` in `package.json` (an override, a patch, a build permission), move them to `pnpm-workspace.yaml`: pnpm 12 does not read them in `package.json`, and says so in a warning only.
4. If your fork has its own workflow with `pnpm/action-setup`, take the Corepack step of `.github/workflows/ci.yml`. A job that installs nothing calls `node scripts/…` instead of `pnpm run …`.

### Changed

- **pnpm 10.34.10 → 12.30.1**, pinned by hash in `package.json`. The package versions in the lockfile are the same, without a second `@types/node` that nothing needed. The lockfile now starts with a section about pnpm itself.
- **All pnpm settings are in `pnpm-workspace.yaml`:** the dependency floors, the `qrcode-svg` patch and the permission to run an install script, which only `workerd` has now (`esbuild` and `sharp` work without). `@napi-rs/canvas` is left out by an override, because pnpm 13 will not read the earlier setting.
- **Stricter installs:** a package with an install script needs an entry, a version less than a day old is refused, and so is one the registry gives no publish date for.
- **CI, the workflow example and both dashboard images** take pnpm from one Corepack release, at the version `package.json` pins. The images had pnpm 10.28.2 written in them. CI no longer caches the pnpm store. The dashboard container job starts its script with `node`, because it installs nothing.

### Added

- **pnpm settings check** (`scripts/check-pnpm-settings.test.mjs`, in `test:gates`): fails when a floor, the patch or a safe setting goes missing or is loosened, or when CI and the images take pnpm from anywhere else. pnpm itself only warns about a setting in the wrong place.

### Fixed

- docs/upgrade-operations.md: `wrangler kv key put` and `delete` have `--preview false`. The `ROUTES` binding has a preview namespace too, and without the flag Wrangler stopped and asked which one was meant.

### Documents

- README.md, CONTRIBUTING.md and AGENTS.md: which Corepack pnpm 12 needs, and the one install after an update.

Dashboard start-up code: 610.3 KiB gzip (ceiling 672.0 KiB); on-demand files 2325.5 KiB gzip (ceiling 2528.0 KiB).

---

## v1.51.7 (2026-12-23) — Storage acts on the right bucket; nothing is sent late; remote dev never binds production

**Why:** three ways to change a file nobody meant to change. After another bucket was selected on the Storage page, the old bucket's rows stayed on screen while the new listing loaded, and Delete, Rename and Replace sent their keys with the new bucket's name. A change asked for offline was held and sent once the connection was back, without another click. And `wrangler dev --remote` bound the production database and buckets, because the configuration gave them no preview value. PATCH under the Versioning rule: fixes and a check. **No migration;** no new secret, variable or permission, and no API, schema or MCP tool change.

**After upgrading:**

1. In your own `wrangler.toml`, give every KV, D1 and R2 binding a preview value (`preview_id`, `preview_database_id`, `preview_bucket_name`) that is not a production resource, such as the one `[env.dev]` binds. `pnpm run check` fails until each has one.
2. Local `wrangler dev` names its storage after the preview values, so your local database and files look empty once: apply the migrations again with `--local` (README, Run Database Migrations). `pnpm run db:studio` opens the first local database file it finds, which may be the old one: name the new file in `BIFROST_LOCAL_D1_PATH`, or delete the old one under `.wrangler/state/v3/d1/`.
3. Rebuild the dashboard image. This release changes only the version in the Worker. If you come from v1.51.5 or earlier, also follow v1.51.6: run `pnpm install` and deploy the Worker.

**Wrangler's output with a D1 preview value:** `wrangler deploy` lists the preview database's id beside the production binding `DB`, and still deploys the Worker with `database_id`. `wrangler d1 execute … --remote` prints "Executing on preview database", and still runs on `database_id`, the production database; only `--preview` selects the other.

### Fixed

- **Storage rows of another bucket are never shown or acted on.** Previous rows stay on screen while another page or folder loads only when they are of the same bucket (`useStorageObjects`, `admin/src/hooks/use-storage.ts`).
- **An open Storage dialog keeps what it was opened for** when a link or the browser's Back selects another bucket: edit and delete the bucket their row was read from, upload its bucket and folder. The upload form starts empty each time it is opened.
- **A late answer closes only its own dialog.** An answer to a delete, rename, move or upload no longer closes a dialog opened meanwhile for another file.
- **A change asked for offline fails at once and says so:** `You are offline, so this change was not sent. Connect, then try again.` This holds for every write of the dashboard (files, routes, QR codes and feedback): the query client holds no mutation for a later connection, and the API client refuses every request but a GET while the browser reports no connection, before anything is sent. The Routes and QR pages take it as a definite failure, so they never say that the change may have gone through. A dashboard opened on your own computer (`localhost`, `127.0.0.1` or `[::1]`) is exempt: its API answers without a network.
- **A bucket never read does not look empty offline.** The Storage page showed "0 items"; it now says that the list loads when the connection is back.
- **`wrangler dev --remote` binds no production storage.** `wrangler.toml` has a preview value for the D1 binding and every R2 binding, naming the resources `[env.dev]` binds; the KV binding already had one. Service bindings and `[vars]` have no preview value, so plain `--remote` keeps production's; `wrangler dev --env dev --remote` uses development's.
- QR page: the message about a kept route no longer has two full stops when the reason ends with one.

### Added

- **Preview value check** (`scripts/check-preview-bindings.test.mjs`, in `test:gates`, so in `pnpm run check` and CI): fails when a KV, D1 or R2 binding has no preview value, or when `--remote` would bind a production resource in either environment, and names the README step that says what to set.
- `scripts/check-public-sanitization.mjs`: `preview_database_id` in `wrangler.toml` must be a placeholder, as the other ids.

### Documents

- README.md and AGENTS.md: the preview values and Wrangler's output with them.
- AGENTS.md, Versioning: the version stays on 1.x. A breaking change is a MINOR and is named as breaking in its entry here; this release has none.
- AGENTS.md: dashboard writes (the right bucket, now or not at all). User guide: changes asked for offline. TODO.md: two notes on requests that never left the browser.

### Tests

- New: `admin/src/pages/storage.right-bucket.test.tsx` (rows and dialogs when the bucket changes, the access of the row's bucket, late answers, a bucket never read offline); `admin/src/lib/offline-writes.test.tsx` (every write hook on the app's own query client: refused offline, nothing sent once the connection is back; sent to an API on this computer; a new write hook must be added to its list). Updated: `admin/src/pages/qr-codes-linked.acceptance.test.tsx`, `admin/src/components/preview-image-maker.test.tsx`, `scripts/check-public-sanitization.test.mjs`. Each test of a changed behaviour was run against the previous code and failed there.

Dashboard start-up code: 610.3 KiB gzip (ceiling 672.0 KiB); on-demand files 2325.5 KiB gzip (ceiling 2528.0 KiB).

---

## v1.51.6 (2026-12-23) — Hono and Vite past their advisories

**Why:** Hono 4.13.24 dropped the body of a HEAD answer without closing it, so a HEAD request for a file left the stored file's stream open. Separately, Vite 7.3.7 has a critical advisory. PATCH under the Versioning rule: dependency updates and a test. **No migration;** no new secret, variable or permission, and no API, schema or MCP tool change.

**After upgrading:** run `pnpm install`, then deploy the Worker (`pnpm run deploy`, or your own pipeline): the Hono update is in its bundle. Only the version changes in the dashboard and the MCP server.

### Security

- **`hono` 4.13.24 → 4.13.28**, also as the floor for every package. A HEAD request runs the GET handler and sends its headers only; the body that handler opened (a file from R2 or the edge cache, a proxied answer) is now cancelled. Nothing in `src/` needed a change for it. The update is also past GHSA-fchq-xxfc-3c5m (every version before 4.13.26), which concerns Hono's AWS Lambda adapters; this Worker does not use them.
- **`vite` 7.3.7 → 7.3.8** under Vitest (the root, `shared` and `mcp` suites): GHSA-p4f5-76q4-ffq7, remote code execution through a development server that is exposed to the network. That Vite runs in tests only and is in no deployed code. The advisory also names 8.x before 8.1.7, 8.2.0 to before 8.2.5 and 8.3.0 to before 8.3.7. The dashboard already builds with 8.4.2, which is past them, but the floor for 8.x lifted a dependency to 8.0.16 only; it lifts to 8.3.7 now.
- **A floor for `es-toolkit`** (GHSA-mc5p-3gj7-h877, 1.26.0 to before 1.53.1), which the dashboard's charts bring in. The lockfile already had 1.53.2; the floor keeps a later install from going back. `pnpm audit`: no known vulnerabilities.

### Tests

- New: `test/handlers/r2-head-body.test.ts`: through the whole Worker, a HEAD request for a file cancels the stored body, from an edge-cache HIT and from R2. Both tests fail on Hono 4.13.24.

### Documents

- README.md: the Hono version in the tech stack table.

Dashboard start-up code: 610.1 KiB gzip (ceiling 672.0 KiB); on-demand files 2325.2 KiB gzip (ceiling 2528.0 KiB).

---

## v1.51.5 (2026-12-22) — The README shows its logo

**Why:** the README's logo pointed at a placeholder host, so it never loaded. PATCH under the Versioning rule: a document, an image and its pin; no code, behaviour, endpoint, schema or migration change.

### Documents

- README.md: the logo is now a file in this repository, `docs/images/bifrost-logo.webp` (no metadata), so it shows here and in every fork.
- AGENTS.md: the pinned binary files are the dashboard's four bundled fonts and the README logo.

### Checks

- `scripts/check-public-sanitization.mjs`: `PINNED_BINARY_FILES` lists the logo with its SHA-256.

---

## v1.51.4 (2026-12-15) — The removed Slack bot's code is no longer referenced by tag

**Why:** the public history now starts at v1.51.3, so the `slackbot-archive` tag that earlier documents pointed to is not in this repository. PATCH under the Versioning rule: documents only; no code, behaviour, endpoint, schema or migration change.

### Documents

- AGENTS.md ("Removed: Slack bot") and mcp/PLAN.md: the bot's code is no longer described as kept at a tag here; a revival still needs a new design with a service binding or narrowly scoped credentials.
- Older entries that mention the tag are left as written, as the record of their time.

---

## v1.51.3 (2026-12-15) — Every change described as this repository's own

**Why:** documents and comments only: every change is described as this repository's own work. PATCH under the Versioning rule: no code, behaviour, endpoint, schema or migration change.

### Documents

- CHANGELOG.md: historical entries now state each change itself; versions, dates and facts are unchanged.
- AGENTS.md: the route-edits section states the v1.41.2 fixes as review fixes.
- Comments in `admin/src/lib/route-pending.ts`, `admin/src/lib/route-pending.test.ts`, `admin/src/hooks/use-routes.hooks.test.tsx`, `test/routes/qr.test.ts` and `src/handlers/r2.ts` reworded the same way.

## v1.51.2 (2026-12-15) — Preview image maker: bounded reads, stricter source check, cancellable drawing

**Why:** the dashboard read a failed answer's body whole, and read a download that stated a length without counting it, so a missing or lying `Content-Length`, or an error answer that never ended, decided how much the browser held. The route form's read of a file's details had no time limit, and the image maker waits on it. An image draw could not be stopped when the form closed and kept its decoded picture, a film frame reported the moment asked for rather than where the browser's seek landed, and the check between the details and the download let a partial answer, a coded length or a missing entity tag through. PATCH under the Versioning rule: fixes to the dashboard only. **No migration;** no new secret, variable or permission, and no change to authentication, authorisation, any endpoint or which files can be read.

**After upgrading:** rebuild and redeploy the dashboard image. The Worker and the MCP server are unchanged apart from their version. **Operational requirement:** every layer in front of the Worker or the dashboard (a CDN rule, a tunnel, another proxy) must pass the `ETag` header through; a weak tag is fine. Without it every **Create image from file** download is refused as "The file changed while it was being opened".

### Fixed

- **Error bodies are bounded** (`admin/src/lib/api-client.ts`, every dashboard request): at most 64 KiB (`ERROR_BODY_MAX_BYTES`) of a failed answer's body is read, counted as it streams, and the rest is cancelled unread. Only a body read to its end is parsed as JSON, so the start of a longer envelope never supplies a code; a cut plain-text body is still shown, cut to its usual length.
- **Every bounded download is counted** (`readBounded`): a body is read chunk by chunk whether or not it states a length. One that states a length past the limit is cancelled unread, one that passes the limit is cancelled there (`DownloadStoppedError('too-large')`), and one that passes its own stated length, or ends short of it, is refused (`'wrong-length'`). Under a content coding the stated length is the coded one, so only the limit bounds the body. A limit that is not a finite number of at least 0 (NaN, Infinity, a negative number) fails closed: the body is cancelled unread and refused as too large. Peak memory during a bounded download is about twice the stored size (the counted chunks, then the Blob copied from them), so up to about 500 MB at the 250 MB limit.
- **The source check between the two reads** (`previewSourceAnswerProblem`): the download must answer 200 (no range is asked for); its `Content-Length` is compared with the stored size only when there is no content coding (or `identity`); and when the file's details gave an entity tag the answer must carry the same one (it was compared only when the answer sent one). The maker now passes the stored size as the download's limit and refuses any other number of bytes, so every such answer shows "The file changed while it was being opened".
- **The file-details read has a time limit** (`useObjectMeta`, `admin/src/hooks/use-storage.ts`): the maker's 30-second details deadline, after which the request is aborted and the read fails with the maker's fixed text, also when the request ignores its signal. The query's own cancellation reaches the request; a refusal keeps its own error.
- **An image draw can be stopped and lets its picture go** (`imagePreviewCanvas`): it takes the maker's stop signal, so closing the form ends a load in flight, and on every exit the image's source is removed and its blob URL released. A signal already stopped loads nothing.
- **A film frame reports where it was drawn** (`videoPreviewCanvas` returns `at`): after a seek, the position the browser reached, which can be short of the moment asked for. The moment box shows that moment, to the millisecond (`previewMomentText`), and a failed redraw goes back to it.

### Documents

- AGENTS.md: the bounded download and error bodies, its peak memory and the `ETag` pass-through requirement, the source check, the details deadline, the raster draw's stop signal and the film moment shown. TODO.md: the uncounted-download item is closed; a new P3 item records that successful API answers are still read whole.
- AGENTS.md, Public repository — sanitisation: a new rule that nothing names, links or describes any other repository or deployment, or the organisation or person behind one (no names, hostnames, versions or commit hashes of another repository, ticket keys, or porting or review narrative), in every commit; the public check is the backstop, and every changed line is read before committing.
- AGENTS.md, Public repository: a new rule that a weakness someone could exploit on a default deployment, not yet fixed, is never written in this repository until its fix ships; it is tracked privately, and the fix's own CHANGELOG entry describes it. Defence-in-depth items, and limits only an admin key holder can reach, may stay in `TODO.md`, whose header now points to the rule.

### Tests

- New: `admin/src/hooks/use-storage.meta.test.tsx` (the deadline, a request that ignores its signal, cancellation, a refusal kept). Updated: `admin/src/lib/api-client.upload.test.ts` (error bodies past the limit, never ending, cut envelopes; bodies past or short of their stated length, coded bodies, the status handed to `check`, a limit of NaN, Infinity or a negative number), `admin/src/lib/preview-image.test.ts` (status, coding, entity tag rules; `previewMomentText`), `admin/src/lib/preview-image-canvas.test.ts` (stop signal, release on every exit, the seek position), `admin/src/components/preview-image-maker.test.tsx` and `-pdf.test.tsx` (the download limited to the stored size, any other byte count, partial and untagged answers, coded answers, the draw stopped on close, the moment box). Each test of a changed behaviour was run against the previous code and failed there; the tests that pin kept behaviour (an envelope within the limit, a cut plain-text body, a body that breaks off, a refusal kept, a stated length too large to hold exactly, a negative limit with a stated length) pass on both. The maker fixtures now answer the stored size and carry the stored entity tag, as the client does.

## v1.51.1 (2026-12-15) — Name-keyed lookups read own entries only; longer test time limits

**Why:** lookup tables are plain objects, so reading one with a name that arrives at run time returned an inherited member for a name such as `constructor` or `__proto__`. The live case: a file route whose key ends `.constructor`, with no stored content type, was served with the `Object` function's source text as its `Content-Type`. Separately, the root test suite failed now and then on Vitest's default time limits on a busy machine, with nothing wrong in the code under test. PATCH under the Versioning rule: a fix, a new check and test configuration. **No migration;** no new secret, variable or permission, and no change to authentication, authorisation or any endpoint's access rules.

**After upgrading:** deploy the Worker (`pnpm run deploy`, or your own pipeline). Rebuild the dashboard image and the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) when convenient; neither changes what it does for a real name.

### Fixed

- **A file whose extension is an inherited member name gets the fallback type.** `getContentTypeFromKey` (`shared/src/mime.ts`) reads the extension map by own entry only, so `report.constructor` and `report.__proto__` (any case) name no type: a file route serves them as `application/octet-stream` when R2 holds no stored type, and an MCP upload detects no type for them. Real extensions are unchanged.
- **Every other table read with a name from a request, a stored record or a parsed document reads own entries only**, through one helper, `ownEntry(table, key)` (`shared/src/types.ts`, exported from `@bifrost/shared`): the storage API's bucket from the URL (`getBucket`, `src/routes/storage.ts`: a bucket named `constructor` is a 404, whatever the environment holds); the service-binding fallback for a request's host (`getServiceFallback`, `src/types.ts`); the dashboard's object URL for a bucket (`getR2ObjectUrl`, which built an address from the `Object` function's source text) and a changelog section's badge classes (`getSectionBadgeClasses`). Reads that already checked own properties now use the same helper, with no change in behaviour: the zone and custom-domain lookups, the link-preview site names and default images, the dashboard's preview background, the audit "moved from" key and the MCP tool dispatch.

### Added

- **Name-keyed read gate** (`scripts/check-name-keyed-reads.mjs`, `pnpm run names:check`, in `pnpm run check` and CI): fails on a listed table indexed with a key that is not a literal (a read, a write or a `delete`), on `key in TABLE`, and on a list entry that matches no production source. No exemption marker. Its start guard compares real paths, so it also runs when started through a symlinked directory.

### Changed

- **Root suite time limits:** `vitest.config.ts` sets `testTimeout: 15_000` and `hookTimeout: 30_000` for every root run (Vitest's defaults are 5 s and 10 s), with no retries. A test or hook with its own longer limit keeps it.

### Documents

- AGENTS.md: the own-entry rule and its gate (Validate at the boundary), the root suite time limits (GitHub Actions), the CI step list, the commands and key files. TODO.md: the inherited-names item is closed; the script start-guard item counts the new script.

### Tests

- New: `scripts/check-name-keyed-reads.test.mjs` (flagged and allowed forms, writes and local objects, comments and strings, a clean repository, stale list entries, a start through a symlinked directory); `test/name-keyed-lookups.test.ts` (the service-binding fallback and custom-domain URLs with inherited names); `test/vitest-time-limits-config.test.ts` (pins both limits and the absence of a `retry` setting, and reads the limit Vitest applied).
- Updated: `shared/src/mime.test.ts`, `shared/src/types.test.ts` (`ownEntry`, zone lookup), `test/handlers/r2.test.ts` (served type of `.constructor` and `.__proto__` keys), `test/storage.test.ts` (inherited bucket names answer 404 even with a binding under the member's text), `admin/src/lib/constants.test.ts`, `admin/src/lib/parse-changelog.test.ts`, `mcp/src/dispatch.test.ts`. Each behaviour test was run against the previous code and failed there.

## v1.51.0 (2026-12-15) — Audit search shows where a moved link came from

**Why:** `list_audit_logs` filed a link move under its destination only, so a search by a link's old path found its earlier entries and then stopped, with no sign the link had moved. MINOR under the Versioning rule: a new field in the tool's rows and a wider match for an existing filter. **No migration;** no new secret, variable or permission, and no change to authentication, authorisation or any endpoint's access rules. The entry's recorded IP address and raw change details are still dropped at the client boundary.

**After upgrading:** deploy the Worker first (`pnpm run deploy`, or your own pipeline): the old-path match lives in the Worker's audit query. Then rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it so the client reads the new description and prints the new segment.

### Added

- **A link move shows where it moved from.** A `migrate` row's line ends ` | moved from <old path>` and a `transfer` row's ` | moved from <source domain>`, when recorded; every other row is unchanged, byte for byte. The value is read at the client boundary by `auditMovedFrom` (`shared/src/schemas.ts`), from ONE named key of the row's `details` per action (`oldPath` on `migrate`, `fromDomain` on `transfer`), no other key and no other action (looked up by own property). `details` must be text of at most 256 Ki UTF-16 units (`AUDIT_DETAILS_PARSE_MAX_LENGTH`; a longer one is not parsed) that parses, inside try/catch, to a plain object holding the key as an own property whose value is a string; the value is cut to its first 4096 code points (`AUDIT_MOVED_FROM_KEPT_LENGTH`, never through a surrogate pair) and used only when that prefix is not blank. Anything else is no value, never a failed page. The parsed row carries `movedFrom`, never `details`. The tool prints it through `printableField`, cleaned and capped at 512 as a path is, so it cannot forge a row or a segment.

### Changed

- **The audit path filter also finds a migrate entry by its old path** (`GET /api/analytics/audit?path=`, so the dashboard's Audit search too). For `migrate` rows only, the literal, ASCII-case-insensitive match also runs on `details`' `oldPath`, reached only through nested CASEs that first require valid JSON and then a text `oldPath`, so a NULL, malformed or wrongly typed `details` is no match and never an error (`auditPathCondition`, `src/db/queries.ts`). The filter text stays a bound parameter, the condition is ANDed with the others, so the domain scope never widens, and the count uses the same condition as the page. A transfer is still filed under its destination domain only: to follow a link across domains, search its path without `domain`. File moves (`r2_rename`, `r2_move`) still show no origin and are found by their destination (TODO.md). Accepted limit: a hand-written row with duplicate `oldPath` keys is searched by the first and printed with the last; the Worker's writer cannot produce one.
- **The `actor` filter is sent exactly as given.** It is an exact match on the recorded login, so it is no longer trimmed: a padded value matches nothing, and a value that is only whitespace is refused before any request with `must not be blank`. The 320-character cap now counts the value as given. `path` is still trimmed.
- **The paging footer near the offset cap.** A page that starts before the 10000 offset cap and ends past it now says `More entries: call again with offset 10000.`; only a page starting at 10000 is told to narrow the filters or the days. Before, a page ending past the cap told the caller to narrow the search although offset 10000 was still reachable.
- **The tool description** now says: "A moved link's entry is filed under its new path and domain and ends with where it moved from, when recorded (a migrate's old path, a transfer's source domain); a path search also finds a migrate entry by its old path. A transfer is filed under the destination domain: to follow a link across domains, search its path without domain. A file rename or move is recorded under its new bucket and key only, so search the destination to find it." The `actor` and `path` filter descriptions say the same.

### Documents

- AGENTS.md (MCP Server: the tool's contract), `mcp/README.md`, the user guide (Analytics and audit). TODO.md: the "show where a move came from" decision is replaced by the narrower open item for file moves; the string-limit item notes that `actor` is no longer trimmed.

### Tests

- New: `shared/src/audit-moved-from.test.ts` (the one key per action, actions named after `Object.prototype` members, nested and inherited keys, malformed and wrongly typed values, the kept prefix and the parse ceiling, a strange `details` never failing the row, a forged `movedFrom` in the answer dropped, and a page through the client with a valid, a malformed and an over-ceiling move entry); `test/db/audit-path-filter.test.ts` (against a real D1 database: migrate rows only, the domain never widened, malformed, NULL and wrongly typed `details`, literal and ASCII-only case matching, bound filter text, the duplicate-key limit pinned, and the count using the page's condition).
- Updated: `test/routes/audit-log-mcp.test.ts` (a real create, migrate and transfer through the admin API, found by the old path and printed with their origin; the client returning `movedFrom` and never `details`; the old-path search inside a domain scope; a malformed and a hostile `details`; the actor sent untrimmed), `mcp/src/tools/analytics.test.ts` (the moved-from segment, a hostile old path, the cap, a long old path through the client, the footer near the offset cap, the actor sent untrimmed), `shared/src/schemas.test.ts` (the actor not trimmed, a blank actor refused with its message), `shared/src/tools.test.ts` (the pinned description).

## v1.50.0 (2026-12-14) — MCP `list_audit_logs`: who changed what, and when

**Why:** an AI client can now answer "who changed this route, and when?" without opening the dashboard's Audit page. MINOR under the Versioning rule: a new MCP tool. **No migration;** no new secret, variable or permission, and no change to authentication. One line of the audit query changes (below): its path filter is now literal, which the dashboard's Audit search uses too.

**After upgrading:** deploy the Worker first (`pnpm run deploy`, or your own pipeline): the literal path match lives in the Worker's audit query, so until it is deployed a `path` filter, from the tool or the dashboard, still runs as `LIKE`. Then rebuild the stdio MCP server (`pnpm -C shared build && pnpm -C mcp build`) and reconnect it (`/mcp` in Claude Code) so the client reads the new tool.

### Added

- **MCP tool `list_audit_logs`** (analytics category; 30 tools now). Read-only; it calls the existing `GET /api/analytics/audit`. Filters: `domain` (an optional scope, omitted = all domains, never a default), `action` (the canonical audit actions), `actor` (exact login, trimmed, 1–320 characters), `path` (a substring matched literally; case-insensitive for ASCII letters only; trimmed, 1–512), `source` (`bifrost`, `r2_event` or `cf_audit`), `days` (1–365, default 30), `limit` (1–100, default 50, tighter than the API's 1000) and `offset` (0–10000, default 0). `days`, `limit` and `offset` are whole numbers (the catalogue says `integer`; a fraction is refused before any request). Like every MCP numeric field they take their decimal-text form, read by a new `mcpWholeNumber`: text is read as a number only when its fraction part, if any, is all zeros (`"10"`, `" 10 "`, `"+10"`, `"010"`, `"10.0"`), decided on the text before conversion, so `"100.000000000000001"` is refused rather than rounded to 100; the other tools' numeric fields keep `mcpNumber` unchanged. `list_audit_logs` always sends `days`, `limit` and `offset`, with the defaults above when the caller gives none. An `actor` or `path` holding an unpaired surrogate is refused before any request with fixed text that does not echo the value (`URLSearchParams` would send U+FFFD in its place, so the search would silently run for a different value); a supplementary character such as an emoji is sent intact. One shared schema, `ListAuditLogsInputSchema`, is what the dispatcher validates with; the catalogue states the same bounds (pinned by `shared/src/tools.test.ts`).
- **Attribution only, by allow-list.** The shared client's new `listAuditLogs` reads the answer as unknown and parses it with `AuditLogAttributionPageSchema`, which keeps the entry's id, domain, action, path, source, time, actor login and actor name, and the pagination meta. The entry's recorded IP address and the raw change details are dropped at the client boundary and never reach the tool (a stored path or name may itself hold an address-like string; that is data). The page is bounded: at most 100 entries and never more than the `limit` asked for, its echoed `offset` and `limit` exactly the ones sent (the total is not checked against the rows: the API counts and reads in parallel), each `id` a positive integer, each time finite, the meta's counts non-negative integers; anything else fails the call (`AuditLogPageError`).
- **Failures are allow-listed too.** A failed request answers one of four fixed texts, chosen by HTTP status only: `Error listing audit logs: the request was refused as invalid.` (400), `Error listing audit logs: not permitted.` (401, 403), `Error listing audit logs: the answer was not a valid audit log page.` (an answer that fails the schema or its bounds) and `Error listing audit logs: the audit log could not be read.` (anything else, a network error included). No error message, answer `message`, `error` or `details`, or status text is printed. Each is a failed call (`isError: true`). A refused input keeps the dispatcher's field-and-reason text. The failure is sanitised at the client boundary too: `listAuditLogs` rethrows any failed request as `AuditLogRequestError`, which holds only the HTTP status (0 when there was no HTTP answer, such as a network error) and the fixed message `Audit log request failed`, with no `details`, code or cause.
- **Text a client can read and cannot be fooled by.** A header (`Audit log entries 1-50 of 120 (last 30 days)`), one line per entry, newest first (`2026-12-14T09:30:00.000Z | update | links.example.com | /linkedin | Ada Example <ada@example.com> | bifrost | id 12`), and `More entries: call again with offset 50.` while more remain (past the 10000 offset cap it says to narrow the filters or the days instead). Nothing matching answers `No audit log entries match.`; a page past the last match answers `No audit log entries at offset 3: 3 match (last 30 days). Call again with a lower offset.`, so an empty page is never read as an empty result. Stored values are untrusted (`printableField`, `mcp/src/tools/untrusted-text.ts`). Every code point in Unicode category C (controls, format characters such as bidi overrides, isolates and zero-width characters, the soft hyphen, tag characters, private use, unassigned code points, lone surrogates), the line and paragraph separators, every default-ignorable code point (variation selectors, U+034F, the Hangul fillers, the Mongolian free variation selectors, U+17B4 and U+17B5), the Braille blank U+2800, `|` and any character whose NFKC or NFKD form holds it, such as U+FF5C, are printed as U+FFFD; in the actor's name and login, `<`, `>` and any character whose NFKC or NFKD form holds one (U+FF1C, U+FF1E, U+FE64, U+FE65, and U+226E and U+226F, which decompose to `<` or `>` and U+0338) too, so a stored name cannot imitate `name <login>`. Each character is decided on its own; the printed value is never normalised, so ordinary compatibility distinctions are kept; replacement and truncation can make two different stored values print alike. Each field is capped (path 512 characters, the others 320). A printed field holds no line break, no field separator or character that normalises to one, and no control, format or default-ignorable character, and does not start with a combining mark (a leading `\p{M}` prints as U+FFFD in every field, since it would attach to the tool's own delimiter before it: a login starting U+0338 after `<` renders as `≮`; the same mark after a base character is kept). Accepted limits: look-alike bars and brackets that do not normalise to one (U+2502, `‹›`), wide and non-breaking spaces, and the visual reordering right-to-left letters cause themselves.
- **The actor is as recorded.** Each row names the actor recorded when the change was made. The Worker reads the `Tailscale-User-Login` and `Tailscale-User-Name` headers after the admin key is checked (`api-key` when the login is absent); the dashboard's nginx sets them from Tailscale Serve only in the Serve image and sends none otherwise, so a change sent directly with the admin key carries the login its caller declared. The tool's description says: "The actor is as recorded when the change was made: a change sent directly with the admin key carries the login its caller declared."
- **Moves are listed under their destination.** A `migrate` row records the new path, a `transfer` row the destination domain, and an `r2_rename` or `r2_move` row the new bucket and key. The tool's description says: "Moves are recorded under their destination (the new path, the destination domain, or the new bucket and key): a search by only the previous path or source domain may miss the move, so search the destination to find it." It reads nothing from `details`, so it does not show where a moved route or file came from (TODO.md records the open decision).
- **File changes are under `storage`.** Every storage row (uploads, deletes, renames, moves, metadata and comment changes, R2 event and Cloudflare audit rows) is recorded under the domain `storage`, which the `domain` filter does not offer (the exception: an `r2_cache_purge` row is recorded under the admin host the storage route names, `bifrost.example.com` in this template); feedback rows are recorded under `feedback`. The description says: "File changes are recorded under `storage`, so leave `domain` out to see them."

### Changed

- **The audit path filter matches literally (`GET /api/analytics/audit?path=`, the dashboard's Audit search included).** `getAuditLogs` matched `LIKE '%<path>%'`, so `%` matched every path and `_` any one character. It now matches a substring literally (`instr(lower(coalesce(path, '')), lower(?)) > 0`): `%` and `_` are text, matching is case-insensitive for ASCII letters only (SQLite's `lower()` folds no other letter, so a search for `café` does not find `/CAFÉ`, as before), and a row with no path never matches. No other part of the audit query changes.

### Documents

- AGENTS.md (MCP Server: the tool count, the optional-domain list and the tool's contract; the new key file), README.md, `mcp/README.md`, the dashboard's MCP page and the user guide (Analytics and audit; an example prompt under AI and automation). TODO.md: three P3 follow-ups (the decision on showing where a move came from; the catalogue and runtime string limits counting differently; the other tools' whole-number fields still reading decimal text through `mcpNumber`).

### Tests

- New: `mcp/src/tools/untrusted-text.test.ts` (each replaced class, including a bidi override, an isolate, a zero-width character, a tag character, a lone surrogate, the variation selectors, U+034F, the Hangul fillers, U+180B–180D, U+17B4/17B5 and U+2800; U+FF5C in a path; U+FF1C and U+FF1E in a name; a value of only U+3164; U+226E and U+226F in a name; a sweep across the planes that no output holds a replaced character, nor one whose NFKC or NFKD form holds a separator; and U+0338 and U+0301 replaced when they lead a login, a name or a path and kept after a base letter); `test/routes/audit-log-mcp.test.ts` (the real Worker writes the create and delete rows of a route, the shared client and the tool read them back, a planted IP and the stored details never appear, another domain's rows are absent when a domain is given, `%` matches nothing as a path filter, and a page past the three matching rows says they match).
- Updated: `mcp/src/tools/analytics.test.ts` (through the dispatcher: filters, defaults, decimal-text numbers, bounds and fractions refused before any request, header, rows, actor variants including angle brackets, empty result, paging footer, redaction, a forged row, the four fixed failure texts with a failed answer carrying an IP-like sentinel and a newline, an over-limit page, a negative total, an answer for another page, the page past the last match, lone surrogates in `actor` and `path` refused before any request, an emoji sent intact, and a login led by a combining mark), `mcp/src/dispatch.test.ts` (the string forms of `days`, `limit` and `offset`, whole-number text such as `"10.0"` read as 10, and text with a fraction too small for a double, such as `"100.000000000000001"`, refused with nothing sent; every catalogue tool has a dispatcher entry that answers), `mcp/src/server.test.ts` (the tool on the wire: the catalogue entry, attribution-only text with explicit paging and the method the client used, and a refused limit sending nothing), `shared/src/client.test.ts` (every filter by name, attribution-only parse, page and echo bounds; a failed answer carrying an IP-like sentinel and a newline in its message, error, details and status text, and a rejected fetch, reject with an error holding only the status and the fixed message), `shared/src/schemas.test.ts` (bounds, whole numbers, decimal text, `mcpWholeNumber`, unpaired surrogates refused, a surrogate pair accepted, the attribution schemas), `shared/src/tools.test.ts` (30 tools, 5 analytics, 4 optional-domain tools, integer types, catalogue and schema parity), `test/db/queries.test.ts` (`%` and `_` match only rows containing them, case-insensitive for ASCII letters, a non-ASCII letter's case pinned as a documented limit, a null path never matches).

Dashboard start-up code: 606.6 KiB gzip (ceiling 672.0 KiB); on-demand files 2327.3 KiB gzip (ceiling 2528.0 KiB).

## v1.49.1 (2026-12-12) — Dependency security and feedback export test

### Security

- Resolve the MCP server's transitive `cross-spawn` to 7.1.2 and the development tooling's transitive `ws` to 8.23.2.
- Update the repository's pnpm pin to 10.34.10 for its package-manager security fixes.

### Changed

- Update Hono and the dashboard dependencies within their existing major versions.
- Update the dashboard build, test, formatting, lint, and staged-file tooling within their current major versions.
- Make the feedback export test's expected title replace every line break. The production export already normalises line breaks.

## v1.49.0 (2026-11-29) — Preview image maker and film previews

**Why:** a file route's link preview needed its image made by hand. The
route dialog now makes one in the browser from the route's own film or PDF,
or from a local image, and uploads it. A film is played from a short-lived
signed address by byte range and never downloaded. **No migration**, no new
secret, no stored-record change. A MINOR release: a new endpoint, new
dashboard features and a new gate; where the stricter `If-Range` used to
serve a Range it now sends the whole file, which is always a valid answer to
a Range request.

### Added

- **Preview image maker** in the route dialog's Link preview section.
  **Create image from file** draws a 1200 x 630 JPEG in the browser from a
  chosen moment of the route's film (MP4 or WebM) or the first page of its
  PDF; **Use a local image** draws one from an image on this computer. The
  image is letterboxed on the domain's background
  (`PREVIEW_BRAND_BACKGROUNDS`, white in the template), its JPEG quality
  stepped down until it fits 600,000 bytes, and uploaded create-only under
  `previews/<route slug>-<16 hex of its SHA-256>.jpg`, which fills the image
  fields. Nothing changes until the route is saved, and saving waits for an
  upload in flight.
  - **When it is offered:** only while a bucket in
    `R2_BUCKET_CUSTOM_DOMAINS` can take an image, and only over HTTPS or on
    localhost (elsewhere one fixed text says so). On a route whose file is an
    image, a shared link shows the image itself and no card is sent, so the
    maker is shown disabled, with that reason. Until the dashboard's read of
    the file's stored type has answered, both actions wait ("Checking the
    file…"); after a failed read the file's extension decides.
  - **Reading the source:** its kind first, then its size (250 MB at most).
    The download is bounded and abortable, and checked against the stored
    type, size and ETag before its body is read. Deadlines: 30 s for the
    file's details and for a film's address, 300 s for the download. Images
    over 50,000,000 pixels are refused. Every failure shows a fixed text
    chosen by the request that was refused, never the API's message.
  - **PDFs:** pdfjs-dist 6.5.438, pinned exactly, in a module worker each run
    creates and ends; no WebAssembly, no font files; its data files under a
    content-hashed `assets/pdfjs-<version>-<hash>/`. A PDF needs Chrome or
    Edge 147, Firefox 144 or Safari 26.2.
  - **Films:** a fresh signed address for every frame, and one retry after a
    failed load. **Use this moment** draws another frame (a decimal comma
    counts as a point); a failed moment keeps the last image and shows its
    moment again. The address never reaches a console line or the page.
  - **Browsers:** MP4 and WebM play in Chrome's engine; MP4 plays in Safari's
    engine; WebM is unverified in Safari; Firefox is unverified.
- **`POST /api/storage/{bucket}/media-address`:** a 120-second address of one
  film (catalogue buckets only, at most 250 MB), bound to the bucket, the key,
  the object's R2 version and the expiry. Its key is derived by HKDF from
  `ADMIN_API_KEY`, so give development and production different admin keys
  if their addresses must not work in each other's environment. A missing
  object answers the fixed `Object not found`.
- **Dashboard size gate** (`pnpm run check:dashboard-size`, in `check` and
  CI): start-up code (ceiling 688,128 gzip bytes) and on-demand files
  (ceiling 2,588,672), both fixed in the script, plus the pdf.js data
  directory. The ceilings are an explicit edit, never a stored baseline.

Dashboard start-up code: 608.2 KiB gzip (ceiling 672.0 KiB); on-demand files 2327.9 KiB gzip (ceiling 2528.0 KiB).

### Changed (for scripted consumers)

- **The storage download streams one byte range.** A single `Range: bytes=`
  gets 206 with `Content-Range`; an unsatisfiable one gets 416 with no body,
  `Content-Range: bytes */size` and the download's own headers; any other
  Range is ignored; HEAD is answered from the metadata. Every answer carries
  `Accept-Ranges: bytes`, the quoted ETag, `Last-Modified`,
  `Cache-Control: private, no-store`, `attachment` and `nosniff`. A failed
  storage read answers the retryable 503 `STORE_OP_FAILED` (it was a generic
  500), and so does the media-address request.
- **A request with a `media` query parameter is judged by the address
  alone**, after the admin-key check, on any method and any path. Every
  refusal is 403 `{ success: false, error: "AUTH_MEDIA_ADDRESS_INVALID",
  message }`.
- **`If-Range` is strict** on the storage download and on public file
  routes. Only one strong ETag, or the exact `Last-Modified` as the
  IMF-fixdate it is sent in, keeps the Range. Anything else gets the whole
  file: a weak tag, a list, an empty value, or the same time in the obsolete
  RFC 850 or asctime form (a deliberate limit). An unreadable value used to
  be ignored.

### Changed

- **Dashboard proxy (nginx and `pnpm dev`):** exactly one request shape
  passes without the dashboard header: a same-origin `<video>` GET or HEAD of
  the storage download whose whole query is one `media=<token>`. Any other
  request with `media` is 403 `CROSS_SITE_REQUEST`. The dev and preview
  servers now apply nginx's path checks first (400 `BAD_API_PATH`).
- **The page policy gains `media-src 'self'`.**
- **Query strings are removed from the Worker's Cloudflare invocation logs
  and traces** (`redact_query_string = true`, every environment, every
  request). nginx's error log still writes the request line of a proxied
  request that fails.
- **The upload's answer is read as untrusted data.** The Storage page says so
  when it cannot be read, and reloads its lists. Upload and download errors
  keep the answer's code.
- **Shared:** `storedContentTypeOf`, `mediaVideoType` and
  `PREVIEW_SOURCE_MAX_BYTES` (`shared/src/mime.ts`). Adding a supported
  domain now has 8 locations (`PREVIEW_BRAND_BACKGROUNDS`).
  `pnpm.ignoredOptionalDependencies` names `@napi-rs/canvas`. Both dashboard
  images delete the Vite build manifest after the build.
- **OpenAPI:** the media-address operation; `media` on GET and HEAD of the
  download; the `Range` and `If-Range` headers; the 206, 403, 416 and 503
  answers.

### Upgrading

Deploy the Worker first, then the dashboard image. Upload the API Shield
schema before films are played: until then `?media=` and the new operation
fail its validation.

### Not verified before release

- Film playback and PDF drawing in a real browser: both paths are tested
  with the media element, pdf.js and the storage client stubbed.
- The dashboard image with the media rule: `pnpm run check:dashboard-container`
  and `nginx -t` on the rendered config were not run.

---

## v1.48.1 (2026-11-28) — File route errors name nothing stored; Vitest 5

**Why:** a file route's error answers showed a visitor values the router
stores (an object key, a bucket name), and on a development deployment
the text of a storage error. They now answer fixed bodies. The test
runner moves to Vitest 5, which also uncovered two places where a check
could pass without measuring. **No migration**; no stored-record change.
A PATCH release: the answer change is a security fix (it removes stored
values from error answers), and the rest is test tooling.

### Changed (for scripted consumers)

- **A file route's error answers name nothing stored.** A missing
  object, and an If-Range re-read that finds the object gone, answer
  404 `{ "error": "File not found" }` without the `key` field; a bucket
  the Worker does not bind answers 500
  `{ "error": "R2 bucket not configured" }` without the bucket name; a
  read that throws answers 500 `{ "error": "Internal Server Error" }`
  in every environment, without the `message` a development deployment
  adds to other errors (an R2 error's text can quote the object key).
  On a wildcard file route the old answers showed the stored key for
  any remainder a visitor typed. The Worker's log lines name the
  bucket, its binding and the error class. A client that read `key`
  from the 404 reads the route instead (`GET /api/routes?path=`).

### Changed

- **Vitest 5** (5.1.2) in all four packages, with
  `@vitest/coverage-istanbul` and `@vitest/coverage-v8` 5.1.2.
  `@cloudflare/vitest-plugin` stays at 1.7.0, which accepts Vitest 5 and
  is built against the pinned Wrangler 4.160.0. Test tooling only: no
  runtime change.
- **Node.js for development:** `engines.node` is `^24.0.0 || >=26.0.0`
  in all four packages (it was `>=24.0.0`), because Vitest 5 does not
  support Node 25. This is a development-environment requirement that
  follows from the test runner; the Worker's runtime is unaffected, and
  `.nvmrc`, CI and the dashboard images stay on Node 24.
- **Benchmarks:** the route-lookup benchmark uses Vitest 5's `bench`
  fixture (`bench.compare`), and the routing gate reads the JSON
  reporter, since `--outputJson` is gone. It keeps the default reporter
  in the log, deletes a report left by an earlier run first, and takes
  each run's means from one reader that refuses stored timings
  (`fromStore`), a missing or repeated benchmark name and a mean that is
  not finite and positive. The analytics performance gate runs with
  `--fsModuleCache=false`: Vitest 5 caches transformed modules on disk
  by default, and the cached test kept the `import.meta.env` of its
  first transform, so after `pnpm test` the gate skipped its
  measurement.
- **Coverage:** the root coverage exclude list is matched relative to
  the project root under Vitest 5. A run from a checkout nested under
  an excluded directory now measures the Worker; Vitest 4 reported 0/0
  there and passed the thresholds without measuring anything.
- `.vitest/` (Vitest 5's artifact directory) is ignored.

---

## v1.48.0 (2026-11-27) — Link previews for file routes; preview images protected in Storage

**Why:** a link to a file route shared in a chat app showed a bare URL.
An `r2` route can now carry a preview title, description, image and
video size, and recognised link-preview fetchers get an Open Graph card
while people still get the file. **No data migration**: the new route
fields are optional and nothing changes for a route without a
`previewTitle`. A MINOR
release: the Admin API, the MCP catalogue and what a route serves gain
optional behaviour, and the feature ships dormant (the custom-domain map,
site names and default images are empty operator configuration).

**Upgrade (forks that filled the maps):** `CLOUDFLARE_ZONE_IDS` and
`R2_BUCKET_CUSTOM_DOMAINS` now live in `shared/src/types.ts` (re-exported
by `src/types.ts`). Move your values there from `src/types.ts` and run
`pnpm -C shared build` before deploying, or cache purges find no zone and
previews stay dormant.

### Added

- **Link previews for file routes** (README → "Optional: Link previews
  for file routes"; AGENTS.md → "Link previews for file routes"). Route
  fields `previewTitle`, `previewDescription`, `previewImageBucket` +
  `previewImageKey` and `previewVideoWidth` + `previewVideoHeight`, on
  create, update, seed, migrate with changes, and MCP `create_route` /
  `update_route`. A fetcher (WhatsApp, LinkedIn, Slack, iMessage and
  others) gets a small `no-store`, `noindex` document; people, browser
  navigations, search engines and `curl` get the file; a preview fetch is
  never counted as a download, and unified traffic classes it
  `automation`. A wildcard route never gets a card, and an image file is
  served as itself.
- **Preview images need a bucket with an R2 custom domain:** the buckets
  in `R2_BUCKET_CUSTOM_DOMAINS`, which moves (with `CLOUDFLARE_ZONE_IDS`)
  to `shared/src/types.ts`, re-exported by `src/types.ts`. The Worker
  reads the image's pixel size from the file when the route is saved (a
  JPEG or PNG of at most 600,000 bytes).
- **Operator maps** `PREVIEW_SITE_NAMES` and `PREVIEW_DEFAULT_IMAGES`
  (`shared/src/link-preview.ts`) classify every supported domain, all
  `null`; a test fails until a new domain is classified in both.
- **Dashboard:** the route dialog of a single-file `r2` route has a Link
  preview section and a live card showing what a save would send, or why
  no card would be sent; field errors hold the save, and an edit sends
  only the changed preview fields. The Storage dialog marks a route that
  shows the object as its preview image and warns before Replace File.

### Changed (for scripted consumers)

- **A preview image in use cannot be replaced, deleted, renamed or
  moved:** 409 `STORE_PREVIEW_IMAGE_IN_USE`, naming the routes and
  domains that use it. Rename, move and uploads to a new key are
  create-only; the plain upload conflict keeps its `error` text and adds
  `code: 'STORE_OBJECT_EXISTS'`.
- **`GET /api/routes/by-target`** requires a storage bucket, names each
  route by its KV key path, and marks each row's `usage` (`file` or
  `preview-image`) and `previewImage` (the route serving the object also
  shows it as its image). The route list names a route by its KV key
  path too.
- **Route scans** read KV 100 keys at a time, retrying a failed chunk one
  key at a time.
- **The R2 event audit** flags an outside change to an object a route
  shows as its preview image, and whether the route's stored size still
  matches.

### Rollback

- v1.47.0 keeps unknown stored route fields, so preview fields saved
  under v1.48.0 survive a rollback and serve again after redeploying
  v1.48.0. While rolled back, fetchers get the file, and a preview image
  is not protected in Storage.

### Planned

- A dashboard tool that makes a preview image from a PDF page or a video
  frame, and video playback in the dashboard's file preview (v1.49.0).

---

## v1.47.0 (2026-11-27) — Stricter Worker logs; full feedback export and an optional Slack notice; multi-line QR text; seed audit fixes

**Why:** the Worker's own log rule let operational lines name object keys,
URLs and stored route targets; it now forbids them in every line, so reads
and writes follow one rule. The feedback Markdown export left out fields it
stores; new feedback had no push notice; the QR text field was single-line;
a stalled logo download kept the QR dialogs waiting; the MCP summary tool
lacked filters the API has; dashboard tests could reach the network
unnoticed. The seed's audit row recorded what it was sent rather than what
it created, and its credential check counted entries it would skip.
**No migration**; no stored-record change. A MINOR release: an MCP tool
takes new optional arguments, and an optional feature (the feedback notice)
ships dormant. Log lines change shape (fields removed); a log query that
read `key`, `path`, `target`, `url` or `urls` from them needs updating.

### Changed (for scripted consumers)

- **The feedback Markdown export's line format changed:** it opens with
  the untrusted-text note, the item heading's short id and the type,
  status and priority are code spans, and every other stored field has a
  labelled line (Feedback, below).
- **The seed audit row's details shape changed:** `{ created, skipped,
  paths }` (with `failed` and `credentialTargetAcknowledged` when they
  apply), where it was `{ count, paths }` of every entry sent (Seed,
  below).
- Still a MINOR release: AGENTS.md "Versioning" names the Admin API, the
  MCP catalogue and what a route serves as the versioned interface, and
  neither the Markdown export nor audit details are part of it.

### Worker logs (stricter rule)

- **No line carries an object key, a URL, a stored route target or a
  visitor's path** (AGENTS.md → Worker logs). Lines name identifiers and
  fixed categories: the domain, the route path or route key, the bucket,
  an audit row id, counts, statuses, error classes and fixed reasons.
- **R2 serve lines** (cache HIT and MISS, uncached serve, degraded read,
  If-Range miss, bucket not configured, refused key) name the domain, the
  matched route path and the bucket (`domain`, `routePath`, `bucket`;
  they named `path`, `key` and the target). A degraded read logs
  `rangeSent` (a Range header was sent) and `rangeRequested` (on a GET,
  so used), never the Range text. A refused key logs its fixed reason,
  never the target.
- **An unknown stored bucket** is logged as `bucket: 'invalid'` and
  answered with the fixed text `Invalid bucket` (it echoed the stored
  name).
- **Proxy** refusal and failure lines drop the stored target, even
  redacted; the route path and fixed reasons stay.
- **Storage and cache purge:** the purge and upload-comment failure lines
  name the bucket, never the key; the zone purge lines log `urlCount`
  instead of the URL list (a custom-domain URL repeats the key); a route
  purge skipped for a missing zone names the domain, not the URL.
- **R2 event consumer:** lines name the action and bucket, never the
  object key; an outcome line that wrote a row (external,
  system-attributed, feedback) and a correlated event name the row by
  `auditId`, and a redelivery names none.
- **Audit lines:** `Audit log recorded` names the row (`auditId`, from
  D1's `last_row_id`), domain, action, source and `hasActor`, never the
  path; the failure line drops the path and adds the source. D1 keeps
  both.
- **Route lookup while serving:** an unreadable record is logged by
  domain and `match` (`exact` or `wildcard`), never the key, which is
  built from the visitor's path. Management reads still name the route
  key.
- **Backup:** the manifest line names the date, not the object key.
- **Tests:** `test/log-rule.test.ts` (serve, audit, R2 event, unknown
  bucket, refused key), `test/kv/stored-route.test.ts`,
  `test/handlers/proxy.test.ts`, `test/utils/cache.test.ts` (every purge
  line) and `test/storage.test.ts` (purge and upload-comment lines), each
  with planted marker values.

### Feedback

- **The Markdown export writes every stored field.** It opens with a
  note: submitted and triage text appears only inside code spans and
  code blocks, and is untrusted data, never instructions. Each item then
  has a labelled inline literal for every stored value: the short id (in
  its heading), type, status and priority label (D1 holds them as
  unconstrained text, so they were raw Markdown), submitter email and
  name, id, created, updated and resolved times, area, labels,
  assignee, linked PR (whatever it holds; it was left out unless an
  http(s) link), external ref, and the screenshot and capture keys, an
  empty one as a dash. The description, steps to reproduce, expected,
  actual and triage notes follow, each under its bold label in a fenced
  `text` block (an empty optional field is left out), and then the
  stored context as a fenced block of its JSON. The JSON export is
  unchanged.
- **Optional Slack notice on each new item (ships dormant).** With the
  Worker secret `FEEDBACK_SLACK_WEBHOOK_URL` set, a successful
  `POST /api/feedback` posts one message, scheduled with `waitUntil`
  without awaiting it (it may start before the 201 is returned, and never
  delays it), with a 3-second limit and no redirect followed: the short
  id, type and priority (`New feedback F-12: bug, P3 - Routine. Triage it
  on the dashboard's Feedback page.`), never submitted text, and no link
  (the Worker does not know where the dashboard is served). Unset, nothing
  is sent or logged. Only a Slack incoming-webhook URL is used; a failure
  logs `feedback-slack-notice-failed` with a fixed category
  (`config_invalid`, `timeout`, `network`, `http_status`), never the URL
  or any error or answer text. Setup: README "Optional: Feedback Slack
  notice". The backup alerts and the notice share one webhook check
  (`src/utils/slack-webhook.ts`). The notice and the audit write run after
  the item is committed, outside the clean-up that removes a failed
  submission's attachments, and the notice reads its binding only when it
  is a string and never throws.

### QR codes

- **Multi-line text.** The Plain text field is a textarea, encoded as
  typed, line breaks included (saved as LF line breaks; the API already
  accepted them).
- **Logo download limit.** A brand logo download that has not answered in
  15 seconds (`LOGO_FETCH_TIMEOUT_MS`) is aborted, body reading included
  (`storageApi.downloadObject` takes a signal), fails the normal way
  (colours only, with the warning) and is not cached, so the next attempt
  downloads again.

### MCP

- **`get_analytics_summary` filters:** `country` (2 letters), `search`
  (domain, path, target or referrer, trimmed, then up to 500 characters,
  `ANALYTICS_SUMMARY_SEARCH_MAX_LENGTH`, the cap the API now uses too; the
  catalogue states it in the description, not as a raw `maxLength`) and
  `include_monitoring` (Cloudflare Health Checks, off by default), the
  summary endpoint's own filters; the tool's text names the filters the
  answer applied. The OpenAPI document's summary `search` parameter states
  the post-trim cap and drops its raw `maxLength`. Reconnect the MCP
  server to see them.

### Seed

- **The audit row records what the seed changed:** `{ created, skipped,
  paths }`, the stored paths written (it recorded every valid entry sent,
  as `count` and `paths`). A seed that creates nothing records
  `created: 0`; a KV write failing part-way records the routes written
  before it with `failed: true`, then answers with the KV error as before
  (it recorded nothing). `credentialTargetAcknowledged` names the written
  routes' parameters only. The answer is unchanged. The dashboard's audit
  page reads a seed row as "N created, M skipped".
- **The credential-target acknowledgement covers the entries the seed
  will create only.** An entry it skips (the route exists already, or an
  earlier duplicate in the batch wins) is never written, so re-running a
  seed file needs no acknowledgement for it. The check runs once inside
  `seedRoutes`, on exactly the entries it will write, after its existence
  reads and before any write; a refusal (400 `ROUTE_TARGET_CREDENTIAL`,
  naming those entries) writes nothing. A refused unacknowledged seed
  therefore does its KV existence reads first (it answered before any KV
  read), so a degraded KV can answer 500 where it answered 400, and a
  batch with both an oversized record and a new credential-shaped target
  gets the size refusal first.
- **Known limit:** the check and the writes are decided by the same single
  existence read per key; KV has no compare-and-set, so a route created
  elsewhere after that read is still overwritten (as before), unseen by
  the check (`TODO.md`).

### Tests and tooling

- **Dashboard tests reach no network.** `admin/test/setup.ts` installs a
  transport guard, the guarantee for TCP and TLS, decided by address: every
  connection in the test process (`net.Socket.prototype.connect`, which
  Node's http and https agents, the built-in fetch and happy-dom's own
  fetch, asynchronous XHR, preflight, redirects and resource loads all go
  through) to a non-loopback address is refused before a packet is sent; a
  loopback name (`localhost`, `*.localhost`) is replaced by a loopback
  literal, so no resolver is asked; `dns.lookup` and `dns.promises.lookup`
  answer loopback themselves and refuse any other name. Not covered:
  `dns.resolve*` and `dns.Resolver` (c-ares). happy-dom runs a synchronous
  XHR in a child Node process the guard cannot see, so a synchronous XHR is
  refused before it is sent and launching that child is refused. API
  wrappers on `fetch`, `XMLHttpRequest`, `sendBeacon`, `WebSocket` and
  `EventSource` sit on top for clearer messages (a local `fetch`, a
  `Request` input included, follows no redirect; one off this machine is
  refused). The run fails while any refusal is recorded. What the guards
  record names the API and a fixed reason, never a host or URL, since CI
  logs are public; a library's own error text (happy-dom's fetch
  rejection, for one) can still name the URL. A test drives a real local
  server through an unwrapped happy-dom window (a followed 302 by fetch and
  by XHR, a cross-origin preflight, a synchronous XHR) to show the guard
  alone stops them. The whole dashboard suite passes with it in place.
  `admin/test` is type-checked with the node tsconfig.
- **React effect lint rules:** `react/set-state-in-effect` and
  `react/exhaustive-effect-dependencies` are named at `error` in
  `.oxlintrc.json`, with no file exempt, and a gate test fails if either is
  not.
- **Guide search keywords** no longer name private sites or share links,
  features this dashboard does not have.
- New tests: `test/routes/route-seed-audit.test.ts`,
  `test/utils/feedback-slack-notice.test.ts`,
  `admin/src/lib/qr-brand-logo.pipeline.test.ts`,
  `admin/test/network-guard.test.ts`,
  `scripts/check-oxlint-react-effect-rules.test.mjs`, and additions to the
  feedback, storage, cache, proxy, stored-route, MCP, shared QR, audit
  format, guide and QR editor tests.

### Not included

Related changes this release leaves out, so the gap is recorded:

- A browser check of the dashboard's script policy (the eval ban): this
  repository has no browser suite; `script-src 'self'` and Zod's jitless
  mode are already in place.
- Two internal dashboard tidy-ups (a shared hook for consuming navigation
  state, and a page list constant): optional refactors.
- QR logo preflight and PNG check scripts: they would check a deployment's
  own brand assets; the presets here ship neutral.
- The dependency-override clean-up (ceilings on open floors, removing
  overrides no longer in the lockfile): folded into the next dependency
  round.
- Slack alerts on administrative writes: this repository has one admin
  key and no per-member sign-in to name in them. A small version (alert on
  deletes and purges) would be a separate decision.
- An administrator role and its gate, an MCP client policy for hosted
  connections, and role names in logs: not applicable, as this repository
  has no roles, sign-in provider or hosted MCP server.
- Treating link-preview fetches as their own traffic class: declined.

---

## v1.46.1 (2026-11-16) — The dashboard serves its own fonts; the public check carries no private names

**Why:** the dashboard loaded its fonts from a fixed external host, so every
deployment's dashboard sent each viewer's address and its own origin to that
host, and the page CSP had to allow it (`TODO.md`). The public check carried
a list of hashed identifiers; it now carries none, and a clone keeps its own
terms file instead. The check also skipped binary files, read cloud
identifiers only in three `wrangler.toml` keys, and did not look at file
paths or commits. **No migration**; no API, schema, MCP tool or stored-record
change. A patch release: privacy and hardening of the dashboard's font
loading, tooling and docs.

### Dashboard fonts

- **The dashboard serves its own fonts and requests none from another
  host.** Inter 4.1 and Maple Mono NL 7.9 (roman and italic, variable woff2)
  ship in `admin/public/fonts/`, one directory per family and version, each
  with its SIL OFL 1.1 licence and copyright notice (`OFL.txt`). Inter: the
  4.1 release's web woff2 files. Maple Mono NL: the 7.9 release's variable
  TTFs compressed to WOFF2 (font tables unchanged). Every `@font-face` source and the preload are same-origin
  `/fonts/…` paths, so rendering is unchanged.
- **Chinese text uses the system's CJK fonts.** The two CJK font faces are
  removed; `--font-sans-sc` and `--font-sans-tc` are system stacks after
  Inter (PingFang, Hiragino, Microsoft YaHei or JhengHei, Noto Sans CJK,
  Source Han Sans), with the same `zh-Hans` / `zh-Hant` scoping.
- **nginx:** the page CSP's `font-src` is `'self'` only; `/fonts/` has its
  own location, so a missing font is a 404 and never the page, and it gets
  the hashed assets' `Cache-Control` (`public, max-age=31536000, immutable`
  on a 200, 206 or 304) and its own log scope, `font`. A changed font needs
  a new directory, since the old URL stays cached.
- **Tests:** `admin/src/lib/typography.test.ts` pins the same-origin URLs
  and the system CJK stacks; `scripts/check-dashboard-security.test.mjs`
  checks that every font the CSS and the preload name is a file under
  `admin/public/fonts/` with its licence, and the policy, location and maps;
  `pnpm run check:dashboard-container` fetches the preloaded font from the
  image (`font/woff2`, its bytes, one immutable `Cache-Control`) and a
  missing one (404, not cached).

### Public check

- **No private names in the check.** The hashed-identifier rule, its salt
  and its digest list are removed. A clone may keep its own extra terms file
  instead, never committed: `public-check-terms.txt` in its git directory
  (`git rev-parse --git-common-dir`, shared by every worktree), or the file
  `PUBLIC_CHECK_TERMS_FILE` names. One term per line, `#` comments, matched
  case-insensitively as a substring of every form of a line; a `re:` line is
  a regular expression, and a `commit-emails: noreply` line is a directive
  (below). Terms match within one line (a multi-word name is best written
  as a `re:` line allowing the separators). Findings name the terms file's
  line, never the term.
  Without the file the check says that only the generic rules ran, and
  passes; CI has none.
- **Cloud identifiers.** Any standalone 32-hex value or UUID fails,
  anywhere in the tree and whatever names it (an `account_id`, a table row,
  a `wrangler` argument, an R2 endpoint host, a dashboard URL). Obvious
  placeholders pass (at least half zeros, one repeated digit, the
  `0123456789abcdef` run), and longer digests are not one value. The one allowance is Drizzle Kit's
  snapshot ids in `drizzle/meta/*_snapshot.json`.
- **Binary files.** A file holding a NUL byte fails unless it is pinned
  with its SHA-256 (`PINNED_BINARY_FILES`: the four fonts); it used to be
  skipped.
- **File paths** get the same rules and the extra terms; a path with a
  finding is reported by its position in the candidate list, never printed.
- **A terms path that is not a readable regular file** (a dangling link, a
  directory, an unreadable file) fails with one line; only a path where
  nothing exists means no terms file.
- **Commit messages.** `--commit-msg` (a new `.husky/commit-msg` hook) and
  `--commits` / `--ci-commits` apply the same rules (except the
  email-address rule) and the extra terms to commit subjects and bodies and
  to the author and committer names. The hook leaves out the lines git
  strips (the comment character's template lines). CI checks the commits a
  push or pull request adds, never the earlier history; after a force-push
  to the default branch whose previous tip is not present, the step fails
  and says the range is unknown, rather than passing on no commits.
- **Pre-push.** A new `.husky/pre-push` hook (`--pre-push`) runs the whole
  file check and the commit check over the commits being pushed, with the
  extra terms. Without a terms file it does nothing, so a fork that commits
  its own real values can push.
- **Commit emails, opt-in (off by default).** With
  `PUBLIC_CHECK_COMMIT_EMAILS=noreply` in the environment (in CI, a
  repository variable of that name, which the commit step reads) or a
  `commit-emails: noreply` directive in the terms file, author and committer
  emails must be GitHub no-reply or example-domain addresses (GitHub's own
  service addresses, which sign merges and bot commits, are allowed), and
  addresses in the message are checked too. Off, no email is examined, so a
  fork with ordinary git emails, its CI and an outside pull request are
  unaffected. Any other value is an error.
- Documented in `AGENTS.md` (Public repository) and `CONTRIBUTING.md` as a
  feature any fork can use for its own private names. The README's CI
  section says a public fork keeps the two public-check steps and a private
  deployment with real values removes them.

### Docs and comments

- The fourth example user domain is `user4.example.com`, like the other
  numbered user domains, in the four domain lists, the OpenAPI domain enums
  and the docs. A deployment replaces these placeholders with its own
  domains in any case.
- The nightly backup time is given in UTC only; the D1 region line says the
  location is the one chosen at creation; the lint docs say "the lint
  template"; the Worker's `noUncheckedIndexedAccess` count is 16, as in
  `TODO.md`.

---

## v1.46.0 (2026-11-13) — Contact-card shown-name and website rules; new route paths refuse unpaired surrogates

**Why:** residuals from the contact-card and real-UTF-8 releases, all
listed in `TODO.md`. A contact card could be saved with a shown name of only
zero-width or other invisible characters, which a phone shows as a blank
contact; a scheme-relative website (`//example.com`) encoded as
`https:////example.com`; a route path holding an unpaired UTF-16 surrogate
was accepted by the schemas, and create and transfer then failed with a 500
from KV (and a QR code linked to such a path encoded U+FFFD, a URL that does
not match the route); the unpaired-surrogate rule for QR payloads lived
inside the length-cap helper, so a field built without it would skip it;
and several contact-card field lists were kept by hand. **No migration**; no
API shape, MCP tool input or stored-record change. A minor release: a
contact-card write whose shown name has no letter or digit (only symbols,
emoji or invisible characters) was accepted before and is now refused.

### Contact cards

- **The shown name needs a letter or digit (write only).** The name a card
  shows (its FN, `vcardFullName`: the display name, else the legacy name,
  else "First Surname") must hold at least one letter or digit, in any
  script, that is not a default-ignorable code point
  (`vcardShownNameHasLetterOrDigit`, `shared/src/vcard-name.ts`). A shown
  name of only invisible characters (zero-width space, joiners, word joiner,
  soft hyphen), the Hangul fillers (U+115F, U+1160, U+3164, U+FFA0), a blank
  Braille pattern, a lone combining mark, symbols or emoji is refused. The
  issue is on `displayName` when a filled display name is the shown name
  ("Display name needs a letter or digit: it is the name the card shows"),
  else on `firstName` ("A contact card needs a first name, surname, or
  display name with a letter or digit"). So `{ "firstName": "Jane",
  "displayName": "\u200B" }` is refused: the phone would show the blank
  display name. Names in every script, digit-only names, and invisible
  characters between letters are accepted.
- **Stored cards are unaffected.** A card saved before the rule still reads,
  lists, renders, and accepts edits that leave its payload alone
  (description, tags); resending its payload is a write and takes the rule.
- **The dashboard agrees with the API.** The contact form's preview waits
  for a shown name the rule accepts, so it never previews a card the API
  would refuse; the First name hint says so.
- **A scheme-relative website** (`//example.com`) encodes as
  `URL:https://example.com`, not `https:////example.com`.
- **Field lists come from the schemas.** The stored reader keeps the
  record's top-level fields from `QRCodeSchema.shape`, and a card's
  phone-entry and address fields from `VCARD_PHONE_FIELDS` and
  `VCARD_ADDRESS_FIELDS`, derived from `VcardPayloadSchema`, whose address
  shape is built from `VCARD_ADDRESS_PARTS`; the control-character write rule
  reads the card's own fields instead of a hand-kept list. An unknown field,
  nested ones included, is still dropped on read.
- **`update_qr`'s payload description** now tells agents, when they resend a
  contact card's payload, to leave out phone entries whose number is blank
  and to give the shown name a letter or digit.

### Route paths

- **A new path holding an unpaired UTF-16 surrogate is refused.** The route
  path schema is now two: `ExistingRoutePathSchema` (the round-trip rules)
  and `NewRoutePathSchema` (those rules plus well-formed Unicode, message
  "Route path must be valid Unicode (it holds an unpaired surrogate
  character)", `ROUTE_PATH_MALFORMED_MESSAGE`). The new-path rule applies
  where a path is introduced: `POST /api/routes`, seed, migrate's new path,
  a QR code's linked route, the dashboard's create schema and MCP
  `create_route` and `migrate_route`; and to transfer (REST and MCP
  `transfer_route`), whose path travels in the JSON body, so its lookup would
  use the raw key. Create and transfer answered 500 for such a path; they
  now answer 400 and write nothing.
- **Existing routes stay reachable.** Get, update, toggle, the ordinary
  delete, migrate's old path and `normalize-case` keep the existing-route
  rules. A query string carries a lone surrogate as U+FFFD, which is the key
  such a route is stored under, so a route stored before the rule can still
  be read, changed, moved away and deleted.

### QR payload write rule

- **One payload-level rule.** The unpaired-surrogate refusal is now its own
  rule over every string of a payload, nested phone and address fields
  included, rather than part of the length-cap helper, so a field added
  without that helper cannot skip it. The refusal and its message are
  unchanged.
- **`serializePayload` is typed per QR type** (`QRPayloadByType`):
  `serializePayload('url', {})` no longer type-checks.

### QR rendering

- **One UTF-8 encoding per render.** The qrcode-svg patch
  (`patches/qrcode-svg-1.1.0.patch`) now encodes the content once and
  passes the same bytes to the version choice and to the data segment.
  Output is unchanged: the SHA-256 pins of the library's ASCII renders
  pass. `pnpm-lock.yaml` records the new patch hash.

### Tests

- `shared/src/qr-vcard.test.ts`: the shown-name rule over every refused
  class on each name field and the display name, each Hangul filler beside
  a visible first name, the accepted scripts, digits and joiners, stored
  cards that still read; the scheme-relative website.
- `shared/src/schemas.test.ts`: both route path schemas, and a matrix over
  the inputs that name an existing route (accept) and those that introduce a
  path or transfer (refuse).
- `shared/src/qr.test.ts`: every string field of every write payload
  schema, read from the schemas, is covered by the surrogate cases; nested
  refusals at their own paths; the control-character rule over every
  contact-card text field read from the schema; field lists from the
  schemas.
- `shared/src/qr-render-utf8.test.ts`: one `TextEncoder` call per render,
  with the version still following the byte count. The render tests share
  one test-only fixture, `shared/src/qrcode-internals.test-support.ts`.
- `test/routes/route-path-surrogate.test.ts` (new): a stored route whose
  path holds a surrogate is read, updated, toggled, migrated away and
  deleted; create, seed, transfer and a QR linked route are refused with 400.
- `test/routes/qr-vcard.test.ts`: create refuses invisible, emoji and filler
  shown names; a stored card with a hidden shown name reads, lists, renders
  and takes description and tag edits.
- Dashboard: the preview waits for a shown name with a letter or digit;
  `serializePayload`'s per-type typing is checked by the dashboard
  typecheck.

### Closed in TODO.md

- A protocol-relative website encodes as `https:////example.com`.
- A name of only zero-width characters passes the name rule.
- `QRVcardPayload` is all-optional (a weak type).
- Contact-card key lists are kept by hand.
- Route paths accept unpaired surrogates.
- The QR write rule lives in the payload length-cap helper.
- Two test helpers reach into qrcode-svg internals.
- Each render encodes the content to UTF-8 twice.

---

## v1.45.0 (2026-11-13) — Storage list says when a folder has more than 1,000 entries; route and QR write body limits; one byte-size formatter

**Why:** a folder with more than 1,000 direct entries stopped paging at
1,000 with only a small grey sentence to say so, and the listing's `meta`
gave a total and a "no more pages" that looked exact. Route and QR writes
read their whole request body before any schema ran, with no ceiling. The
MCP server passed a whitespace-only domain on to the schema's enum error
instead of its no-domain error. Five copies of a byte-size formatter
disagreed at the edges (the MCP storage tools printed `undefined` as the
unit from 1 TB). **No migration.** One new response field, no field removed
or renamed; route and QR writes over the new body ceilings now answer 413.

### Storage

- **Folders with more than 1,000 entries say so.** Offset-mode
  `GET /api/storage/:bucket/objects` (an `offset` is sent) adds
  `meta.totalIsExact`: `true` normally, `false` when the folder holds more
  direct entries than one listing reads. Then `meta.total` is a floor and
  `meta.hasMore` turns false at the cap. Every existing field (`total`,
  `count`, `offset`, `limit`, `hasMore`, `capped`, `truncated`, `objects`,
  `delimitedPrefixes`) is unchanged; cursor mode (MCP `list_objects`, the
  shared client's default) is unchanged and has no `meta`. The cap is the
  shared constant `STORAGE_LIST_MATERIALISE_CAP` (1,000, `@bifrost/shared`),
  which the Worker and the User Guide read. The field is optional in the
  shared and dashboard types, and the dashboard client declares it in its
  response schema, so it reaches the page.
- **Storage tab.** The grey "showing the first N" sentence is replaced by an
  amber notice, "More beyond the first 1,000. This folder holds more than
  1,000 entries and paging stops there. Narrow the prefix to reach the
  rest.", with a **Narrow prefix** button that puts the current folder into
  the prefix filter and focuses it. The notice and the "N+ items" count also
  follow the older `capped` flag, so they work against an older Worker. The
  User Guide's Files and storage section gains a "Very large folders"
  paragraph.
- **OpenAPI:** the listing's 200 answer has a `StorageListResponse` schema
  with `meta.totalIsExact`, and the upload operation lists 201 (its success
  status; the spec said 200), 404 for an unknown bucket and 409 for an
  existing key without `overwrite`.

### Request bodies

- **Route and QR writes bound their bodies in the Worker.** Route create,
  update, seed, migrate and transfer read at most 64 KiB
  (`ROUTE_WRITE_MAX_BYTES`), QR create and update at most 192 KiB
  (`QR_WRITE_MAX_BYTES`, the stored QR record bound, which leaves room for a
  100 KB logo as base64). A larger body answers 413
  `{ success: false, error: 'PAYLOAD_TOO_LARGE', message }` before it is
  parsed, and nothing is written: with a numeric `Content-Length` the
  declared size decides, unread, and without one the body is counted while
  it is read (`writeBodyLimit`, `src/utils/write-body-limit.ts`). No body the
  dashboard or the MCP server sends comes near these sizes; a seed import of
  more than 64 KiB is sent as several seeds. The OpenAPI document lists the
  413 on all seven operations.

### MCP server

- **A whitespace-only domain gets the no-domain error.** `requireDomain()`
  (`mcp/src/tools/domain.ts`) treats a string that is empty or only
  whitespace as no domain, so the 14 domain-required tools and both
  `transfer_route` domains answer the error that lists the valid domains,
  instead of the schema's enum error. It was refused before too; only the
  text changes. A non-blank domain is passed on as sent, so a padded one is
  still refused by the schema.
- **Sizes from 1 TB show as TB.** The storage tools printed `undefined` as
  the unit.

### Internal

- **One byte-size formatter.** `formatByteSize` (`shared/src/byte-size.ts`,
  `@bifrost/shared`) replaces five local copies in the MCP storage tools and
  the dashboard's Dashboard, Storage, Downloads and Proxy pages: binary
  steps, whole bytes below 1 KB, one decimal for KB and MB, TB the largest
  unit; the Downloads and Proxy tables keep two decimals from GB up. Visible
  edges: sizes of 1 TB or more show as TB everywhere, and the Dashboard's
  "served" total shows a byte count from 1,000 to 1,023 as "1000 B" rather
  than with a locale digit separator.
- **The MCP page's empty-category branch is tested** (a tool category with no
  tools gets no card).

---

## v1.44.0 (2026-11-13) — Feedback export writes free text as code; oldest-first queue order and priority filter

**Why:** the feedback Markdown export, which administrators and AI triage
agents read, wrote the description as it was submitted and the title, area
and linked PR with only their newlines touched, so submitted text could add
headings, a forged `F-<n>` item, links, images or HTML to the document. And
the triage queue was always newest first, so the longest-waiting item was the
hardest to reach, and the API's `?priority=` filter had no dashboard control.
**No migration**; nothing newly refused; stored records are not touched.

### Feedback

- **The Markdown export writes free text as code.**
  `GET /api/feedback/export?format=md` writes the title, submitter email,
  area and linked PR as inline code spans (line breaks of every kind as
  spaces) and the description as a fenced code block with the info string
  `text`. Each delimiter is a backtick run one longer than the longest run in
  the value (a fence at least three), so the text cannot close its own
  literal; line endings are normalised first, since CommonMark also ends a
  line at a bare carriage return. The text itself is unchanged: it shows
  exactly as typed. The linked PR is still exported only when it is an
  http(s) link. The JSON export, the API and the dashboard are unchanged.
  New module `src/utils/markdown-literal.ts`.
- **Oldest-first queue order.** `GET /api/feedback?sort=oldest` lists the
  oldest item first; the default, and any other value, stays newest first
  (the same lenient coercion as every other filter on that route, so the
  OpenAPI parameter `FeedbackSortQuery` is a plain string). The order is
  applied in SQL before `limit` and `offset`, so oldest first pages through
  the whole queue, and the item id breaks a timestamp tie in the same
  direction, so pages never repeat or skip a row (newest first gained the
  same tie-break). `FEEDBACK_SORTS` and `FeedbackSort` in `@bifrost/shared`.
- **Dashboard: priority filter and order.** The Feedback page's triage queue
  has a Priority select (All priorities, then P0 to P3 by their labels) and
  an Order select (Newest first, Oldest first) beside Status and Type. The
  User Guide's "Feedback and help" section says so.

### Tests

- `test/routes/feedback.test.ts`: hostile Markdown, HTML and link text in
  every exported field stays inside one code literal and comes back as typed
  (read with the CommonMark fence and code-span rules); the queue's two
  orders, paging, the priority filter combined with the order, unrecognised
  values, and the same-timestamp tie-break.
- `test/utils/markdown-literal.test.ts`: delimiter length, padding and line
  breaks.
- `admin/src/lib/feedback-list.test.ts`: the queue controls' query, and that
  the priority and order reach the request URL.
- `scripts/check-openapi.test.mjs`: the `sort` parameter on
  `GET /api/feedback`.

---

## v1.43.0 (2026-11-13) — Backup failure alerts (optional, ships dormant)

**Why:** nothing alerted on a failed or unhealthy nightly backup. A Slack
helper existed in `src/backup/notifications.ts` but nothing called it, so a
broken backup was visible only on the dashboard's backup-health view or in the
logs, and was likely to be noticed only when someone needed a restore. **No
migration**; no API, schema or MCP tool change.

**Upgrading:** nothing is required. To turn alerting on, create a Slack
incoming webhook and run `wrangler secret put BACKUP_ALERT_SLACK_WEBHOOK`
(README "Optional: Backup failure alerts"). The binding `SLACK_BACKUP_WEBHOOK`
that `src/types.ts` used to declare was never read by any code; if you set it
as a secret expecting alerts, set `BACKUP_ALERT_SLACK_WEBHOOK` instead and
delete the old one.

### Backup

- **`notifyBackupOutcome`** (`src/backup/notifications.ts`) runs in the backup
  cron's `waitUntil` right after `handleScheduled`, before the outcome is
  logged. A **failed** run sends one `FAILED` alert; its reason is the
  backup's error only when that is one of the fixed failure texts (new
  `isFixedBackupFailureText` in `src/backup/integrity.ts`), otherwise the
  fixed `Unexpected error (details in the [Backup] or [Scheduled] log)`. A
  **successful** run is followed by the same health check as
  `GET /api/backups/health`; a warning or critical result sends one alert with
  the status, environment, last backup date, age, route count and the issue
  messages (the skipped-record issues included), and a healthy result sends
  nothing. A health check that throws, or has not answered after 60 seconds,
  sends a critical alert `Backup health check could not run after the backup`
  and logs the error class only.
- **Dormant by default:** with the secret unset the step is a silent no-op: no
  health check, no request and no log line, like the other optional features
  that ship off.
- **Safety:** only an `https://hooks.slack.com/services/…` URL with no port and
  no credentials is used (any other value logs one fixed "not a Slack webhook
  URL" line and sends nothing); redirects are not followed (a 3xx counts as a
  failed delivery); each delivery times out after 10 seconds and its response
  body is discarded; the Worker never writes the URL to its logs. Outcome
  lines are fixed:
  `[Backup] Alert sent`, `[Backup] Alert failed`, `[Backup] Alert failed (HTTP
  n)`. An alert carries counts and fixed texts only, never a key, a stored
  value, the manifest's domain list or an error message.
- **Traces:** Cloudflare documents that Workers traces, when enabled, record
  the full URL of every outbound request, this delivery included, and the
  example `wrangler.toml` enables them. Anyone who can read the account's
  Workers Observability, or a configured trace export destination, can then
  read the webhook URL: restrict that access, turn traces off, or accept it
  (README "Optional: Backup failure alerts").
- **The cron's outcome is unchanged:** the alert never throws, and a failed
  backup still rejects its `waitUntil`. The alert adds at most about 70
  seconds to the invocation (the 60-second health-check bound plus the
  10-second delivery timeout).
- **Removed:** the uncalled `sendBackupAlert` (it checked no URL, and a failed
  request could raise an error quoting the webhook) and the unread
  `SLACK_BACKUP_WEBHOOK` declaration.
- **Note:** the health check warns when a backup holds fewer than 100 routes
  (`minExpectedRoutes`), so a small deployment that turns alerting on gets
  that warning every night. The example config runs the backup cron in
  production only (`[env.dev.triggers]` is empty).
- **Not covered (TODO.md):** a run the platform kills (CPU, memory or
  wall-clock limit) or a cron that never fires sends no alert, and the next
  night's run checks only the backup it has just written.

### Tests

- `test/backup/notifications.test.ts` (new: dormant, refused
  webhook shapes, fixed and non-fixed failure reasons, health formatting, the
  60-second bound with fake timers, the 10-second timeout, HTTP error,
  redirect and network failure, no URL in any log level);
  `test/scheduled-dispatch.test.ts` (alerting through the real cron: silent
  while unset, a failed backup alerts and still fails, the real health check
  after a successful backup warns, the alert is awaited before the invocation
  settles, a failed delivery changes nothing); `test/log-rule.test.ts` (marker
  values in the webhook, the backup error and a health-check error never reach
  a log line).

---

## v1.42.5 (2026-11-13) — File routes answer GET and HEAD only; serving and QR store fixes

**Why:** a file route served any HTTP method: a POST, PUT, PATCH, DELETE or OPTIONS to a public file URL was answered with the file (the cached GET body on an edge-cache hit), and a missing object's 404 to such a method named its key (a GET or HEAD to a missing object still gets that 404). Also four smaller serving and store fixes, and a written versioning rule. **No migration**; no new endpoint, parameter, response field or MCP tool.

### File serving

- **File routes answer GET and HEAD only.** `handleR2` (`src/handlers/r2.ts`) decides the method first, before the bucket and key checks, the edge-cache lookup and any R2 read (`isFileServingMethod`, `fileMethodRefusal`): OPTIONS answers `204 No Content` with no body, and every other method except GET and HEAD answers `405 Method Not Allowed` with `{"error":"Method Not Allowed"}`. Both carry `Allow: GET, HEAD, OPTIONS` and `Cache-Control: no-store`, and no `Access-Control-*` header (no CORS policy exists for file routes, so a cross-origin preflight still fails, as before). The answer is the same for an existing and a missing object, cached or not, with or without `Range` or conditional headers. Neither answer records a download (download counting was already GET-only); with unified traffic on, the row is `r2` with 204 (`success`) or 405 (`client_error`). GET and HEAD are unchanged, and the 412 rule for an unsafe conditional method stays as a second line of defence behind the check. Redirect routes still redirect, and proxy routes still forward, every method.
- **Entity-tag lists split only on commas outside quotes** (`splitEntityTagList`), so a quoted tag holding a comma (`"x,abc123"`) is one tag and is never matched by a fragment. Such an `If-Match` now gets 412 instead of 304, and such an `If-Range` is treated as stale (the full 200). R2 never emits such tags; unquoted legacy tokens still split on every comma.
- **The catch-all 404 names the admin API only where it answers.** An unrouted path answers 404 `{ error, path, message }`; the `hint` (`Use the admin API to add routes: POST /api/routes`) is added only on a host that serves the admin API (`servesAdminApi` in the new `src/utils/admin-host.ts`, the admin mount's own host rule, now shared: `ADMIN_API_DOMAIN`, or every host when it is unset). Public short-link and file hosts no longer mention it.
- **Purge notes corrected.** The comments and `AGENTS.md` text calling purge by prefix an Enterprise feature are out of date: Cloudflare's purge documentation lists URL, hostname, tag, prefix and purge-everything on every plan, rate-limited. Wildcard routes still skip the purge (purge-by-URL does not expand `*`), because nothing confirms that a zone prefix purge evicts entries a Worker wrote with the Cache API; `TODO.md` has a new row to check that and then purge a wildcard route's cached sub-paths.

### Routes and QR codes

- **`normalize-case` never overwrites an empty stored value.** Its destination check now counts the lowercase key as present whenever KV returns anything but `null`, as `migrateRoute` does. KV returns `''` for an empty stored value, which the old truthiness check took as a free key: the route was written over it and the source deleted. Only a write made outside the API can store such a value.
- **A QR update writes under the key it read.** `PUT /api/qr/:id` builds the merged record with the id and domain of the key it read (`qr:{domain}:{id}` from the request), not the stored record's own fields. A record written straight to KV whose fields named another code or domain was written there, over another code's key or under another domain; it is now rewritten in place. Records the API wrote are unchanged, since their fields equal their key.
- **The QR id `from-route` is reserved.** `POST /api/qr` refuses it (400 `QR id is reserved: from-route`, `RESERVED_QR_IDS` in `src/routes/qr.ts`): `GET /api/qr/from-route` is the ephemeral image endpoint, so a code with that id could be created and then never read by id. A code stored before the reservation still lists, renders, updates and deletes. The OpenAPI spec documents the 400, the `create_qr` id text names the reserved id, and the User Guide's QR section mentions it.

### Docs

- **Versioning rule.** `AGENTS.md` "Versioning" now says which number moves: Semantic Versioning 2.0.0, with the public interface named (the Admin API in `openapi/bifrost-api.yaml`, the MCP tool catalogue, what a route serves) and what makes a PATCH, a MINOR and a MAJOR change; a release takes the highest of its changes.

### Tests

- `test/handlers/r2-methods.test.ts` (new): every method through the Worker, cache hit and miss, existing, missing and wildcard routes, `Range` and conditional headers, the download and unified traffic rows, the handler order (no cache or R2 read for a refused method, with a cache hit in place), and redirect and proxy routes unchanged.
- `test/handlers/r2.test.ts`: the comma-bearing tag cases; a conditional POST now gets 405 before any R2 read.
- `test/catch-all-404.test.ts` (new): the hint per host.
- `test/routes/move-source-check.test.ts`: an empty value at the lowercase key.
- `test/routes/qr-key-binding.test.ts` (new): the QR key binding and the reserved id.

---

## v1.42.4 (2026-11-13) — Dependency maintenance and security fixes; Select ellipsis; QR decoder test

**Why:** `pnpm audit` reported 8 advisories (1 high, 6 moderate, 1 low):
`hono` 4.13.14 (GHSA-h7mg-cq63-vhpq, GHSA-46wx-v44x-9hh2, GHSA-4h7h-rv7c-7m2v,
GHSA-4m76-xfj5-7975, GHSA-3gg2-335m-rxc6; fixed in 4.13.16),
`@hono/node-server` 2.1.5 through the MCP SDK (GHSA-qv5m-9pm6-hqp3,
GHSA-jpvv-r467-5p4w; fixed in 2.1.6), and `zod` 3.25.76 inside
`@cloudflare/vitest-pool-workers` (GHSA-mrhx-c7xc-m3w5, left unfixed in
v1.42.3 because every pool-workers release pins a `zod` below 4.6.6). Also the
routine minor and patch updates, a Select fix in the dashboard, and a decoder
test for QR codes with a logo. **No migration**; no API, schema or MCP tool
change.

### Security

- `hono` 4.13.14 → 4.13.18 (the Worker's router and middleware; the override
  floor moves to `>=4.13.18 <5`).
- `@hono/node-server` 2.1.5 → 2.1.7 through a selector override
  (`@hono/node-server@>=2.0.0 <2.1.7 → 2.1.7`, replacing the unbounded
  `>=1.19.13` floor). The MCP server is a local stdio server and never loads
  the SDK's HTTP transport.
- The Workers test pool moves from `@cloudflare/vitest-pool-workers` 0.18.8 to
  its renamed successor `@cloudflare/vitest-plugin` 1.7.0, which ships `zod`
  4.6.6: the old package is deprecated and every release of it carries an
  affected `zod` (tests only). The plugin is pinned exactly, with `wrangler`
  pinned to the 4.160.0 it is built against, so a plain update cannot split
  the test runtime from the CLI's `workerd`. `vitest.config.ts` imports
  `cloudflareTest` from the new package; nothing else in the suite changed.
- `pnpm audit` and `pnpm audit --prod`: no known vulnerabilities.

### Dependencies

- Root: `wrangler` (exact pin) 4.156.0 → 4.160.0 (`worker-configuration.d.ts`
  regenerated), `oxlint` 1.90.0 → 1.93.0, `oxlint-tsgolint` 7.0.2005 →
  7.0.2006, `parse5` 8.0.1 → 8.1.1.
- `admin`: `@tanstack/react-query` 5.105.0 → 5.107.1, `react-hook-form`
  7.91.0 → 7.92.0, `vite` 8.3.5 → 8.3.8, `@vitejs/plugin-react` 6.1.2 →
  6.3.0, `tailwindcss` and `@tailwindcss/vite` 4.3.3 → 4.3.5.
- **Removed:** `@tanstack/react-table` and `@hookform/resolvers` from the
  dashboard; nothing imported either.
- `shared` (dev): `jsqr` 1.4.0 (new) and `sharp` 0.35.5 (already in the
  lockfile), for the decoder test below.
- No release published less than two days before was taken.
- **Not taken:** `@biomejs/biome` 2.6 (formats YAML, so it would rewrite
  `openapi/bifrost-api.yaml`), and the majors in TODO.md (TypeScript 7,
  `vitest` 5, `@types/node` 25/26, `lucide-react` 1).

### Dashboard

- **A long value in a Select shows an ellipsis.** The trigger's value slot
  was also a flex container, and `display: flex` overrode its
  `line-clamp-1`, so a long value was cut at the border with no ellipsis. The
  slot now truncates (`truncate`, with `min-w-0` so it can shrink).
  `admin/src/components/ui/select.test.tsx` pins the classes and the slot
  structure (happy-dom compiles no Tailwind; the look was not checked in a
  browser).

### Tests

- **QR codes with a logo are decoded.** `shared/src/qr-render-scan.test.ts`
  rasterises the shared renderer's SVG with `sharp` and decodes it with
  `jsqr` across payload sizes, logo ratios 1 to 12 (square and wide
  windows), both rendered sizes and a fully opaque dark or light logo at the
  default margin, checking each plate stays inside the documented footprint;
  a block far past the error-correction budget must not decode.

---

## v1.42.3 (2026-11-02) — Dependency maintenance and security fixes

**Why:** `pnpm audit` reported 13 advisories (8 high, 5 moderate): `undici`
7.29.1 through `@cloudflare/vitest-pool-workers` > `miniflare`
(GHSA-xjj6-f33q-929c, GHSA-4w7w-5xrc-9h26, GHSA-2m5v-pch6-74hx,
GHSA-qrxm-fqhp-jwvm, GHSA-4qv8-2p9j-2685, GHSA-f72v-6w45-q472,
GHSA-9fm3-97px-rjf6, GHSA-55wc-3pg8-jfw6), `happy-dom` 20.14.6
(GHSA-834v-8h66-3h79, GHSA-c8p4-j97h-3vg8), `body-parser` 2.3.0 and
`ip-address` 10.7.3 through the MCP SDK's HTTP stack (GHSA-27r3-jxmh-p828,
GHSA-rxp7-6hxx-x8q5), and `zod` 3.25.76 inside
`@cloudflare/vitest-pool-workers` (GHSA-mrhx-c7xc-m3w5). None is reachable in
a deployment: `undici`, `happy-dom` and the pool's `zod` run only in tests,
and the MCP server is a local stdio server that never loads the SDK's HTTP
transport. Also the routine minor and patch updates. **No migration**; no
API, schema, MCP tool or behaviour change.

### Security

- Root overrides: `undici@>=7.0.0 <7.30.1 → 7.30.1` (was `<7.29.1 → 7.29.1`),
  `ip-address@<=10.7.3 → 10.7.4` (was `<=10.7.0 → 10.7.3`), and a new
  `body-parser@>=2.0.0 <2.4.0 → 2.4.0`.
- `happy-dom` 20.14.6 → 21.0.4 (`admin`, dev only; a major, taken because
  every 20.x release is affected; the dashboard suite passes unchanged).
- The `path-to-regexp` override gains a ceiling (`>=8.4.0 <9`): unbounded, it
  floated `router`'s `^8.0.0` dependency to 9.0.0 on a refresh.
- **Not fixed:** `zod` 3.25.76 (GHSA-mrhx-c7xc-m3w5, high) is pinned exactly
  by `@cloudflare/vitest-pool-workers` 0.18.8 and patched only in 4.6.6; it
  runs only in tests. `pnpm audit --prod`: no known vulnerabilities.

### Dependencies

- Root: `hono` 4.13.13 → 4.13.14, `pako` (exact pin) 3.0.2 → 3.0.3,
  `wrangler` (exact pin) 4.151.2 → 4.156.0 (`worker-configuration.d.ts`
  regenerated), `oxlint` 1.89.0 → 1.90.0, `oxlint-tsgolint` 7.0.2004 →
  7.0.2005.
- `admin`: `react-router` 8.5.0 → 8.5.1, `@tanstack/react-query` 5.104.5 →
  5.105.0, `react-hook-form` 7.90.0 → 7.91.0, `lucide-react` 0.575.0 →
  0.577.0, `vite` 8.3.4 → 8.3.5.
- `mcp`: `@modelcontextprotocol/sdk` 1.32.1 → 1.32.2.
- No release published less than two days before was taken
  (`--config.minimumReleaseAge=2880`).
- **Not taken:** `@biomejs/biome` 2.6 (it starts formatting YAML, which would
  rewrite `openapi/bifrost-api.yaml`; its own change), and the majors already
  in TODO.md (TypeScript 7, `vitest` 5, `@types/node` 25/26, `lucide-react` 1,
  `@tanstack/react-table` 9, `@hookform/resolvers` 6).

---

## v1.42.2 (2026-10-21) — Dependency maintenance and security fixes; the dashboard image upgrades its CA bundle

**Why:** `pnpm audit` reported 13 advisories (5 high, 8 moderate):
`@modelcontextprotocol/sdk` 1.31.0 (GHSA-22jm-h49p-29qw, GHSA-46jr-4wx8-v453,
GHSA-6prh-2h8m-c8cw, GHSA-rvq5-wwqv-78pq) and `vite` 8.3.2 and 7.3.5 through
`launch-editor` (GHSA-587h-7wmj-h5pm, GHSA-r825-w8mm-5pxw,
GHSA-698v-4r3x-3vcv). None is reachable in a deployment: the MCP server is a
local stdio server and uses none of the affected HTTP transport, OAuth or
tasks code, and `vite` and `launch-editor` run only in development and tests.
Separately, on 20 October eight eMudhra intermediate CA keys were found to be
trivially recoverable, so certificates chaining to `emSign ECC Root CA - G3`,
or to the cross-signed copies under `AAA Certificate Services`, can be forged
until a client distrusts them. The dashboard's `/api` proxy verifies the
Worker's certificate against the image's CA bundle, which this release makes
sure is current. Also the routine minor and patch updates within the declared
ranges. **No migration**; no API, schema, MCP tool or behaviour change.

### Security

- `@modelcontextprotocol/sdk` 1.31.0 → 1.32.1 (`mcp`).
- `vite` 8.3.2 → 8.3.4 (`admin`); the root override for the 7.x line
  `vitest` resolves moves from `vite@>=7.0.0 <7.3.5 → 7.3.5` to
  `vite@>=7.0.0 <7.3.7 → 7.3.7`. `pnpm audit`: no known vulnerabilities.
- **Dashboard image CA bundle:** `admin/Dockerfile.tailscale` now runs
  `apk add --upgrade ca-certificates` (`apk add` leaves an already installed
  package at the base image's version), so every image build takes the newest
  `ca-certificates` in its Alpine branch, the one that distrusts the eMudhra
  roots (Alpine `20261020-r0`) once the branch carries it. Rebuild and
  redeploy a running dashboard to pick it up.

### Dependencies

- Root: `hono` 4.13.12 → 4.13.13, `drizzle-orm` 0.45.3 → 0.45.4, `zod`
  4.6.5 → 4.6.7, `wrangler` (exact pin) 4.146.0 → 4.151.2 (workerd
  1.20261019.1; `worker-configuration.d.ts` regenerated), `oxlint` 1.86.0 →
  1.89.0, `oxlint-tsgolint` 7.0.2003 → 7.0.2004, `vitest` and both coverage
  providers 4.1.11 → 4.1.12. `pako` stays exactly 3.0.2.
- `admin`: React and React DOM 19.3.0 → 19.3.1, `react-router` 8.4.0 →
  8.5.0, `@tanstack/react-query` 5.104.0 → 5.104.5, `react-hook-form` 7.89.0
  → 7.90.0, `@hookform/resolvers` 5.9.1 → 5.9.2, the Radix primitives
  (`react-alert-dialog` 1.2.1, `react-dialog` 1.3.1, `react-dropdown-menu`
  2.2.1, `react-label` 2.1.17, `react-select` 2.4.1, `react-separator` 1.2.0,
  `react-slot` 1.5.0, `react-switch` 1.4.1, `react-tabs` 1.2.1,
  `react-tooltip` 1.4.1), `@vitejs/plugin-react` 6.1.1 → 6.1.2, `happy-dom`
  20.14.5 → 20.14.6.
- `@types/node` 24.19.1 → 24.19.2 (`admin`, `mcp`, `shared`).
- No release published less than a day before was taken
  (`pnpm update --config.minimum-release-age=1440`).
- **Not taken (major versions, each its own change):** TypeScript 7,
  `vitest` 5 (needs a `@cloudflare/vitest-pool-workers` that supports it),
  `@types/node` 25 and 26 (the runtime is Node 24), `lucide-react` 1,
  `@tanstack/react-table` 9, `@hookform/resolvers` 6 and `happy-dom` 21.
  Recorded in TODO.md.

### Also in this release

- **TODO.md** (P2) records the eMudhra follow-ups: take the first Node.js 24
  release that blocks the eight keys (Node 24.22.0's bundled root store still
  holds `emSign ECC Root CA - G3`; the MCP server and `wrangler` run on
  Node), and confirm a redeployed dashboard image carries the fixed
  `ca-certificates`; (P3) the major upgrades above.

---

## v1.42.1 (2026-10-16) — QR codes encode real UTF-8, so emoji codes render and scan

**Why:** the QR renderer's library, qrcode-svg 1.1.0, did not write real
UTF-8. It encoded each UTF-16 unit on its own, so an emoji became six CESU-8
bytes (`ED A0 BD ED B8 80`) instead of its four UTF-8 bytes (`F0 9F 98 80`),
and U+0080 and U+0800 took the wrong branch (`>` where `>=` was needed:
U+0080 was written as one byte). It also sized the symbol from an `encodeURI`
length that differed from the bytes it wrote, so a short emoji card could
throw `code length overflow`, which the image route answered with a 500, and
a lone surrogate passed the write rules and then made every render of that
code throw `URIError`. **No migration**; no API shape, MCP tool or
stored-record change.

### QR rendering

- **Real UTF-8 for every QR type.** The pnpm patch
  `patches/qrcode-svg-1.1.0.patch` (still on `lib/qrcode.js`, the entry point
  the Worker and the dashboard bundle) keeps its v1.42.0 removal of the
  byte-order mark and now makes `QR8bitByte` encode with `TextEncoder`, its
  length and `write` using those bytes, and sizes the symbol
  (`_getUTF8Length`) from the same UTF-8 byte count. `pnpm-lock.yaml` records
  the new patch hash.
- **ASCII and other BMP text are unchanged.** The sizing keeps the library's
  own 3-byte allowance, so ASCII sizes and renders byte for byte as before:
  the `qr-render-bom.test.ts` SHA-256 pins pass unchanged. Content with emoji
  or other characters beyond U+FFFF, or with U+0080 or U+0800, now encodes
  its real UTF-8 bytes. Such a code saved before this release keeps its
  record and renders correctly from now on, so its image changes; a copy
  already printed or downloaded keeps the old bytes and should be downloaded
  again, and a dashboard tab on an older bundle previews the old bytes until
  it is reloaded.
- **A stored lone surrogate renders, as U+FFFD.** `TextEncoder` replaces it,
  so the image route and the dashboard preview no longer throw.

### Write rule

- **Payload text must be valid Unicode.** Every text-bearing payload field of
  every type (url; text; Wi-Fi SSID, password, identity and anonymous
  identity; every contact-card field, phone number and address part, the
  legacy name and phone included) refuses an unpaired surrogate on create
  and update with the fixed message "Text must be valid Unicode (it holds an
  unpaired surrogate character)" (`QR_TEXT_MALFORMED_MESSAGE`,
  `shared/src/qr.ts`). The test is `hasLoneSurrogate`
  (`shared/src/text-scan.ts`), a linear scan:
  `String.prototype.isWellFormed` is not in the dashboard's build target. The
  url, text and Wi-Fi payload schemas are now built like the contact card's,
  once for writes and once for stored records (`buildPayloadSchemas`), and
  stored records stay tolerant (read never refuses). The REST API, the MCP
  server (it writes through it) and the dashboard's own pre-save check
  (`CreateQRInputSchema` and `QR_PAYLOAD_SCHEMAS`) all apply it.
- **The refusal names the field.** `qrIssueMessage` (`shared/src/qr.ts`)
  appends the field to that message from the issue path's names and indexes
  only, never a value, for example "… (field: address.city)" or "(field:
  phones.0.number)"; every other validation message is unchanged. The create
  and update handlers in `src/routes/qr.ts` and the dashboard's pre-save
  check use it, and the MCP server, which writes through the REST API, gets
  the same text.
- **A stored record holding one can be edited in the dashboard.** An edit
  that changes the payload resends all of it, so an untouched field holding
  an unpaired surrogate would be refused. The edit form now opens stored
  payload text through `replaceLoneSurrogates` (`shared/src/text-scan.ts`, a
  linear scan that writes U+FFFD for each one, as `TextEncoder` does), so it
  shows what the code encodes and a changed payload passes the write rule.
  An edit that leaves the payload alone (description, tags or design) sends
  no payload and keeps the record as stored.

### Tests

- `shared/src/qr-render-utf8.test.ts` (new): an emoji text and an emoji
  contact card write exactly their UTF-8 bytes (captured from the library's
  `write`); U+007F, U+0080, U+07FF, U+0800, U+FFFF, U+10000 and U+10FFFF
  encode correctly; five emoji fit version 2 at EC M (the old encoder wrote
  30 bytes into 26 and threw); an emoji card that exactly fills version 10 at
  EC M renders there and one byte more moves to version 11; content is sized
  from its UTF-8 byte count; a stored lone surrogate renders as U+FFFD
  without throwing.
- `shared/src/qr.test.ts`: every text-bearing field of every type refuses a
  lone high surrogate, a lone low one, a reversed pair and a trailing high
  surrogate with the fixed message (also through `CreateQRInputSchema`),
  accepts an emoji, and the stored schemas and `parseStoredQR` still read
  them; `qrIssueMessage` names the field and echoes no value.
  `shared/src/text-scan.test.ts` (new): `hasLoneSurrogate` agrees with
  `encodeURIComponent`, and `replaceLoneSurrogates` with a `TextEncoder`
  round trip, on every short string of surrogates.
  `test/routes/qr-utf8.test.ts` (new): create and update of each type refuse
  one with a 400 carrying the message; an emoji card creates and renders; a
  stored record holding one reads, renders as U+FFFD and accepts a
  description edit; a refusal names its contact-card field on create
  (`address.city`) and update (`phones.0.number`), never its value.
  `admin/src/lib/qr-form-state.test.ts`: a stored payload holding one opens
  with U+FFFD in every text field, and an edit of another field sends a
  payload the write schema accepts.

### Upgrading

- **Rollback:** going back to v1.42.0 brings back the `code length overflow`
  500 for emoji codes saved under v1.42.1 (their records stay readable).
  Records saved before v1.42.1 may hold an unpaired surrogate (earlier
  releases accepted one, and v1.42.1 deliberately keeps such records
  readable): v1.42.1 renders it as U+FFFD, and a rollback brings back the
  `URIError` on every render of such a record. v1.42.1 refuses new ones.

### Also in this release

- **TODO.md:** closes the v1.42.0 residuals on the encoder and on lone
  surrogates in contact cards, and records four v1.42.1 residuals (route
  paths still accept unpaired surrogates, the write rule lives in the length
  helper, two tests read the library's internals, and each render encodes
  the content twice).
- **AGENTS.md** (QR Codes) records the real-UTF-8 patch, why the 3-byte
  allowance must stay, the write rule, the named field and the edit form's
  U+FFFD.

## v1.42.0 (2026-10-15) — Contact card QR codes as vCard 3.0; no byte-order mark

**Why:** the dashboard's Contact card wrote MECARD, whose escaping put a
backslash into website links (`https\://…`), took one phone number, no
address and one name string, while phones import a vCard 3.0 as a contact.
Separately, the QR library put a UTF-8 byte-order mark before any non-ASCII
content, so a card with an accented name did not start with `BEGIN:VCARD` and
some scanners read it as plain text. This release upgrades the `vcard` type
in place. **No migration**; no route, auth or storage change.

### Contact cards (API, MCP and dashboard)

- **Encoded as vCard 3.0** (RFC 2426) in the structure phones were tested
  with: CRLF line ends, no folding, nothing after `END:VCARD`; lines N, FN,
  ORG, TITLE, TEL…, EMAIL, URL and ADR; text values escaped (`\\`, `\;`, `\,`,
  and a line break as `\n`), while the website, TEL and EMAIL are written
  unescaped. `serializeVcard` (`shared/src/qr.ts`); golden vectors from a
  reference generator for invented cards in `shared/src/qr-vcard.test.ts`.
  MECARD escaping (`escapeMecard`) stays for Wi-Fi only.
- **New fields** on the `vcard` payload: `firstName`, `surname`,
  `displayName` (FN; default "First Surname"), `org`, `title`, up to 3
  `phones` of `{number, type}`, `email`, `url` (a bare domain is encoded as
  `https://<domain>`) and `address` `{street, city, region, postcode,
  country}`. Every field is at most 128 characters, and at least one name
  field is required. Phone types: `work` (the person's own number; the first
  is `TEL;TYPE=WORK,VOICE,PREF`, any further one `TEL;TYPE=WORK,VOICE`),
  `main` (the office line, `TEL;TYPE=WORK,MAIN`), `cell` and `fax`.
- **Legacy fields still accepted on read and write.** `name` becomes FN and
  the given part of N; `phone` a `TEL;TYPE=WORK,VOICE` line; each is refused
  beside a filled field that replaces it, on write and on read: no release
  writes such a card, and the editor cannot open one faithfully, so a stored
  one is listed as unreadable (Delete only) rather than encoded with a
  guessed precedence. A blank `phones` entry is no conflict: a stored legacy
  phone beside it reads, and the editor opens it as a Work number.
  Every record an earlier release wrote through the API still reads,
  lists, renders (now as vCard 3.0) and keeps its payload when only its
  description, tags or design are edited. A contact card written straight
  to KV with a now-known key (`firstName`, `surname`, `displayName`,
  `phones`, `address`) beside the legacy `name`, or with such a key of the
  wrong type, is refused. A stored legacy name that is blank
  still counts as the name, so such a card stays readable; a write needs a
  filled one.
- **Write rules.** A website, phone number (also the legacy phone) or email
  holding a line break or other control character is refused at write (they
  are not escaped), as is a blank phone number; every other text field
  refuses control characters other than CR and LF, which are escaped as `\n`.
  None of these rules applies to a stored record (`StoredVcardPayloadSchema`, read through
  `STORED_QR_PAYLOAD_SCHEMAS`), whose control characters are dropped and
  whose blank phone numbers are left out when it is encoded. The 1,024-byte serialised-payload guard is
  unchanged. A stored card's address and phone entries keep only their known
  keys, as its top-level fields do.
- **Search** (the QR list, MCP `list_qrs` and the dashboard's QR store) also
  matches a contact card's shown name and its first name and surname as one
  field (`qrSearchFields`); nothing else of a payload is searched.
- **MCP:** the `create_qr` and `update_qr` payload descriptions list the
  vCard fields, one text for the tool catalogue and the Zod tool schemas
  (`CREATE_QR_PAYLOAD_DESCRIPTION`, `UPDATE_QR_PAYLOAD_DESCRIPTION`).

### Dashboard

- **Contact card form:** first name, surname, display name, company, title,
  phone rows (up to three, each with a type; a second row defaults to Office
  line; each row keeps its own state when another is removed), email, website
  and a work address, with a live preview (once a name is entered) and the
  encoded size against the 1,024-byte guard. The Reference is suggested from
  the card's name. Editing a legacy card shows its name as the first name and
  its phone as a Work number, every field without control characters; it is
  saved in the new fields only when the card itself changes, and until then
  the preview shows the stored card as it encodes.
- **User guide** (QR codes): contact cards, its facts read from the shared
  constants.

### No byte-order mark

- **qrcode-svg 1.1.0 is patched** (`patches/qrcode-svg-1.1.0.patch` under
  `pnpm.patchedDependencies`) to drop the five-line block in `lib/qrcode.js`
  that put `EF BB BF` before non-ASCII content, so an accented contact card
  starts with `BEGIN:VCARD` at byte 0. ASCII content renders byte for byte as
  before (`shared/src/qr-render-bom.test.ts` pins the unpatched library's
  SVG hashes). Both dashboard Dockerfiles copy `patches/` before
  `pnpm install`.

### Upgrading

- **Rollback:** a contact card saved with the new name fields (`firstName`,
  `surname`, `displayName`) is unreadable to v1.41.x: it is listed as
  unreadable (nothing is deleted unless someone deletes it) and reads again
  once v1.42.0 is redeployed. A card saved with the legacy `name` plus
  `phones` or `address` reads on v1.41.x as a name-only MECARD without those
  fields, and any v1.41.x update to it, even a description-only one,
  permanently erases them: do not edit such cards while rolled back. Cards
  written in the legacy shape alone stay readable on both. A dashboard tab
  still running an older bundle needs a reload.
- **A forked deployment's own Docker build** that copies only the manifests
  before `pnpm install` must copy `patches/` too, or the install fails.

## v1.41.2 (2026-10-09) — Review fixes to the route store

**Why:** three more review rounds of v1.41.1's store of this session's own
route write answers (`admin/src/lib/route-pending.ts`) found defects. Expiry
coalesced entries due up to 5 s AFTER the batch ran, so an entry could lose
up to 5 s of its 90 s; it was timed by the wall clock alone; its listener was
registered by each route query's mount, so a batch due while none was
mounted was dropped with nothing refetched; a query fetching at the mark
counted as refreshed after two data writes, which the expiry's refetch never
makes and a write's own lagging refetch could supply; and a second batch's
refetch cancelled an earlier batch's slow one and sent it again. A route
write the Worker answered 2xx without a route was a synthetic 400, read as a
definite refusal (a delete's `success: false` was taken as a delete), and the
Routes page called a write that may have landed "Failed to …" and kept its
dialog open. The Routes page's admission snapshot read the store's live map,
so one render's snapshot changed under it, and a toggle from an older render
was not checked at click time. **No clock ever orders two writes**, as in
v1.41.1: versions are compared for equality only, and a refresh is decided
by counting data writes, never by a clock. Also on the Worker: the
ordinary route delete was the one write that did not refuse a path that
does not round-trip, so `DELETE ?path=/p?x` normalised to `/p` and deleted
that live route, and a listed legacy key not in normalised form (`/Promo`)
likewise deleted the live `/promo`; both are now refused. **No migration.**
No request or answer shape changes, but the ordinary delete now refuses
those paths (Upgrading).

### Upgrading

- **`DELETE /api/routes` (without `recover=invalid`) refuses a path that does
  not round-trip** (`?`, `#`, a `%` surviving one decode, a control
  character): 400 `{ success: false, error: "Route path must not contain ? or
  #, or a double-encoded %" }` (or the control-character message), and
  nothing is deleted, as create, update, migrate and transfer already refuse
  it (`RoutePathSchema`). Before, the path was normalised and the route at
  the normalised key was deleted (`/p?x` deleted `/p`). An external caller
  quoting such a path must use the exact-key recovery
  (`recover=invalid`, only for a record that cannot be read) or the KV
  console. The OpenAPI document lists the 400.
- **`DELETE /api/routes` (without `recover=invalid`) refuses a path not in
  normalised form when a record is stored at that exact key**, readable or
  not: 409 `{ success: false, error: "ROUTE_KEY_NOT_NORMALIZED", message }`,
  the message naming the normalised path the delete would have reached, and
  nothing is deleted, purged or audited. Before, `DELETE ?path=/Promo` with a
  legacy `/Promo` record beside a live `/promo` deleted `/promo`. With
  nothing stored at the exact key the path is still normalised (`/promo/`
  deletes `/promo`), and an already-normalised path is read once, as before.
  An unreadable legacy record is removed with `recover=invalid`; a readable
  one cannot be deleted at its own key through the API
  (`POST /api/routes/normalize-case` re-keys a capitalised one whose
  lower-case path is free, after which the ordinary delete reaches it). The
  OpenAPI document lists the 409.

### Worker

- **The ordinary route delete refuses a path that does not round-trip**
  (`src/routes/admin.ts`, after the domain check and the recovery branch, the
  same 400 shape as transfer's), so a legacy listed path never reaches the
  live route it normalises to. The recovery delete keeps addressing the
  exact stored key, unvalidated. The dashboard's Delete on such a row now
  says "Failed to delete route: …" and leaves the store as it was.
- **The ordinary route delete never reaches another live route.** When the
  path is not in normalised form (`normalizePath(path) !== path`) and a record
  is stored at the exact raw key (`getRouteAtExactKey`, readable or not), it
  answers 409 `ROUTE_KEY_NOT_NORMALIZED` (`routeKeyNotNormalizedMessage`)
  instead of deleting the route at the normalised key. An already-normalised
  path takes no extra read.

### Dashboard

- **Expiry never shortens protection, and runs whatever is mounted.** Once
  the first entry is 90 s old, the expiry waits 5 s more
  (`PENDING_ROUTE_EXPIRY_WINDOW_MS`) and takes every entry due by then, so
  each entry is held 90 to 95 s and a burst still ends in one refetch. The
  expiry listener is registered once at the app root for the app's query
  client (`useRouteExpiry(queryClient)` in `admin/src/App.tsx`,
  `registerRouteExpiry` in `use-routes.ts`), no longer by each route query's
  mount, and a batch with no listener registered is kept and retried 30 s
  later, never dropped unrefreshed. An entry is due when EITHER clock has
  run its TTL (`PendingRouteClock`, both injectable for tests): the monotonic
  elapsed time (`monotonicNow`: `performance.now()`, `Date.now()` only where
  `performance` is unavailable), so a wall clock set back never stretches
  the hold, or the wall-clock elapsed time (only when positive), so a
  device's sleep, which can pause the monotonic clock, does not either. A
  wall clock set forward can bring an expiry early; the batch is still
  dropped only once its refetch has refreshed.
- **A query fetching when the expiry began is never counted refreshed.**
  `routeQueriesRefreshed` answers refreshed only when each active route query
  was idle at its mark, has no error, and its data was written at least once
  since; the expiry's refetch joins a fetch already in flight
  (`invalidateQueries(…, { cancelRefetch: false })`), so an earlier batch's
  slow refetch is never cancelled and sent again, and such a query's batch is
  retried 30 s later.
- **A route write answered 2xx without a route is uncertain.** One check,
  `confirmRouteWrite` in `admin/src/lib/api-client.ts`, for all six route
  writes (create, update, migration, transfer, delete, and the recovery
  delete): a 2xx with `success: false` or no route throws an `ApiError` with
  status 0 (`UNCONFIRMED_ANSWER_STATUS`), which reads as uncertain, not a
  synthetic 400; a delete's `success: false` is no longer taken as a delete.
  The QR editor's route create then marks its retry for the read-back, as for
  a create with no answer.
- **One predicate for "the write may have landed".** `isUncertainAnswer`
  (`admin/src/lib/api-error.ts`) is anything but an `ApiError` with a 4xx
  status or a `RouteWriteRefusedError`, the one marker for a write refused
  before any request, which `RouteWritePendingError` and the new
  `RouteWriteDomainError` (a write naming no domain) extend. The route hooks'
  `settleFailure`, the Routes page and the QR page (three copies of the 4xx
  check before) use it; a refused write leaves the store untouched.
- **The Routes page says when a write could not be confirmed.** A create,
  update, toggle, delete, migration or transfer with no definite answer
  toasts "Could not confirm the …: it may have gone through. The list is
  reloading." (`routeWriteFailureText`, `admin/src/lib/route-write-outcome.ts`)
  instead of "Failed to …", and an uncertain create, update, delete,
  migration or transfer closes its dialog (a reopen reads the refetched
  route); a definite 4xx, and a write refused before any request, keep the
  "Failed to …" text and the dialogs as they were (a write naming no domain
  is a `RouteWriteDomainError`, so it keeps "Failed to …").
- **Dialogs and row actions.** A migration is refused when the store holds a
  `live` entry at its destination (this session created or moved a route
  there within the 90 s, possibly before the confirmation opened): it sends
  nothing, closes, and says "A route already exists at <path>. Reopen it to
  choose another path." (A destination at the source's own key, another
  spelling of its path, is left to the Worker, which refuses it as the same
  path.) The admission snapshot is frozen at its version (it
  holds its own copy of the held keys) and says whether anything is held
  (`isEmpty`, so a row's check normalises no path when nothing is); the page
  renders disabled actions from the snapshot it subscribed to, while a row
  click, Edit, Enable/Disable and Delete, and an unreadable row's Delete,
  read the store's live snapshot when clicked, so a handler from an older
  render never opens or writes a held route. The check lives in the page's
  openers and toggle (`openEditor`, `openDelete`, `toggleIfFree`, through
  `refuseIfHeld`), one place for every entry point, and a refused click
  toasts the hooks' own "Another change to this route is still saving"
  rather than doing nothing.
- **One resolution of a write's domain on the Routes page.** `writeDomainOf`
  (`writeDomain` in `admin/src/lib/route-write-domain.ts`, which
  `requireWriteDomain` now uses) serves the held-route checks, the
  changed-while-open check, the migration destination's generation and its
  own-route check, so each reads the key the write will hold (an empty
  domain falls back to the page's domain, as the write does; they used
  `??`, which kept it).
- **One failure path for the dialogs' writes.** `onWriteFailure` in
  `admin/src/pages/routes.tsx` serves create, update, delete, migration and
  transfer, with the same behaviour as before (uncertain: close and "Could
  not confirm …"; a credential refusal: the confirmation; a definite
  refusal: "Failed to …" with the dialogs as they were), and a migration
  that names no domain says so through `routeWriteFailureText`.
- A migration's answer is recorded as the old key gone and the moved route
  live, always: the branch for a move to the same key is gone (the Worker
  refuses a move to the same normalised path with a 400).
- Already in place before this release: keys by the Worker's path, the
  uncertain-create read-back, dialog staleness by equality, projected totals.

### TODO.md

- Adds "v1.41.2 residuals" (P3): QR create and update still read a 2xx
  without a record as a refusal; a request blocked before reaching the
  Worker is classed uncertain, and dropping a failed write's held entries
  discards an earlier confirmed own answer at that key, so the refetch can
  show an older row while KV lags (an edit from it meets a 409, which heals
  it); the store exposes live readers (`isPending`, `project`) beside the
  frozen snapshots, which a render-time caller would bypass; an uncertain
  create or edit closes its dialog, so input typed before a request that
  never left the browser is lost, and the Routes page create does not pass
  `afterUncertainAnswer`, so a retyped retry of a create that landed meets
  409 "already exists" rather than a read-back. Corrects the
  v1.41.1 residual on legacy stored paths that do not round-trip: every
  ordinary write, the delete included since this release, refuses such a
  path (no write at another key), so such a route cannot be managed through
  ordinary writes; only the recovery delete addresses a stored key exactly,
  and an ordinary delete never reaches another route (a non-normalised path
  with a record at its exact key is refused, 409). Updates the expiry residuals for the
  joined refetch (a listing fetch that never answers holds every later
  batch).

## v1.41.1 (2026-10-09) — The route cache as a store of this session's own writes; QR deletes recorded before they answer

**Why:** v1.41.0's review residuals, and defects a further review of the
same designs found. The dashboard patched
every cached route listing after a write, letting an answer replace a row
only when that row was exactly the version the write superseded. That rule
failed when listings held different versions of one route (a by-target
answer or a prefetch older than the page), when a change was reverted (the
answer's identity matched an older cached row again), on the recovery delete
and on Storage's by-target rows, and a write started while another write of
the same route was in flight could race it. On the Worker, a QR delete
recorded its tombstone in D1 after its answer, so a listing made straight
after the 200, at a KV location still serving the code, merged the deleted
code back; a delete whose own KV read was stale (an older incarnation)
tombstoned that one and left the live incarnation listed; and an unreadable
record's delete wrote nothing, while the listing merged an unreadable read as
its minimal row with no incarnation check. **No clock ever orders two
writes**, as in v1.41.0: everything is decided by identity (equality, never
order), and what is ambiguous is left to the refetch or the next listing.
**No migration** (the per-incarnation table `qr_recent`, migration `0013`, is
used as it is). No API wire change.

### Dashboard

- **The route cache is a store of this session's own write answers**
  (`admin/src/lib/route-pending.ts`, modelled on the QR store
  `qr-pending.ts`). The cache patching is gone (`applyRouteSaved`,
  `applyRouteMigrated`, `applyRouteRemoved`, `applyRouteTransferred`,
  `cachedRouteVersion` and the synthetic by-target listing), and so is
  `reloadChangedRoute`. The query cache now holds the RAW server listings, and
  every route query (`useRoutes`, `useSearchRoutes`, Storage's
  `useRoutesByTarget`, and the Routes page's cross-domain duplicate-target
  map over the prefetches) shows its listing through the store in `select`.
  Per domain AND key path the store holds what the last own write there
  answered: the route (an update, toggle, create, or the destination of a
  migration or transfer), gone (a delete, the source of a migration or
  transfer) or gone-unreadable (a recovery delete). **Keys are the
  Worker's, and say which path built them** (`RouteStoreKey`): a path as a
  write REQUEST names it is normalised once with `normalizeRoutePath` from
  `@bifrost/shared` (the Worker's own `normalizePath`), as the Worker
  normalises it into the key it stores or addresses (`keyOfInput`: a write's
  admission, the key a delete or a migration's source marks gone, and the
  migration confirmation's destination), so `/Promo/` and `/promo` are one
  route; a path as STORED (a listed row's, a write answer's, an unreadable
  record's exact key, which the recovery delete addresses) is used as is
  (`keyOfStored`), because `normalizeRoutePath` is not idempotent (`/p%3Fx`
  is stored as `/p?x`, which would normalise again to `/p`, another route).
  A row whose key holds a route shows it (keeping the row's own `domain`
  field); a gone key's rows are dropped; a gone-unreadable key leaves a
  readable row at the same key as it is; an unreadable row is dropped
  whenever its exact key holds any entry (so a create after a recovery delete
  keeps the stale unreadable row hidden). A
  by-target answer also drops a saved route that no longer serves its object,
  by the Worker's own match (`routeR2ObjectId` in `@bifrost/shared`, which
  `findRoutesByR2Target` now uses too), and a search listing one its search
  no longer matches, by the shared matcher the Worker's list handler ranks by
  (`matchesRouteSearch`, the domain counted in the all-domains list only, as
  on the Worker). Nothing is added (a new row shows on the refetch). A
  listing's `total` drops by the rows the store hid, readable and
  unreadable (the Worker's total counts both; never below 0), so "Showing 9
  of 10" after an own delete reads 9 of 9; offsets and `hasMore` stay the
  server's. The store is fed only by
  this session's answers, never by listing rows, and each answer overwrites
  its key's entry; an `updatedAt` is compared for equality only. A create
  retried after an uncertain answer that adopts the existing route it reads
  back records it only when the key holds no entry: a read may lag, and an
  entry there (live or gone) is this session's own later answer. Whether a
  create adopted its route from that read travels in the mutation's result
  (`{ route, readBack }`, `CreatedRoute`), never in state closed over by one
  render's options: TanStack Query hands a pending mutation each newer
  render's options, so `onSuccess` can run from options other than the ones
  that sent it. A write changing several keys (a migration, a transfer)
  records its answer in one `apply`, so every listing re-projects once per
  answer, and a listing's search matcher is built once per search and domain
  (`useMemo`), not on every projection.
- **An entry ends** at its expiry, at a later own write there, when a write
  holding it fails with no definite answer, or when the server refuses
  exactly its version. **Expiry touches only what is on screen, and keeps
  the protection until every route query on screen has refreshed:** 90 s
  after the answer (`PENDING_ROUTE_TTL_MS`), the entries due within 5 s of
  the first due one (`PENDING_ROUTE_EXPIRY_WINDOW_MS`) are marked expiring
  (still shown, still read by the dialogs), and the store's expiry listener
  runs once for the batch. It REMOVES every inactive route query
  (`removeQueries` with `type: 'inactive'`: a closed search, Storage's
  unmounted by-target answer, the other domains' prefetches), so no
  unwatched cache can show the rows cached while KV lagged, keep the batch
  waiting on a refetch nobody sees, or be kept alive by one; a query mounted
  again fetches anew. It then marks each active route query
  (`markActiveRouteQueries`: its `dataUpdateCount`, and whether a fetch was
  in flight), refetches the active ones (`refetchType: 'active'`), and
  answers refreshed only when each has no error and its data was written
  once more since the mark, or twice when a fetch was already in flight
  (`routeQueriesRefreshed`): a fetch in flight when the expiry began may
  have been sent while KV lagged, and the refetch reuses its promise. **No
  clock decides it:** the count replaces a comparison of `dataUpdatedAt` with
  the tab's clock, and the listener takes no clock reading. Only then is the
  batch dropped; otherwise (no network, an error answer, a fetch paused
  offline or in flight) it stays shown and is tried again 30 s later
  (`PENDING_ROUTE_EXPIRY_RETRY_MS`), so a watched query whose refetch keeps
  failing keeps the batch for as long as it fails. A newer own answer at an
  expiring key replaces it and is kept. So a burst of writes ends in one
  refetch, and what shows afterwards is the refetch's result, which still
  lags when KV lags beyond the 90 s. **A failed
  write:** a failure that is not a definite answer (no answer, a 5xx, an
  unreadable body: anything but an `ApiError` with a 4xx status) may have
  landed, so the store drops its entry at every key the write held and every
  route query is refetched (a delete, then a re-create answered 502: the gone
  entry is dropped and the refetch decides). It does not move those keys'
  generations: the failure is no answer, and its own retry (a migration
  answered 502, confirmed again) is sent, while the server's own checks (the
  precondition, the destination's existence) guard a write that did land. A
  409 `ROUTE_SOURCE_CHANGED` forgets the entry only when the
  refused request's `expectedUpdatedAt` equals the entry's `updatedAt` (an
  editor opened on an older copy leaves this session's answer), and
  refetches; each hook passes the version it sent, and a toggle sends none,
  so a 409 to a toggle never forgets. A 404 only refetches: the Worker
  answers a missing route with a bare `Route not found` text and no code, as
  an unknown endpoint or a proxy may answer 404, so a 404 never marks a
  route gone (`isNotFoundError` now narrows to a 404 `ApiError` only, so a
  `false` answer never narrows an `ApiError` away). Any other 4xx leaves the
  store alone, and a write refused before any request (below) changes
  nothing.
- **One write at a time per route, across every route a write affects.**
  Each route write acquires, in `onMutate`, EVERY key it affects (a create,
  update, toggle or delete its own; a migration its old AND new path; a
  transfer its source AND destination domain), atomically: when another
  write of this session holds any of them it acquires nothing and fails with
  `RouteWritePendingError` before any request, and the page's error toast
  says "Another change to this route is still saving"; `onSettled` releases
  only that write's own keys. The writes in flight are their own snapshot,
  apart from the answers', so a write starting or settling re-runs no
  listing; the Routes page reads that snapshot to disable a held row's Edit,
  Enable/Disable and Delete (and an unreadable row's Delete, by its exact
  key) and the editor's save. The QR editor treats such a refusal as nothing
  sent: it neither sets nor clears its retry's "uncertain answer" mark, and
  shows the refusal. That mark is the Worker's key for the new route's path
  (`keyOfInput`), so a retry at another spelling of the same route
  (`/caf%C3%A9`, then `/café`) is marked as a retry too.
- **A dialog that would act on a replaced version sends nothing.** At
  submit, the route editor and the migration confirmation (its source) read
  the store's entry for the route: when it is gone, or live with an
  `updatedAt` other than the one the dialog opened on (equality only), they
  send nothing, close, and say "This route changed while it was open.
  Reopen it to edit the current version." This holds however the editor
  opened, from the list, Storage's "View in Routes" or the QR page's "View
  route" toast (a toast holding the version the QR editor created, clicked
  after a toggle answered another). A gone-unreadable entry is ignored here:
  it says nothing about a readable route at that key (an unreadable `/promo`
  recovered, then a readable `/promo` written, edits as usual). The
  migration's destination keeps the generation captured when its
  confirmation opened, of the typed path normalised once (the key the
  migration's own answer bumps); it moves whenever an own answer changes that
  key: an own write landing there since sends nothing. Otherwise a route reopened, toggled again or opened
  from Storage before the refetch lands acts on its saved `updatedAt` and
  `enabled`, before and after a refetch that still lags.
- **A route stored without `enabled` toggles to disabled.** It is active
  (its row says Active and offers Disable), but the toggle sent
  `enabled: !route.enabled`, which enabled it again; the next state is now
  `route.enabled === false`, and the toast and the credential confirmation's
  verb ("Disable anyway") follow it.
- **Best effort, by design:** another writer's change to a route within 90 s
  of this session's own write is masked by this session's answer until the
  server refuses the stale stamp with a 409, which heals it (the table toggle
  sends no precondition, so the next edit does); a refetch after the 90 s
  that still lags shows the lagging row; a created, migrated or transferred
  route appears in a listing on the refetch only; a write whose request never
  settles keeps the routes it holds refusing other writes until the page is
  reloaded, an expiry refetch that never settles keeps its batch shown, and
  one of a watched query that keeps failing (offline, an error answer) keeps
  it shown, retried every 30 s; the Routes page's cross-domain
  duplicate-target note lacks the other domains from an expiry until it
  prefetches them again (a domain change or a remount) (TODO.md).

### QR codes

- **A delete is recorded before it answers.** Its D1 write is awaited,
  bounded at 1 s (`QR_RECENT_DELETE_TIMEOUT_MS`, `awaitRecentQrDelete`, through
  `beforeAnswer` in `src/routes/qr.ts`), so a listing made after the delete's
  200, at a KV location still serving the code, merges nothing when that
  write finished within the bound. A write that outlasts the bound is logged
  as a timeout and kept alive in `waitUntil`, landing after the answer; until
  it lands such a listing can merge the code (TODO.md). Still best effort: it
  never throws and never fails the delete. The create's write stays after the
  answer (`afterAnswer`).
- **A delete marks every recorded incarnation.** In one batch with the prune,
  `forgetRecentQr` runs `UPDATE qr_recent SET deleted = 1 WHERE domain = ? AND
  id = ?` (KV's delete removes the key whatever incarnation it holds, and the
  delete's own read of the record is eventually consistent, so it can name an
  older incarnation than the one KV held) and, when that read gave a valid
  `createdAt`, inserts that incarnation already deleted (`ON CONFLICT DO
  UPDATE SET deleted = 1`), so its create's write landing later cannot revive
  it. A row marked deleted keeps the `noted_at` of its first write. A
  re-create whose row is written after the delete's D1 write is another row,
  listed whatever its clock says. When the batch fails each write statement
  is run again on its own (a delete has two), a failure there logged once by
  error class; a write whose statements cannot even be prepared never throws.
- **An unreadable record's delete marks its recorded incarnations.** It names
  no incarnation, so it inserts nothing, but it runs the `UPDATE`, so the
  id's live rows stop listing it (v1.41.0 wrote nothing).
- **An unreadable read is never merged.** The listing merges a recent id only
  when the record it reads is readable AND its `createdAt` equals one of the
  id's live rows. v1.41.0 merged an unreadable read as `{ domain, id, invalid:
  true }` with no incarnation check, so a stale unreadable value at one KV
  location could be listed for an id that is now a valid re-created code (or
  one just deleted); an unreadable record is now listed as that minimal row
  only once KV's own listing has it.
- **The hint read's budget is a second.** `QR_RECENT_READ_TIMEOUT_MS` rises
  from 300 ms, which a location far from the D1 primary routinely exceeds, to
  1 s, and its timeout is logged at most once a minute per isolate
  (`QR_RECENT_TIMEOUT_LOG_INTERVAL_MS`, by the isolate's own clock, used only
  to throttle the log) instead of on every listing.
- **Residual** (TODO.md): a create's row, written after its answer, can land
  after a later delete's write; when that delete's KV read was stale (it named
  an older incarnation, so it did not insert this one deleted), the row is
  live, and a KV location still serving the deleted code lists it until KV
  converges (about a minute). The delete's `UPDATE` also marks deleted a code
  re-created between its KV delete and its D1 write, which then shows once
  KV's own listing has it.

### TODO.md

- Closes the v1.41.0 residuals "replace the route-listing cache patching" and
  "drop the synthetic by-target `RouteList`" (both gone with the patching).
  Adds "v1.41.1 residuals" (P3): the route cache is best effort; a write that
  never settles holds its routes (and an expiry refetch that never settles,
  or keeps failing, keeps its batch shown); expiry removes the other
  domains' prefetches, so the duplicate-target note lacks them until the
  page prefetches again, a watched query whose refetch keeps failing keeps
  the batch, and a fetch in flight at expiry costs one more refetch; a
  projected total counts only the rows hidden on the page shown; the QR
  editor's uncertain mark holds one route; the five route mutation factories
  repeat their admission wiring (one `withAdmission` helper); a delayed create row after a stale-read delete is
  live, and a delete write that outlasts its bound lands after the answer;
  migration `0013`'s header comment still describes the v1.41.0 rules (the
  applied file is left as it shipped); `route-pending.ts` and `qr-pending.ts`
  each carry their own keyed-TTL store (one shared primitive).

---

## v1.41.0 (2026-10-09) — Recent QR codes in D1; no self-inflicted 409 after a save; the dashboard healthcheck is socket-only

**Why:** three open TODO items. Each QR create read and rewrote one shared KV
key per domain to record the codes KV's listing did not show yet, so two
creates at the same moment could drop one id, and KV's one write a second per
key could refuse the second. An operator who reopened a route, or toggled it
again, before the list refetched after their own save sent the old
`updatedAt` and met a 409 `ROUTE_SOURCE_CHANGED` (or repeated the toggle).
And the `:tailscale` compose healthcheck still fell back to TCP 3001 for
images from before v1.39.0, which are no longer rollback targets. **One D1
migration (`0013`, additive and idempotent).** No API wire change.

**Upgrading:**

- **Apply `drizzle/0013_qr_recent.sql` to each environment BEFORE deploying
  the v1.41.0 Worker there** (`pnpm run db:migrate:v13:prod` for production,
  `pnpm run db:migrate:v13:dev` for the `dev` environment's own database, or
  `wrangler d1 execute <database> --remote --file=./drizzle/0013_qr_recent.sql`;
  README "Run Database Migrations"). It creates the `qr_recent` table and its index
  and changes nothing on a second apply. Without it the Worker still works: a
  new QR code then shows in other clients only once KV's listing catches up
  (about a minute), each QR create and delete logs a warning naming the
  missing table, and QR listings log it once per isolate. A Worker rolled back
  to v1.40.x ignores the table. The opt-in `.github/workflows/ci-cd.yml.example`
  has a commented step that applies it before `wrangler deploy`; its file list
  is marked to be edited per release to that release's additive migrations.
- **⚠️ `admin/docker-compose.tailscale.yml` now needs a v1.39.0 or later
  `:tailscale` image.** Its healthcheck asks nginx over the Unix socket only
  (a deliberate choice: the TCP fallback is gone, and the container check
  proves port 3001 is closed). Rolling the image back to a release before
  v1.39.0 needs that release's compose file too: with this one, Docker reports
  such a container unhealthy (it keeps serving, and nothing restarts it).
  README "Optional: Admin Dashboard" carries the same note.
- The v1.40.0 KV key `qr-recent:{domain}` is no longer read or written and
  expires on its own; nothing needs deleting.

### QR codes

- **Recent creates are D1 rows** (TODO P2). The record of codes created in the
  last two minutes, which `listQRs` merges while KV's listing catches up, is
  now the D1 table `qr_recent` (migration `0013`). The module moved to
  `src/db/qr-recent.ts`. Concurrent creates each write their own row, so none
  is lost.
- **One row per incarnation; no clock ever orders two writes.** Workers
  isolates' clocks disagree, so the table never compares times from
  different writers. A deleted code and a code re-created with the same id
  are different incarnations, named by the record's own `createdAt` (set
  once, at create): the primary key is `(domain, id, created_at)`, compared
  for equality only, with a `deleted` flag and `noted_at`, the writer's clock
  at the row's first write, used only for the two-minute window and the
  prune (index `idx_qr_recent_domain_noted` on `(domain, noted_at)`, which
  the Drizzle `qrRecent` table declares too). A create inserts its row and
  never touches an existing one (`ON CONFLICT DO NOTHING`), so a late create
  write cannot revive a deleted incarnation; a delete marks its
  incarnation's row deleted, inserting it when the create's write has not
  landed yet, so the delete wins in either order; a re-create is another
  row, listed even when its clock runs behind the deleted one's. A delete
  always writes its incarnation's row, however old the incarnation: whether
  it is old would compare the creating isolate's clock with the deleting
  one's. The row is noted at the delete, and the prune removes it once it
  leaves the window. The delete of an unreadable record writes nothing at
  all: it names no incarnation.
- **A row is a hint; the listing checks the incarnation.** For each id a live
  row names that KV's listing lacks, `listQRs` reads the record by key and
  merges it only when it is readable and its `createdAt` equals one of the
  id's live rows, so a KV location still serving a deleted incarnation (KV
  converges in about a minute; D1 is one database for every location) merges
  nothing. A record that cannot be read is listed as its minimal row, as
  v1.40.x did. Two incarnations created in the same millisecond are one row.
- **Every page merges.** Offset and limit apply after the merge, so every
  page's offsets and `total` count the same rows and no record is skipped
  between pages.
- **Listings are read-only; creates and deletes prune.** A listing reads the
  domain's newest 100 live rows noted in the last two minutes plus a 5 s
  margin (no upper bound, for a writer whose clock runs ahead; each row
  validated at the boundary; a failed read is no recent codes), started
  alongside the KV listing loop. Once its KV listing is done the listing
  waits at most 300 ms for that read (`QR_RECENT_READ_TIMEOUT_MS`,
  `awaitRecentQrs`): a read still pending is no recent codes, logged once as
  a timeout, so a slow or hung D1 never holds a listing up. Each create and each delete prunes up to 100
  of its domain's rows noted before that, in one `db.batch` with its own row,
  so a domain that only sees deletes stays bounded too; D1 runs a batch as
  one transaction, so when the batch fails the row is written again on its
  own (both writes are idempotent), except when the table is missing
  (migration not applied), which is logged once and not retried. A missing
  table is named in the log on every path: per create and per delete, and
  once per isolate on the read path, which every listing takes. Every other
  failure is logged by error class only, and none fails a create, delete or
  listing.
- **One after-answer helper.** The QR audit rows (`qr_create`, `qr_update`,
  `qr_delete`) and the recent-creates writes go through the same `afterAnswer`
  in `src/routes/qr.ts` (`waitUntil`). With no execution context, as when a
  test calls the app without one, both now run inline before the answer; an
  audit was skipped there before. A deployed Worker always has one, so
  production behaviour is unchanged.

### Dashboard

- **No self-inflicted 409 after a save** (TODO P3). After a successful update,
  toggle, migration, delete or transfer the dashboard writes the server's
  answer into every cached route listing (the page's list, the other domains'
  prefetches, the all-domains list, a search, and each by-target answer,
  Storage's "Associated Routes"), matched by domain AND path, before the usual
  invalidation and refetch (`applyRouteSaved`, `applyRouteMigrated`,
  `applyRouteRemoved`, `applyRouteTransferred` in
  `admin/src/hooks/use-routes.ts`). **No clock ever orders two writes**
  (Workers isolates' clocks disagree, so a later save can carry a smaller
  `updatedAt` than an earlier one, and a delayed older answer a greater one):
  a saved route replaces its row only when that row is still exactly the
  version the write superseded (the `expectedUpdatedAt` an update or
  migration sent, else the cached version when it started, as for a toggle),
  compared for equality. Any other row, a later write's answer or a refetch,
  is left for the invalidation refetch, which settles it. A migrated route
  takes its old row's place on the same rule; a row already at its new path
  is left for the refetch, and the old row just goes. The editor and the
  `expectedUpdatedAt` it sends, the toggle's label and the `enabled` it sends,
  the Active/Disabled badge and the status filter all read that row, and
  Storage's "View in Routes" opens the editor from the by-target row (its key
  is now `routeKeys.byTarget`), so a route reopened or toggled again before
  the refetch lands acts on the saved version. The unused single-route query
  (`useRoute`, `routeKeys.detail`) is removed, and `reloadChangedRoute` takes
  no path.
- **A delete or a transfer removes only the version it removed.** Each reads,
  when it starts, the newest `updatedAt` any cached listing holds for the
  route (`cachedRouteVersion`, in `onMutate`), and on success a row goes only
  if it is exactly that version: a route re-created at that path while the
  request was in flight, and refetched, is kept whatever its stamp (even a
  smaller one, from a slower clock), the listing's total is unchanged, and a
  transfer never replaces it with the moved route. With nothing cached at the
  start, only a row with no timestamp goes. A deleted
  route leaves every listing, each total lowered to match (a recovery delete
  removes the unreadable row by its exact key).
- **A transferred route moves rather than vanishes.** In a listing with no
  domain filter (all domains, a search, a by-target answer) its row becomes
  the answer on the new domain, the total unchanged (or, when that listing
  already shows it there, the old row just goes); the old domain's listings
  lose it. The new domain's listings are never written: where the route
  belongs on a page there is the server's to say, and the invalidation
  refetches them.

### Dashboard container

- **Socket-only healthcheck** (TODO P3). The `:tailscale` compose healthcheck
  is `curl --unix-socket /run/bifrost/nginx.sock http://localhost/health`,
  nothing else; the TCP branch for images from before v1.39.0 is gone.
- **The closed port is proven, not assumed.** `pnpm run
  check:dashboard-container` runs `scripts/closed-port-probe.mjs` inside the
  `:tailscale` container (`docker exec -i … sh -s`), which prints
  `tcp-3001-closed` only when `/proc/net/tcp` and, when it exists, `tcp6` are
  read without error as socket tables with no LISTEN socket on port 3001, and
  `curl http://127.0.0.1:3001/` is refused (exit 7). A `tcp6` that does not
  exist counts as IPv6 disabled; one that exists but cannot be read, a missing
  curl, a listener or any other curl result fails the check. It replaces the
  `wget` request whose failure alone was taken as proof. The check also
  requires the healthcheck to fail on an image that answers `/health` on TCP
  3001 only. `scripts/check-dashboard-security.test.mjs` pins the healthcheck
  (no `127.0.0.1`, `:3001` or `wget` outside comments) and runs the probe
  against synthetic socket tables (a listener in either table, an unreadable
  or malformed table) and a real listener.

### TODO.md

- Closes the three items above. Adds three (P3): one shared after-answer
  helper for every audit site (`src/routes/admin.ts`, `storage.ts` and
  `feedback.ts` still skip their audits with no execution context, while the
  QR handlers run theirs inline through a QR-local helper); the QR listing's
  recent read and its per-id KV reads run even when the list filters will
  drop every merged code; and `pnpm run public:check` fails with `ENOENT` on
  a tracked file deleted but not yet staged. A "v1.41.0 review residuals"
  list adds three more: replacing the route-listing cache patching with an
  awaited invalidation, sharing `afterAnswer` with `src/routes/admin.ts`,
  `src/routes/feedback.ts` and `src/index.ts`, and dropping the synthetic
  by-target `RouteList`.

## v1.40.1 (2026-10-08) — Dashboard script check on a real HTML parser

**Why:** a CodeQL alert (`js/bad-tag-filter`) flagged the regular expression
the dashboard security test used to find `script` elements. No D1 migration,
no Worker or dashboard behaviour change.

- **Script check (`scripts/check-dashboard-security.test.mjs`).** The "no
  inline script" test found `script` elements with a regular expression
  whose end tag (`</script\s*>`) missed end tags with attributes, such as
  `</script foo="bar">`, which browsers accept. It now parses the HTML with
  `parse5`, which implements the WHATWG tokenizer and tree builder, and walks
  every `script` element in the tree, template contents and SVG included: a
  stray quote in an attribute name, an end tag with attributes, the script
  data escape states (`<!--<script>`), any letter case and an unclosed script
  are read as a browser reads them. `parse5` rather than `happy-dom`, already
  a dashboard test dependency: happy-dom dropped a script whose end tag
  carried attributes and an unclosed script, the very cases the check must
  see. Every script must have an empty body and a URL (`src` for an HTML
  script; `href`, else `xlink:href`, for an SVG one) that is a path from the
  root and resolves to the page's own origin under two unrelated page
  origins, so a backslash or a stripped tab or newline after the first slash
  (`/\cdn.example.com/a.js`) cannot make it protocol-relative, even when it
  names the page's own host; surrounding ASCII whitespace is stripped first,
  as browsers do (never Unicode spaces); any `<base>` element fails the check. New tests
  pin those cases, and the Zod jitless test reads the same parsed elements
  (its module entry matches `type` in any letter case, with ASCII whitespace stripped), so the file
  holds no regular expression for `script` tags.
- **Dependencies.** `parse5` is a new root devDependency, used only by that
  test. The open Dependabot alert for `sharp` is stale: the
  `"sharp": ">=0.35.5"` override added in v1.39.0 already resolves every copy
  to 0.35.5 (`pnpm why sharp`), and this release does not change it.
- **TODO.md.** A P3 item records what turning on `noUncheckedIndexedAccess`
  in the Worker's `tsconfig.json` would take, and the item to drop the
  `:tailscale` healthcheck's TCP fallback now names when: from v1.41.0, once
  v1.38.x and earlier are no longer reasonable rollback targets.

---

## v1.40.0 (2026-10-08) — One oversized record no longer stops backups; MCP refusals as errors; new QR codes listed at once

**Why:** one record over the line limit stopped every nightly backup until
someone deleted it, backup health streamed and inflated the whole archive on
every call and reported an R2 hiccup as a corrupt backup, and a link preview
could take about 30 s. The stdio MCP server answered a refusal (a missing
domain, an API error) as an ordinary result, a new QR code was missing from
every listing but the dashboard that made it for about a minute, and a route
edit could overwrite a change made after the dialog opened. No D1 migration.

**Upgrading:** nothing is required. Worth knowing:

- **MCP clients** now see a refusal as a failed call (`isError: true`) and
  the server's real version (`1.40.0`, from `mcp/package.json`). Rebuild the
  server and reconnect (`/mcp` in Claude Code).
- **Browser clients on another origin** (none by default) cache a preflight
  for one hour (`Access-Control-Max-Age: 3600`, was 24 hours), and an `OPTIONS`
  request that is not a CORS preflight now needs the admin key (401 without).
- **`PUT /api/routes` and `POST /api/routes/migrate`** take an optional
  `expectedUpdatedAt`; a route whose `updatedAt` differs answers the existing
  409 `ROUTE_SOURCE_CHANGED`.
- **Backup health** answers `warning` where it answered `critical` for an R2
  read failure of the manifest or the archive (GET or HEAD), lists that file
  with `state: 'unknown'`, adds `checks.contentVerified` and
  `lastBackup.skipped`, and reports records the run skipped over the line
  limit as `critical`; an unreadable manifest, which leaves the archive
  unverified, is still critical. A monitor that matched the old critical `Backup archive
  could not be read` or `Backup manifest could not be read` should expect a
  warning. A run that skipped records logs an error-level line with the
  counts; the whole store passing `MAX_BACKUP_BYTES` still fails the run.
- **The dashboard container** no longer forwards `X-Bifrost-Dashboard` to
  the Worker (nothing in the Worker read it), and the plain compose files pass
  `DASHBOARD_LISTEN_ADDRESS` from `.env`.
- **Deployments upgraded from before v1.36.0** have three one-off jobs, now
  written up as [After upgrading to v1.36.0 or
  later](docs/upgrade-operations.md).

### Backups

- **A record over the line limit is skipped, not a failed run.** A single
  record whose line passes `MAX_RECORD_LINE_BYTES` is left out, counted, its
  key listed (at most 50; never a value) and logged as one fixed line naming
  the key; the records after it are backed up. `BACKUP_ERRORS.recordTooLarge`
  is gone.
- **The size cap is unchanged:** the whole store passing `MAX_BACKUP_BYTES`
  (16 MiB) still fails the run before anything is written.
- **A run that skipped records completes**, and the cron logs one
  error-level line with the counts (no key, no value).
- **What a run skipped travels with its archive.** The counts and a run id
  are in the archive's own R2 metadata, written in the same put, and health
  reads them there; the manifest adds the key names only when it is the same
  run's. A failed manifest write or a same-day re-run could otherwise leave an
  earlier, clean manifest and a healthy answer with records missing.
- **The byte counter matches the joined NDJSON** (n records, n - 1
  newlines), so the backup and the verifier agree on the cap to the byte, and
  the collected lines are released after the join and the NDJSON after the
  gzip.
- **Health reads each object once** and takes the sizes from the GETs (the
  archive is HEADed only when no valid manifest names it), and **verifies an
  archive once per isolate**: later calls GET it with `onlyIf: {
  etagDoesNotMatch }` and reuse the result while it is unchanged.
- **An R2 read failure is a warning**, for the manifest and the archive
  alike (GET or HEAD), and the file keeps its row with `state: 'unknown'` (its
  size kept when only the stream failed), so `filesComplete: false` is
  explained; only a content or integrity failure, a missing file, or an
  unreadable manifest (the archive then cannot be verified) is critical.

### MCP server

- **Refusals are failed calls** (`isError: true`): a missing domain,
  arguments that fail the schema, an API error, an unknown tool. The server
  moved out of `mcp/src/index.ts` into `mcp/src/server.ts`, and
  `mcp/src/server.test.ts` checks the wire through the SDK's in-memory
  transport.
- **The server reports its package version**, not a fixed `1.0.0`;
  `mcp/package.json` now follows the release version.
- `requireDomain` and `NO_DOMAIN_ERROR` have their own module
  (`mcp/src/tools/domain.ts`).

### Worker

- **New QR codes are listed at once** by MCP `list_qrs`, the REST API and
  every dashboard tab at the same location: each write records its id in one
  small key per domain (`qr-recent:{domain}`, two minutes, best effort, never
  a failed write), and the listing fetches any recent id KV's listing still
  lacks (an id whose read fails is skipped, never a failed listing). Only a
  create records its id, after the answer.
- **Route edits and moves take a client precondition**
  (`expectedUpdatedAt`), which the dashboard sends on every edit and move, so
  an edit made before the dialog opened is refused instead of overwritten. On
  that 409 the dashboard reloads the route and closes the dialog, so a retry
  never resends the stale stamp.
- **Link previews have one 5 s deadline** for every hop and body read; each
  redirect hop used to get its own 5 s.
- **One CORS bypass:** only the CORS middleware's preflight answer skips
  authentication; preflights are cached for one hour.
- **One cursor check** (`src/utils/list-cursor.ts`) for every paged listing:
  the route and QR listings now fail on a truncated page with no cursor or a
  repeated one instead of stopping early or looping.
- `getDomainFromRequest` reads each selector once; an own-host preview
  passes its fixed headers once.

### Dashboard and container

- **One internal-header rule** in `@bifrost/shared` (`isInternalHeader`) for
  the Worker and the dev proxy; `scripts/check-dashboard-security.test.mjs`
  checks the nginx template against it, and nginx no longer forwards
  `X-Bifrost-Dashboard`.
- **A pending QR code is added to page 1 for 90 seconds**, not the
  five-minute TTL, so it no longer lingers there after the server lists it on
  another page (the store announces the expiry, so the page re-renders);
  versions and deletion tombstones keep five minutes.
- **The container check runs in CI**, in its own `dashboard-container` job.
- The plain compose files pass `DASHBOARD_LISTEN_ADDRESS` into the container.

### Gates and docs

- **The routing benchmark compares within one run:** each lookup is divided
  by a reference pass of the latency model measured in the same run, so
  machine load no longer fails it; the 15% threshold stays (PERFORMANCE.md).
  The reference reads a written-out list of wildcard candidates, never the
  code under test, and a unit test pins the lookup's list to it.
- **Decided and documented:** Cloudflare invocation logs stay on, with the
  trade-off and how to restrict them (AGENTS.md → Worker logs); nginx's `/api`
  error log stays as it is; object keys the dashboard cannot address are an
  accepted limit (AGENTS.md → Dashboard).

### Tracking

Closed from TODO.md: every P1 and P2 item and every P3 item but one. Still
open: dropping the `:tailscale` healthcheck's TCP branch, once no rollback
target predates v1.39.0. Opened in review: typed MCP tool results instead of
matching the `Error` prefix, the shared recent-writes key's contention, and
the client-supplied audit actor for API-key callers (pre-existing), and
per-benchmark baselines for the routing gate, a domain-keyed route cache
against self-inflicted 409s, and clearing every `X-Bifrost-*` header in
nginx.

---

## v1.39.0 (2026-10-07) — The dashboard holds no admin key; one admin body guard; edits that write what they checked

**Why:** the dashboard container served `/env-config.js`, which held the full
admin key, to anyone who could load the page, and the browser sent it on every
API call. A key-adding server in its place had to refuse cross-site requests,
odd paths and unverified upstreams, trust no identity a client sends, log no
request target, and keep stored files from rendering on the dashboard origin.
On the Worker, an admin endpoint parsed a `text/plain` body as JSON, a proxy
route and the service-binding fallback handed the deployment's own headers
on, and the request log, several other lines and every caught D1 error
carried the visitor's request path or query. A route edit could merge into a
record no check had seen, and `normalize-case` could resurrect a route
deleted while it ran. No D1 migration.

**Upgrading the dashboard container:** the image takes no build argument and
no longer serves `/env-config.js`. Set `API_PROXY_ORIGIN` (the Worker, the URL
you used for `VITE_API_URL`) and keep `ADMIN_API_KEY` in the container's
environment; the container must be able to reach the Worker over HTTPS (DNS
through `API_PROXY_RESOLVER`, default `1.1.1.1 1.0.0.1`). The dashboard's
security boundary is whoever can reach it: keep it behind private access
(README → Optional: Admin Dashboard).

- **Plain image behind your own front door:** the front door must pass the
  browser's `Host` header through unchanged (the cross-site check compares an
  `Origin` with it), and `DASHBOARD_HOSTNAMES` must name the host the browser
  uses, besides `localhost`; any other `Host` gets no answer, `/health`
  aside, which any `Host` gets (a load balancer or Kubernetes probe by
  address).
- **`:tailscale` image:** nginx now listens only on the Unix socket
  `/run/bifrost/nginx.sock` (`DASHBOARD_TAILSCALE_SERVE=on`, set by the image)
  and Tailscale Serve proxies to it (`tailscale serve … unix:`): tailscaled's
  userspace networking hands a tailnet connection to any port of the node to
  `127.0.0.1`, so a loopback listener was reachable around Serve. Take the new
  `admin/docker-compose.tailscale.yml` (its healthcheck uses the socket, and
  falls back to TCP for an older image, so a rollback stays healthy).
  `DASHBOARD_HOSTNAMES` is no longer needed there: Serve sends
  `Host: localhost` and the browser's host in `X-Forwarded-Host`.
- **Audit rows:** the actor (`Tailscale-User-Login`) is the identity
  Tailscale Serve sets, trusted only by the `:tailscale` image; the plain
  image drops any a client sends, so its rows say `api-key`. The audit row's
  `ipAddress` is the dashboard container's egress address, not the viewer's.
- **Logs:** nginx's access log records metadata only (method, a fixed scope,
  status, sizes, timings); nginx's error log still names the request line of
  a call that fails at the proxy. The Worker's own log lines carry no visitor
  path or query, but Cloudflare's own request logs (Workers Logs and
  invocation logs) still record each request's URL: restrict or turn them off
  if your paths can carry secrets.
- **Rate limits and Access on the admin host:** the dashboard's API calls
  now come from the container's egress IP, not each viewer's browser, so a
  per-IP rate limit on `/api/` counts the whole dashboard audience as one
  client: size it for every concurrent user, or exempt the egress IP and give
  it its own limit. Let the container through any Cloudflare Access policy,
  IP Access rule or allow-list on the admin host (allow its egress IP; it
  sends no Access token). See `docs/cloudflare-waf.md`.
- **`pnpm dev`:** rename `VITE_API_URL` and `VITE_ADMIN_API_KEY` in
  `admin/.env.local` to `DASHBOARD_DEV_API_URL` and
  `DASHBOARD_DEV_ADMIN_API_KEY`.

**API clients:** on POST, PUT, PATCH and DELETE a body must be
`application/json`, or absent, and an upload (storage upload, feedback
submission) `multipart/form-data` (415 otherwise); the shared client and the
MCP server already do both. `PUT /api/routes` answers 409
`ROUTE_SOURCE_CHANGED` when the route changed after the request read it (and
404 when it was deleted), and saves nothing. Slug stats take the slug as path segments
(`/api/analytics/clicks/promo/summer`; the one-segment `%2F` form still
works), and so do download and proxy stats; for the root path `/` all three
take the bare prefix with its trailing slash (`/api/analytics/downloads/`),
which used to reach the list endpoint. The admin API allows no CORS origin. Bare `/api` with the key is 404.

### Part 1 — Dashboard

- **The admin key stays on the server.** The bundle calls only its own origin
  (`window.location.origin`) and reads no build-time variable. The container's
  nginx proxies `/api/` (except `/api/tailscale/identity`, still answered
  locally) to `API_PROXY_ORIGIN` and sets `X-Admin-Key` from `ADMIN_API_KEY`
  through a root-only include (mode 600) that the renderer writes; a key the
  client sent is replaced, never forwarded. The container refuses to start
  without the key or the origin, or with a key holding whitespace, `"`, `\` or
  `$`, and no refusal prints it. `env-config.js` and `write-env-config.sh` are
  removed. `pnpm dev` and `vite preview` do the same through a Vite proxy
  (`admin/dev-api-proxy.ts`) whose settings are not `VITE_*`, so Vite never
  hands them to the browser; both servers answer no CORS request, answer the
  identity endpoint on its exact path only, warn when the dev key is unset,
  and, as the plain image's nginx, forward no client `Tailscale-User-*` or
  `X-Bifrost-*` header (a forged audit actor under `pnpm dev` against a real
  Worker). A production build made with both dev settings set (and the old
  `VITE_*` names) is searched for them in
  `scripts/check-dashboard-security.test.mjs`.
- **Cross-site requests are refused before the key is added.** Every
  dashboard API call sends `X-Bifrost-Dashboard: 1`; nginx answers 403
  `CROSS_SITE_REQUEST` to a request without it (a CORS preflight included, so
  none is approved), with a `Sec-Fetch-Site` other than `same-origin`, or with
  an `Origin` that is not the host the browser asked for (the `Host` header,
  or behind Tailscale Serve its `X-Forwarded-Host`), all through maps. The
  Vite dev and preview servers apply the same rule. A `text/plain`, form or
  multipart POST from another site and a header-less GET are tested in config
  and on the wire.
- **Path hygiene.** Only `/api/` is the API (bare `/api` is the page, never
  proxied). A raw request target that does not start with `/api/`, whose path
  holds `%2F`, `%2E`, `%5C` or `//`, or that holds any character outside
  RFC 3986 path and query characters (a raw `#`, which nginx's decoded path
  stops at while the Worker resolves what follows, a backslash, `|`, `"`)
  answers 400 `BAD_API_PATH`: nginx matches the decoded path but forwards the
  raw one. The dashboard encodes every route path, object key and slug
  segment by segment (`pathSegments` and `objectKeySegments`, shared with the
  API client), never as one encoded value and never raw.
- **Tailscale identity is trusted only behind Serve.** `Tailscale-User-*`
  headers are read only when Serve is the one way in
  (`DASHBOARD_TAILSCALE_SERVE=on`); otherwise the identity endpoint answers
  unauthenticated, the CSP receiver keys on the address and the `/api` proxy
  forwards none, so no client chooses the actor of an audit row. The
  identity endpoint pastes the values into its JSON, so one holding `"`, `\`
  or a control character is blanked (a blanked login answers
  unauthenticated): the answer is always valid JSON and no value adds a key.
- **The upstream certificate is verified** (`proxy_ssl_verify on`, the
  image's CA bundle, depth 3, SNI and verification for `API_PROXY_ORIGIN`'s
  host); both Dockerfiles fail the build without the bundle. A certificate for
  another name and a self-signed one both answer 502.
- **Stored files never run on the dashboard origin.** Every `/api` answer
  carries an enforced `Content-Security-Policy: default-src 'none';
  frame-ancestors 'none'; sandbox` in place of the page policy (whatever
  `CSP_MODE` says), and one that is not JSON is `Content-Disposition:
  attachment` with `nosniff`. No dashboard feature renders an `/api` answer
  inline.
- **Reach.** `DASHBOARD_HOSTNAMES` takes single-label names too (a LAN
  host, a Docker or Kubernetes service name), and the container refuses to
  start when one of them is `API_PROXY_ORIGIN`'s host, with or without
  `CSP_REPORT_ORIGIN` (the `/api` proxy would call the dashboard itself).
  Any `Host` but `localhost`, `127.0.0.1` and `DASHBOARD_HOSTNAMES`
  gets no answer (a `default_server` returning 444), except `/health`. The
  `:tailscale` image listens on a root-only Unix socket and no TCP port; the
  compose files publish the plain image on `127.0.0.1`.
- **Logs.** Both servers log metadata only (`bifrost_access`: method, a
  fixed scope per path such as `api` or `asset`, status, bytes, timings),
  never the request target, query, Referer or a forwarded header, in place of
  nginx's stock format.
- **Uploads and downloads.** `client_max_body_size 101m` on `/api` (the 100
  MiB upload limit plus multipart framing) and `proxy_request_buffering off`;
  `proxy_max_temp_file_size 0`, so a large download never spools to the
  container's disk. A 5 MiB upload and a slowly read 48 MiB download are
  checked on the wire.
- **CSP.** `connect-src 'self'` now that the API is same-origin. `CSP_MODE`
  (`enforce`, the default, or `report-only`) picks the page policy's header
  name; the policy text is the same. With `CSP_REPORT_ORIGIN` set, the policy
  reports to `/csp-report` (`report-uri`, `report-to`, `Reporting-Endpoints`)
  and the receiver is on: POST only, 16 KiB, two reports per second per viewer
  (the trusted Tailscale identity when present, else the address) and twenty
  in total, the 204 produced after `limit_req`, 429s logged, metadata only.
  Unset, there are no report directives, no `Reporting-Endpoints` and
  `/csp-report` answers 404. `img-src https:` and `R2_PREVIEW_ORIGINS` are
  unchanged.
- **One Cache-Control on `/assets/`** (`public, max-age=31536000, immutable`
  from the maps, on a 200, 206 or 304 only, so a missing chunk's 404 is not
  cached; the `expires` that added a second header is gone).
- **Zod runs jitless from a classic script** (`admin/public/zod-jitless.js`,
  loaded before the module entry), so no chunk order can build a schema
  first; the dedicated Rolldown chunk is gone. A gate test fails if a Zod
  upgrade stops honouring the global config.
- **Container check.** `pnpm run check:dashboard-container` (Docker; not in
  `pnpm run check`) builds the image beside a stand-in Worker and checks the
  headers once per response, the key on the wire, every refusal above (a raw
  `#` on a raw socket among them), the access log, a start without the key,
  then the `:tailscale` image's nginx on its socket (no TCP listener, Serve's
  identity and host, the CSP limits) and the compose healthcheck, and removes
  everything it created.
- **The `/api` proxy forwards no browser `Cookie`, `Authorization`,
  `Proxy-Authorization`, `Cf-Access-Jwt-Assertion` or
  `X-Forwarded-Access-Token`** (a front door's session, credentials or token
  are the dashboard's, not the Worker's), and
  the `pnpm dev` proxy drops them too, besides any client `X-Admin-Key`,
  `Tailscale-User-*` and `X-Bifrost-*`. A refused CSP report (429) is logged
  only in its access line, never as an error line naming the client and
  Referer.
- **Renderer:** a `CSP_REPORT_ORIGIN` naming the Worker's host with a port is
  refused like one without (the proxy would call the dashboard itself);
  `DASHBOARD_HOSTNAMES` takes DNS names, with no underscore. The plain compose
  files' healthchecks probe `DASHBOARD_LISTEN_ADDRESS` when it is set.

### Part 2 — Worker and shared fixes

- **One admin body guard.** Middleware after authentication and before every
  route: on POST, PUT, PATCH and DELETE a body must be `application/json` or
  absent, and the two uploads `multipart/form-data` only; anything else
  answers 415 `UNSUPPORTED_MEDIA_TYPE` before a handler reads it. With no
  `Content-Type`, a body stream that holds no byte is no body: the runtime
  gives an HTTP/2 POST or DELETE sent with neither `Content-Length` nor
  `Content-Type` (a plain `curl -X POST` over HTTPS, as in the README's
  migrate and recovery examples) such a stream, so the guard reads a clone
  of it up to its first byte.
- **No admin CORS origin.** The dashboard reaches the API through its own
  server, so the list that named its origins is empty.
- **Bare `/api` is never a route.** With the key it answered as an ordinary
  path (a KV route or the service binding stored there); it is 404 now, like
  everything under `/api/`.
- **The deployment's own headers never leave it:** `X-Admin-Key`, any
  `X-Bifrost-*`, `Tailscale-User-*` and an `Authorization` that carries the
  admin key itself (`Bearer <key>` or the bare key, which the admin API also
  accepts; compared in constant time, never logged) are dropped by one rule
  (`src/utils/internal-headers.ts`) on every proxy hop (the first included),
  on the service-binding fallback and on an own-host link preview. A
  visitor's own `Authorization` still goes upstream. A same-host upgrade from `http` to `https` on the
  default ports keeps a proxy route's request headers and `hostHeader` (a CDN
  target that upgrades itself); a downgrade or any host or port change still
  strips them.
- **No Worker log line carries the visitor's path or query.** The request
  line names the route pattern that answered (`/*` for the router's
  catch-all), the KV lookup line the domain only, and `Route matched` the host
  and the matched route key. Every caught error is logged by class only
  (`errorName`): unhandled errors, the analytics endpoints and writers, file
  comments, feedback, the R2 event consumer, the audit poller (its own fixed
  reasons kept), cache purges and the R2 read fallback. Drizzle wraps a
  failed D1 statement in an error that holds every bound parameter, so a
  message could carry a path, query, referrer or comment. The one rule: no
  line carries a visitor's path, query or body, an identity (an email, a
  client IP), a whole payload or an error's message; configured route targets
  and admin object keys may appear. So the audit line says whether an actor
  was recorded (`hasActor`), never who (D1 keeps the login); the R2 event
  consumer logs an event, a malformed one included, by its validated
  metadata only (a known action, a valid bucket name, the key), never the
  message body;
  the backup jobs log a failure's class, never the error object; the rate
  limiter names no client IP; and the five R2 serve lines all name the route
  key, the stored target and the bucket. Cloudflare's own request logs are
  outside this.
- **Storage downloads are attachments.** `GET /api/storage/:bucket/objects/…`
  answers `Content-Disposition: attachment` and `nosniff`, as feedback
  attachments already did.
- **Object keys and slugs as path segments.** The dashboard put raw keys in
  URLs, so a key's `#` or `?` ended the path, a backslash became a slash and
  `%2e` decoded to a dot; the API client and slug stats encoded `/` as `%2F`,
  which the dashboard proxy refuses. Route paths and slugs use `pathSegments`
  and object keys `objectKeySegments` (`@bifrost/shared`), which sends a key
  exactly or not at all: a key with a leading slash, an empty segment
  (`a//b`, a trailing `/`) or a `.` or `..` segment throws instead of being
  sent, in the dashboard (which reports it), the shared client and the MCP
  server, and the custom-domain link builder gives no link for it. Dropping a
  leading slash, as a route path's is dropped, made `/report.pdf` address
  `report.pdf`. `GET /api/analytics/clicks/:slug` takes the rest of the path.
- **Backup health warns about skipped records.** A manifest whose
  `kv.skippedNotJson` is above zero (stored values that are not JSON, which the
  archive cannot hold) is a warning naming the count only. A key that vanished
  between the listing and the read, or holds a JSON `null`, is not counted.
- **Route edits write the record they checked.** `PUT /api/routes` merges the
  patch into the record its guards and audit row read; a second read refuses
  a route replaced in between (409 `ROUTE_SOURCE_CHANGED`, nothing saved) and
  answers 404 for one deleted in between, which the edit never recreates.
  Best effort: KV has no compare-and-set and both reads usually come from one
  edge cache; a client precondition is in TODO.md.
- **`normalize-case` confirms each route first.** One deleted after the
  listing is reported `ROUTE_NOT_FOUND`, one replaced or made unreadable
  `ROUTE_SOURCE_CHANGED`, in `errors`; nothing is written or deleted for
  either.
- **Linear scans for the flagged regexes** (code-scanning alerts #6 and #7,
  and three more of the same shape): the trailing-slash trim and the segment
  normaliser's dash and trim rules in `shared/src/r2-key.ts`, the QR id trim
  in `shared/src/qr.ts` and the file-name stem in `shared/src/link-naming.ts`,
  with results equal to the regexes on every short string. Their tests
  compare running time between input sizes (the median growth ratio, under a
  generous bound), never a wall-clock budget
  (`shared/src/linear.test-support.ts`). The public-sanitisation scanner
  compares host labels whole (alert #5).
- **`sharp` 0.35.5** (high-severity advisory); `pnpm audit` is clean.
- Link-preview errors already answer fixed text per failure class
  (`describeOpenGraphFailure`, v1.38.0); unchanged.
- **A refused proxy redirect logs no Location.** The upstream builds it, and
  can echo the visitor's remainder and query into it; the line keeps the
  fixed refusal, the stored pattern and the configured target.
- **The typeless body peek has a 5 s deadline:** a body stream with no
  Content-Type that neither yields a byte nor ends counts as a body (415).
- **R2 events are validated once, before any work:** a known action, a valid
  bucket name and a string key within R2's 1,024 limit, or the message is
  skipped as malformed; every outcome line carries those validated fields.
- **`normalize-case` moves a legacy record that stores its own `domain`
  field** (it compared the fresh record with one the listing had rebuilt
  without that field, so such a route never moved), writing it without the
  field.

### Removed: the Slack bot

The Slack bot Worker in `slackbot/` was built but never deployed, and nothing
in the live Worker, dashboard or MCP server used it. It is removed with its
workspace entry, tests, CI steps and bot-only shared types; its code stays in
history at the annotated tag `slackbot-archive` (AGENTS.md → Removed: Slack
bot).

### Tracking

Open work now lives in [TODO.md](./TODO.md), grouped by priority; the
still-open items of earlier "Follow-ups" lists moved there. Closed by this
release: keeping the admin key out of the browser (v1.37.0 Follow-ups).

---

## v1.38.0 (2026-10-07) — Validated boundary reads; proxy redirects checked hop by hop; forgiving search; QR codes linked to routes

**Why:** a type argument on a KV read or an `as` cast on parsed JSON only told
the compiler what a stored or remote value held; nothing checked it, and the
runtime's JSON parser could quote a stored value in its error. An invalid
exact route fell through to a broader wildcard. The proxy let the runtime
follow upstream redirects, so a redirect hop was not checked against the
outbound host policy and the visitor's request headers, `Authorization`
included, went on to a redirect target on another origin. The link-preview
endpoint returned an error's own text. Search matched only the exact text
typed, so `summer sale` missed `/summer-sale`. Editing a route or QR code
re-sent every field, so one saved under older limits could not be edited at
all, and a QR code deleted and re-created could stay hidden or come back in a
stale list. No D1 migration.

**Proxy routes:** check any proxy route whose upstream redirects to another
origin and expects the visitor's `Authorization` or `Cookie` there: those
headers are no longer sent on such a hop. A proxy target whose hostname is
not letters, digits, hyphens and dots (never fetchable) now answers 502.

### Proxy

- **Redirects are followed hop by hop, each one checked.** The proxy handler
  follows upstream redirects itself (`redirect: 'manual'`), at most 20 (the
  Fetch limit the runtime applied, `MAX_PROXY_REDIRECTS`). Each `Location`
  passes `validateProxyTarget` (scheme and the outbound host policy) before it
  is fetched: a refused hop answers 502 `validation_error`, an unparseable one
  or a 21st redirect 502 `upstream_error`, and each redirect's body is
  cancelled unread. A 303 (except for HEAD) or a 301/302 answering a POST
  becomes a bodiless GET, as `fetch` does; a 307/308 that would have to resend
  a streamed body answers 502.
- **Credentials stay on their origin.** On a hop to another origin only
  `accept`, `accept-encoding`, `accept-language`, `cache-control`, `range`,
  `user-agent` and the five conditional headers by exact name (`if-match`,
  `if-none-match`, `if-modified-since`, `if-unmodified-since`, `if-range`) go
  on: `Authorization`, `Cookie`, `Proxy-Authorization`, the route's `Host`
  override and any custom header, a custom `If-…` header such as `If-Api-Key`
  included, stay behind, for that hop and every later one. `wrangler.toml` no
  longer sets `retain_authorization_on_cross_origin_redirect`.
- **A failed upstream connection answers fixed text.** 502 `network_error`
  with `Failed to connect to upstream server.`, never the runtime's error
  message, which can name an upstream host or address; the log records only
  the error's class name.
- **A refused proxy target is never quoted.** The target check answers fixed
  text (an invalid URL, a protocol other than http or https, a hostname that
  is not an ordinary name, a private or internal address) and never repeats
  the target, its scheme or its host. The proxy logs the refusal on every
  visitor request, and a stored target can carry a credential: a target that
  was not a URL used to be logged in full, query included.
- **A proxy target needs an ordinary hostname:** letters, digits, hyphens and
  dots (international names in their `xn--` form; IP addresses keep their own
  rules). A name such as `*.example.com` or `under_score.example.com` could
  never be fetched and now answers 502 `validation_error`, as do redirects to
  one.
- **Two redirect caps, on purpose.** The proxy follows up to 20 redirects;
  link previews keep their own loop and cap of 5, also when previewing a proxy
  route.
- **More best-fit look-alikes in the remainder rule.** A segment is also
  refused when a variant holds `´` (U+00B4, read as `/` by best-fit code
  pages), when its name part before `∶` (U+2236) or `։` (U+0589), read as `:`,
  is only dots, and when it holds `٪` (U+066A, read as `%`) before two hex
  digits or `u`. The remainder oracle gains NTFS-stream and best-fit models,
  the new atoms in its seeded fuzz, and these vectors.

### Outbound host policy

- **Wildcard-DNS names are refused.** Known services that answer with an
  address written in the name or with loopback (`nip.io`, `sslip.io`,
  `localtest.me`, `lvh.me`, `traefik.me`, `vcap.me`, `lacolhost.com`,
  `localhost.direct`, `local.gd`, `1u.ms`, `rbndr.us`) are refused by name,
  the name and every subdomain, in any case and with one trailing dot, for
  link previews (and `og:image`/`og:url`) and proxy targets alike. They share
  one name-or-subdomain list with `localhost`, `internal` and `local` (so the
  bare names `internal` and `local` are refused too). The list is
  illustrative, not complete: names are still not resolved.

### Link previews

- **Fixed error messages.** `GET /api/metadata/og` answers a fixed message per
  failure class and never an error's own text: 403 with the refusal class
  (`Invalid URL format`, `Blocked scheme`, `Blocked hostname`, `Blocked
  private IP address`, `Blocked IPv6 address`), 413 for a page over 1 MB, and
  502 with `Too many redirects (max 5)` (the cap actually applied),
  `HTTP <status>`, `The page did not answer in time` or `The page could not
  be fetched`.
- **DOCTYPE parsing is pinned to the spec.** A `<!DOCTYPE …>` ends at its
  first `>`, a quoted public or system identifier included, as in every HTML
  DOCTYPE state; the scanner already did this, and new tests and the parse5
  differential (DOCTYPE fixtures, 900,000 generated cases) pin it, with no
  divergence beyond the documented unclosed `<title>`.

### Search

- **Search ignores case and separators and takes words in any order.**
  `summer sale`, `summer-sale`, `Summer_Sale`, `summersale` and `sale summer`
  all find `/summer-sale`; the words must all appear in the same field. Other
  text matches as typed (no accent folding, no percent-decoding), and
  everything the previous search found is still found. One matcher in
  `shared` (`search.ts`) serves the route list (`GET /api/routes`, the Routes
  page, Cmd+K, "View all", MCP `list_routes`), the QR list (the API, MCP
  `list_qrs` and the dashboard's QR store), the QR editor's route picker and
  the Cmd+K commands (`create route` finds Create New Route).
- **Route search covers path, target, type, status code, bucket and host
  header, and now the domain as typed** (only as typed, so a short path such
  as `/tv` does not list every route on a `.tv` domain), and only in the
  all-domains list: in a one-domain list every route shares the domain, so
  matching it would list them all.
- **An invalid list query is refused.** `GET /api/routes` answers 400 for a
  `limit` or `offset` that is not a whole number in range and for an unknown
  `type` or `enabled` value, as it does for an over-long search (all with the
  same JSON `Invalid query: …` answer); it never answers with an unfiltered
  list instead.
- **Results are ordered by relevance:** a path equal to the query (ignoring
  separators), then paths starting with it, other path matches, then matches
  in other fields, newest first on ties. Route lists without a search are
  newest first, on every page. Cmd+K shows the first 15 of that order and
  searches once the trimmed text has two characters.
- **Bounded cost:** word matching reads the first 1,024 characters of a field;
  a query is cut to 200 characters, and a cut query or one over 12 words
  matches as typed only. The `search` parameter of the route and QR lists and
  the MCP list tools takes at most 2,048 characters (OpenAPI `maxLength`); a
  longer one answers 400 (the route list used to ignore it and list every
  route). The dashboard cuts a longer paste to 2,048 characters first.

### QR codes

- **Link a code to a route from the editor.** Switch on **Link to a route**,
  then pick an existing route on the code's domain, or name a new one with its
  target: the editor creates it as a 302 redirect that keeps query parameters,
  then saves the code encoding the short link. If the code cannot be saved,
  the route is kept, reported with a View route action, and the next save
  reuses it instead of creating it again; a linked code's Reference is
  generated up front when empty, so a retry cannot create a second code. The
  editor notes another code already linked to the route, and the credential
  confirmation applies to the new route's target. If an edit that has just
  created the route finds the code deleted elsewhere, the route is reported as
  kept, with View route. An edit that does not touch the link never needs the
  linked route in the picker (deleted, still loading, or beyond the newest
  1,000 routes).
- **A failed save after the editor created the route says why.** When the
  code is refused after its new route was created, the message gives the
  server's own reason (an invalid field, an id already taken, an unreadable
  record) beside the kept route and View route; "could not be confirmed" is
  kept for an answer that never arrived. A retry after such an answer that
  finds the id taken by the very code it sent (same type, content and link)
  counts as saved instead of failing, but only when every value matches:
  type, content, link, description, tags and the whole design (colours,
  logo, size, margin, error correction, with the defaults the server fills
  in). Otherwise the save is refused with "A code with this reference exists
  with different values." instead of silently dropping the changes. The same
  goes for the new route: a retry after an uncertain route create that finds
  the route already there links it when it holds the values sent, and
  otherwise says the route exists with other values and offers View route,
  instead of failing every retry. Creating a code with an id already
  taken answers a JSON 409 `{ success: false, error: 'QR_ALREADY_EXISTS',
  message }`.
- **Edits send only what changed.** The QR edit dialog compares the form with
  what it showed when it opened and sends only the changed fields, checked
  against today's limits; an unchanged save makes no request ("No changes to
  save"). Tags are compared as the text the field shows, so stored tags it
  cannot show as they are (one holding a comma) are never rewritten. The Worker applies today's limits only to the fields an update
  sets, so a code saved under older limits (a longer description, more tags)
  can now have its design, link or any other field changed; setting an
  over-limit value is still refused. The updated record keeps only the fields
  a code defines, nested ones included (the payload keys of its type, the
  design keys), so an unknown stored field is dropped, from the audit
  snapshot too.
- **The dashboard reads QR answers with the Worker's tolerant read shape**
  (`parseStoredQR`, now in `shared`), so codes saved under older limits list,
  render and open instead of failing the dashboard's stricter check. The read
  shape is the write schemas minus their length and count caps only: formats
  are checked as on write (hex colours, the logo data-URI pattern, the
  error-correction level, the size, margin and aspect-ratio ranges, the URL
  scheme and the Wi-Fi rules, a linked route only on a url code, `createdBy`
  present), so a record that fails one is unreadable rather than half-read.
  The renderer also XML-escapes every attribute value it writes.
- **An unreadable code is never "not found".** A read, the image, an update
  and a create with its id answer a JSON 409 `{ success: false, error:
  'QR_RECORD_INVALID', message }` (the dashboard shows the message and never
  treats it as a deletion); the list shows it as "Unreadable record" with a
  Delete action only (MCP `list_qrs` marks it), and deleting it, with one read,
  records its id and key with `state: invalid`. A linked code whose route is
  unreadable still encodes the short URL; only a missing route falls back to
  the payload.
- **QR lists show the latest known version on every read.** The dashboard
  keeps the newest version of each code it has seen (from its own changes and
  every list) and applies it whenever a page is shown, not only when one is
  fetched, so a cached page shows an edit at once and hides a code that no
  longer matches its filters. Replaces the store that only added codes created
  in the session.
- **A deletion hides the code that was deleted, never its re-creation.** A
  deleted code and a code re-created later with the same id are told apart by
  `createdAt`, which the Worker sets at create and every update keeps. A
  delete now answers `{ deleted: true, id, createdAt }`, the `createdAt` of the
  record it removed (MCP `delete_qr` reports it too). The dashboard keeps one
  tombstone per deleted code, named by that answer, or, for a `QR_NOT_FOUND`,
  by the code the request was made for: its rows and late answers stay hidden
  however their clocks stamped them, every other version shows at once (a
  later `createdAt` is newer whatever the `updatedAt`), and deleting a code,
  re-creating it and deleting it again keeps both hidden, whatever order the
  replies arrive in. No clock is compared. A missing code answers a JSON 404
  `{ success: false, error: 'QR_NOT_FOUND', message }`; only that answer
  counts as a deletion. An edit or delete of a code deleted elsewhere closes
  the dialog with "already deleted".

### Route dialog

- **Edits send only what changed.** The dialog compares each field with what
  it showed when it opened, so an untouched field (a target saved before
  today's 8,192-character limit, an unset Force Download, a missing bucket) is
  never re-sent and refused, a switch turned on and off again sends nothing,
  and an unchanged save makes no request. Clearing a Cache-Control or Host
  header that was shown clears it. Changing the type sends every field the
  new type uses, so a redirect or proxy converted to R2 sends its bucket and
  Force Download explicitly. A route stored with a status code or bucket no
  write accepts today opens and edits like any other: the value is shown as
  stored, marked "not supported — choose another", so choosing a supported
  one (the default included) is a change and is saved, and a type change that
  would send the unsupported value waits until another is chosen.
- **Changing the type checks the target for the new type**, even when its
  text is untouched: a redirect needs an absolute URL (`mailto:` and `tel:`
  links included), a proxy an http or https URL, and an r2 route an object
  key the router would serve as it is, never a URL.
- **A path change and the other changes are one save.** Confirmed as a
  migration, the move and the rest of the edit go in one request, and the
  route is written once at its new path (`POST /api/routes/migrate` takes the
  changes as an optional body, checked like an update, credential
  confirmation included, before anything moves). Two writes to the same path
  within a second could lose the second, so a migration no longer saves the
  changes separately. "The route moved but its other changes were not saved"
  is shown only if the server moved the route without them. A route whose
  stored target is not a URL can still be moved: the target is only sent when
  it is edited. A body with no change besides the path (`{}` included, or
  only fields the API does not know) is a plain move, as with no body: no
  credential confirmation and no edit in the audit row.
- **A move or transfer moves the record it checked.** The API reads the
  route once (for the credential check, the merged record and the audit row)
  and confirms it is unchanged just before writing: a route deleted in
  between answers 404, one replaced in between 409 `ROUTE_SOURCE_CHANGED`
  (nothing moved; read it again and retry), one made unreadable 409
  `ROUTE_RECORD_INVALID`. It is never re-read and moved in place of the
  record that was checked. A move to the same path, or a transfer to the
  same domain, answers 400 before anything is read. An update and a
  path-change edit merge the changes the same way.
- **UTM tracking.** Redirect routes get a **UTM tracking** section: source,
  medium, campaign, term and content, each with a short explanation (a proxy
  replaces the target's query with the visitor's, so it has none). Values are
  lowercased as you type and capitals already in the target are converted
  once you edit the target or a UTM field; an untouched stored target is never
  rewritten by another change. Kebab-case is recommended. An edited tag
  replaces every occurrence of its key, a cleared one removes them, and the
  rest of the target is kept byte for byte. **Final target** shows what is
  saved, and the link preview and duplicate-target check use it. Dashboard
  only: the API and MCP keep the case they are sent.
- **Link-naming advice.** r2 links (and a new route named in the QR editor)
  show advice when the name carries a file extension, repeats the file's name,
  or holds a date or a version word (`final`, `draft`, `v2`); it never blocks
  a save. MCP `create_route` describes the same convention.
- **The dashboard shows the server's message for coded refusals**
  (`ROUTE_RECORD_INVALID`, `QR_NOT_FOUND`) instead of the code.

### Backups

- **A stored value that is not JSON no longer fails the nightly backup.**
  Such a value at a route or QR key is not a record anything can read (the
  API lists it as an unreadable row, to be deleted and created again). The
  backup leaves it out, counts it in the manifest (`kv.skippedNotJson`) and
  logs one fixed line naming its key, never its value, and backs up every
  other record. It used to stop every run until someone deleted the record.
  The archive holds JSON values only, so such a value could not be restored
  unchanged from it.

### Validated boundary reads

- **One reader.** KV values are read as text and parsed locally
  (`readKvJson`, `src/utils/boundary.ts`); stored strings and response bodies
  go through `readStoredJson` and `readResponseJson`. Each answers missing,
  valid or invalid and never throws a parser message; an invalid value is
  logged as one fixed line naming its category (and, for a route or QR code,
  its key), never the value. Every route and QR read helper passes that answer
  on, so no caller can mistake an unreadable record for a missing one.
- **An invalid stored route fails closed.** It is never served, and the
  lookup no longer falls through to a broader wildcard or to the host's
  service binding: the visitor gets a 404, and so does a preview of it. The
  lookup logs only the record it stopped at, never an unreadable broader
  wildcard behind the route that serves the request. `GET ?path=`, create,
  update (a toggle included), migrate and transfer over it answer a fixed 409
  `ROUTE_RECORD_INVALID`, and seed skips it; nothing is merged with it.
  Listings show it as a minimal row (`{ domain, path, invalid: true }`), which
  the Routes page flags as "Unreadable record" with a Delete action only and
  MCP `list_routes` marks. Deleting it is the recovery: `DELETE
  /api/routes?…&recover=invalid` (the Routes page's Delete on such a row, MCP
  `delete_route` with `recover_invalid: true`) deletes the record stored at
  exactly the listed key, and only when it cannot be read; a readable route
  there is refused (409 `ROUTE_RECORD_READABLE`). The listed path is used as
  it is, so a legacy key such as `/p?x` or `/Promo` can never resolve to the
  valid `/p` or `/promo` beside it and delete that instead. Its public URL is
  purged exactly as stored (`/p?x` as `/p%3Fx`), and its audit row records
  the key with `state: invalid`. The guard, now in `shared` and
  used by the dashboard too, is as tolerant as the shared `RouteSchema`
  without its write rules, so routes stored before today's write caps,
  without timestamps or with a status code or bucket no write accepts today
  still read and list.
- **Unreadable rows are told apart by the read, never by a field.** A
  readable route that happens to store an `invalid` property lists, filters
  and opens as the route it is; the clients recognise an unreadable row only
  by its exact shape. A KV read failure in the all-domains route list now
  fails the list, as the one-domain list does, instead of leaving the route
  out.
- **A stored redirect status code no write accepts answers 302.** A legacy
  value (`200`, `303`, `999`) used to be passed to the response as it was;
  the redirect and its link preview now use 302.
- **Listings read route keys only.** Keys that are not `{domain}:/…` (QR
  records and the optional rate limiter's `ratelimit:` entries, which hold
  client IP addresses) are skipped before they are read or logged.
- **QR records are validated before they are returned:** every field a reader
  uses, nested payload, design and `linkedRoute` fields included, with
  supported legacy forms normalised (a missing design or design field takes
  its default, a Wi-Fi payload without `auth` reads as `WPA`). An unreadable
  record is not found, can be deleted, and a create with its id answers 409.
  QR timestamps stay the Worker's clock; a client-sent `createdAt` or
  `updatedAt` is ignored (now pinned by a test). The Worker reads them with
  the shared read schema itself.
- **Other stored and remote values:** a malformed rate-limit entry resets its
  window; a Cloudflare audit cursor whose time is not a real time with an
  explicit zone (`Z` or `±hh:mm`; a stored `not-a-date` made every run fail)
  restarts the first-run window, and the cursor only advances to such a time,
  never past the run's own clock, so a future-dated entry cannot skip the
  ones before it; an audit-log entry that fails its shape, or has a missing
  or empty id, is recorded in a minimal form (its id or
  a hash of its canonical JSON, the same whatever its key order), its time,
  `unparsed`) and never its content; no entry is recorded twice: it is
  looked up from the run's own clock, from a day before the entry's own time
  when that is known and not in the future, else over the last 90 days, far
  longer than an entry can be fetched again (an entry dated in the future
  used to be recorded again on every poll); at 20 such rows
  a run stops before the next one, so a flood is recorded over several runs
  and the watermark never passes an entry it did not record; pagination
  counts the raw page; feedback context and screenshot-key
  columns read as their fallbacks; stored R2 audit details that are not a JSON
  object match no event (a stored `null` used to throw and retry the queue
  batch); a cache-purge answer that is not an object counts as a failure.
- **Request bodies** are read as unknown and validated; a feedback
  submission's `context` that is not JSON or not the context shape is now a
  400 `context metadata is not valid` instead of being stored as an empty
  context. The feedback context cap moved to `shared`
  (`FEEDBACK_CONTEXT_MAX_BYTES`).
- **Clients:** the shared API client reads the response envelope as unknown
  (a successful answer whose body is not a JSON object is a parse failure,
  and `error`, `message` and `meta` count only with their declared types; a
  failed response keeps the server's `error` and `message` text even without
  a `success` flag, as the admin-host 404 sends it, and a failed answer whose
  body is not JSON, such as `Route not found: /x`, is reported with that text,
  cut to 300 characters, instead of "Failed to parse response"). The client and the
  dashboard read a failed answer through one shared reader, so they agree
  on its code, and a code is an UPPER_SNAKE value only (`Internal Server
  Error` is text, never a code); the dashboard also shows a plain-text error
  body as the server wrote it instead of "Unknown error". The dashboard
  validates backup health, the Tailscale identity, feedback capture
  attachments, audit details and the Routes page's navigation hand-off. A
  coded refusal keeps its code on the client's error, its text written once,
  and an empty `error` or `message` reads as absent.
  The backup health schemas and one set of plain guards live in `shared`,
  used by the Worker, the dashboard and the client.
- **Gate:** `scripts/check-boundary-reads.mjs` (`pnpm run boundary:check`, in
  `pnpm run check` and CI) fails on a KV read typed or asked for as `'json'`,
  `.json<T>()`, `c.req.json<T>()` or an untyped `c.req.json()`, a `.json()`
  result cast with `as`, `JSON.parse(…) as T`, and an argument-free `.json()`
  or a `JSON.parse(…)` initialising, or assigned (`=`, `??=`, `||=`, `&&=`)
  to, a binding annotated with a type other than `unknown`
  (a union with `unknown` in it counts as `unknown`, unless `any` is in it
  too), looked for through `??`, `||`, `&&` and both branches of a
  conditional, with a `switch`'s whole case block searched for the
  declaration; a chain of assertions (`as unknown as T`) and a `'json'`
  argument behind an assertion are caught too. These patterns only; it is
  not a proof that every read is checked. A vetted case needs a real
  `// boundary-ok: <reason>` comment on the line of the read's own token or
  the line before it, and not inside a callback or argument of the read's
  receiver; text that only looks like one, in a string, template literal,
  regular expression or block comment, exempts nothing.
- **Audit.** A route edit that only switches the route on or off records the
  route key and `enabled` before and after. A migration that also edited the
  route records the record before it and the fields the edit set, as the API
  read them (never the path, an unknown field or the confirmation flag).
- **Cache purges survive a failed route lookup.** When the routes serving an
  R2 object cannot be listed, a replace, rename, move, delete or manual purge
  still purges the object's custom-domain URLs and reports the route lookup
  as incomplete (`routeDiscoveryComplete: false` in the manual purge's answer
  and audit row; the Storage page warns that links may still show the old
  version), instead of purging nothing.
- **MCP arguments are validated.** The MCP server checks every call's
  arguments against the tool's shared schema before anything is sent, and
  refuses a non-conforming one (a path that is not a string, an unknown
  bucket) naming the field; a missing domain still gets the same actionable
  message. `delete_route` takes `recover_invalid: true` for the exact-key
  recovery of an unreadable record. Numbers and true/false values sent as
  strings (`limit: "20"`, `days: "7"`, `size: "512"`, `enabled: "false"`),
  as some clients send every argument, are read as the values they spell, as
  the API read them before; anything else is refused, never guessed.
- **Dashboard browser baseline.** Dashboard code and the shared code it
  bundles call no ES2023 array method (`toSorted`, `toReversed`, `toSpliced`,
  `with`, `findLast`, `findLastIndex`), which the build target's older
  browsers lack; a gate test fails if one reappears.

---

## v1.37.2 (2026-10-06) — Bounded backup inflation; linear preview parsing; one outbound host policy; own-domain previews

**Why:** hardening of the backup verifier and the link-preview endpoint. The
v1.37.1 bomb bound rested on workerd's event-loop ordering, and an archive
with no newline was rescanned on every chunk. Meta-tag parsing backtracked:
about 52 KB of unclosed tags took tens of seconds. The preview fetcher and the proxy
validator kept two different, narrower block lists. Previews of links on the
Worker's own domains always failed, because a Worker cannot fetch a host it
serves through the public edge. A proxy wildcard path could climb out of its
target's base path, and a redirect's `preservePath` could cut into the path it
appended. No D1 migration.

**Route writes are bounded.** Field caps: `target` at most 8,192 characters,
`hostHeader` 253, `cacheControl` 256 (also `maxLength` in the OpenAPI inputs
and the MCP catalogue); the server enforces them, and the dashboard shows its
400 message. Record limits: the whole stored
record 64 KiB, and the route key `{domain}:{path}` 512 UTF-8 bytes (KV's own
limit). What each KV writer checks, on the exact record it stores:
- create and seed: every field cap, the record size and the key;
- update: the caps of the fields in its patch only, and the merged record's
  size and key, so a stored route already over a cap can still be toggled or
  edited elsewhere (the record's new `updatedAt` counts towards its size); a
  patch that only sets `enabled` skips the size check, so an oversized legacy
  route can always be disabled;
- migrate and transfer: the key and the record size;
- normalize-case: the key and the record size, reporting each refused record
  in its `errors` list while still answering 200.

A refusal is a 400 with a fixed message (`Route path is too long for this
domain`, `Route record is too large`, or the field's cap) and writes nothing.
Stored routes are not rewritten, and the route response schema
(`RouteSchema`) carries none of the write caps, so a stored route over one
still reads back. A route update answers 404 for a missing route before it
validates the patch. A seed batch is checked whole before anything is
written, a refusal names the offending `path`, and entries that normalise to
a key already in the batch are skipped, the first winning.

**Proxy routes:** a stored proxy target on a host the new policy refuses (an
IPv6 address outside global unicast, `100.64.0.0/10`, a documentation or
benchmarking range, a `.local`, `.internal` or `.localhost` name, a numeric
host that is not a canonical IPv4 address) now answers 502
`validation_error`. Check your proxy routes before deploying.

### Backups

- **The inflater bounds a decompression bomb itself.** Verification now
  inflates with pako (pinned exactly at 3.0.2) instead of the runtime's
  `DecompressionStream` and its paced 4 KiB pump. pako calls an output
  callback for every 16 KiB of output, inside `push`, and the inflated cap
  throws from that callback, so a small high-ratio archive delivered as one
  chunk stops within 16 KiB of the 16 MiB cap; the bound no longer depends on
  timer ordering. `INFLATE_SLICE_BYTES` is gone. Each chunk is pushed with a
  sync flush, so its records are checked before the next read is awaited.
  pako costs more CPU than the native inflater, so a very large archive may
  pass the CPU limit of the free Workers plan on a health call.
- **One gzip member, still.** A chunk that arrives after the member has ended
  is refused, and a tail inside the member's last chunk shows as fewer
  compressed bytes consumed (pako's `total_in`) than arrived; both are
  `Backup content verification failed`, as before, in any chunking. If a pako
  upgrade stops exposing that count, verification fails with the new fixed
  message `Backup verification cannot count compressed bytes (pako internals
  changed)` rather than passing unchecked.
- **Linear line splitting with a 1 MiB line cap.** Lines are split by
  searching only the newly inflated output, never the pending line again, and
  one record line is capped at `MAX_RECORD_LINE_BYTES` (1 MiB of UTF-8, counted
  in bytes). A longer line fails as `Backup content verification failed`, so a
  16 MiB archive with no newline is refused in milliseconds and never held
  whole. A line that crosses output chunks is held in one contiguous buffer
  that grows geometrically to the cap, so input delivered a byte at a time
  costs a dozen reallocations, not one retained piece per chunk.
- **Oversized records fail explicitly, before the write.** `backupKV` refuses
  a record whose line passes the cap with the new fixed message `Backup record
  exceeds the line limit (MAX_RECORD_LINE_BYTES)`, before any gzip, logged by
  prefix and listing index and never by key. Every API write is now checked
  as stored far below the line limit (route records at 64 KiB, QR records at
  192 KiB, with a QR's linked route path held to the route path rules and the
  512-byte key limit; a 2 MiB linked path used to be accepted), so only a
  record written before these caps or straight to KV can hit it.
- **Read failures stay read failures.** The source is cancelled only after the
  last read, so verification's own cancel can never turn a size, count or
  content failure into `Backup archive could not be read`.

### Link previews

- **Meta tags and the title are parsed in linear time.** One pass reads every
  tag in the page with HTML's attribute tokenizer states (a quote opens a
  value only after `=`), collecting attributes up to 16 KiB per tag; a longer
  tag is skipped whole to its real end. Comments (ended as HTML ends them:
  `<!-->` and `<!--->` at once, otherwise at `-->` or `--!>`), `<!…>` and `<?…>` are
  skipped; the content of `script` (with its escaped states), `style`, `xmp`,
  `iframe`, `noembed`, `noframes` and `noscript` is raw text, and that of
  `title` and `textarea` RCDATA, so no meta tag inside any of them, or inside
  another tag's attribute value, is read. Tag names end only at ASCII
  whitespace, `/` or `>`, so `<meta` followed by a non-breaking space is not a
  meta tag. 1 MB of adversarial markup parses in well under a second. The
  outputs and the entity decoder are unchanged, with four corrections: a
  value keeps an apostrophe inside double quotes (and the other way round), an
  unquoted value is read, `<metadata>` is no longer taken for a meta tag, and
  title text runs to `</title>` as RCDATA (`<title>a <b> c</title>` gives
  `a <b> c`); a `<title>` that is never closed gives no title (a `</title`
  with nothing after it is text, not an end tag). The script data states
  follow the HTML specification, and a differential run of 900,000 generated
  pages against a spec-conforming parser found no metadata it would not
  produce. A
  `property` match still wins over a `name` match, now the first in document
  order whatever the attribute order.
- **`og:image` and `og:url` must pass the host policy.** An image or canonical
  URL on a loopback, private, link-local, metadata or other refused host is
  dropped (`og:url` falls back to the fetched page), as a non-http(s) one
  already was. Because the operator's browser loads them, they also refuse a
  single-label name and the private-network suffixes `.ts.net`, `.lan`,
  `.home.arpa`, `.corp`, `.home`, `.intranet`, `.private` and `.localdomain`.
  Hostnames are not resolved, so a public wildcard-DNS name that answers with
  a private address (`*.nip.io`, `*.sslip.io`) is not caught.
- **Own-domain links are resolved in process.** A preview hop on a supported
  domain or on the admin host (`ADMIN_API_DOMAIN`, so a development deployment
  previews its own links) is answered from the same KV routes and service
  bindings the router uses, as the router would answer a visitor: a redirect
  route as a 3xx to the handler's destination (followed under the same
  five-hop cap; a `tel:` or `mailto:` destination gives the minimal result); a
  proxy route as its upstream, fetched hop by hop with each upstream redirect
  checked as a proxy target, reported under the public URL (never the
  upstream page's own `og:url`), with no error naming the upstream (the
  page's own `og:image` may still be an absolute upstream URL) (an
  upstream on one of our own hosts, a refused hop or passing the cap gives the
  minimal result); no route, or a disabled one, through the host's service
  binding if it has one, else 404. An r2 route, a path the Worker answers
  itself (`/health`, `/.well-known/security.txt`, `/api` and `/api/*`), or a
  URL with userinfo gives the minimal result. A trailing-dot host is resolved
  with its dot, as the router sees it, and a non-default port is fetched. The host policy, the per-hop 5 s timeout and the 1 MB body cap apply
  to every hop, in process or fetched. Only Worker-level behaviour is
  reproduced: edge rules, Access and zone redirects in front of the Worker are
  not applied. A parity test holds the Worker-answered paths to `src/index.ts`
  and the running Worker. The path is derived without building a `Request`,
  and an unexpected resolver failure is a bare `HTTP 502`, so no error text
  reaches the response. Previews record no analytics. Other hosts are fetched
  as before.

### Proxy and redirects

- **Wildcard paths stay under the target.** The remainder appended to a
  wildcard proxy target came from the router's decoded path, so `%5c` became
  `\`, which the URL parser reads as `/`, and `/docs/..%5c..%5cadmin`
  reached a path outside the target's base. The proxy now judges each raw
  remainder segment by its decoded text and every variant an upstream may
  derive from it by NFKC normalisation, by dropping ignorable code points
  (U+1806, which StringPrep maps to nothing, included) and by stripping
  combining marks, and forwards the visitor's raw segment byte for byte when it
  passes, so `;jsessionid`, `+`, `%40` and `[ ] |` reach the upstream as
  before. It answers 404, fetching nothing, for a segment that does not
  decode, or where any variant holds a `/` or `\` (fullwidth and division-slash
  look-alikes included), a C0
  or C1 control character or a `%hh`/`%u` that a second decode would act on,
  or has a core before any `;`, `?`, `#` or `:` that is empty or only dots, spaces,
  `+`, Unicode White_Space, combining marks or ignorable code points (`..;x`,
  `...`, `‥`, `..%C2%85`); for a remainder that starts with
  an empty segment; for a path the URL setter would change; and for a result
  outside the target's path. The query string passes through unchanged.
  **Legitimate inputs that now 404:** a bare `%` (`100%.pdf`), a literal `%`
  before two hex characters (`50%25de.pdf`), Latin-1 bytes (`caf%E9`), an
  encoded `/` (`@scope%2fpkg`), a parameter-only segment (`;jsessionid=X`), a
  segment of only dots, spaces, `+`, Unicode whitespace (U+0085 NEL, U+00A0,
  U+2028), combining marks or ignorable code points (`..%CC%81`), a C1 control
  character, an escape split by an ignorable code point (`%25%E2%80%8B2e`), a
  segment starting with `:` or a dot name followed by `:` (`..::$INDEX_ALLOCATION`),
  a division-slash look-alike (`a%E2%88%95b`), and a leading empty segment
  (`/docs//x`).
  `/docs/100%25.pdf` and `/docs/50%25off` still forward. **Accepted
  residuals:** best-fit code-page mappings outside NFKC (for example `¥` or
  `₩` read as `\` by a CP932 or CP949 IIS upstream), and upstreams that decode the whole request
  target before splitting it. A property test models sixteen upstream
  behaviours and checks that no forwarded path leaves the target's path.
- **One raw-remainder helper.** `rawWildcardRemainder` aligns the raw path
  with the route's base segment by segment, for the redirect's `preservePath`,
  the proxy and own-host previews. Slicing the raw path by the normalised
  base's length sent `//blog/post` to `…/xg/post` and `/%62log/post` to
  `/xog/post`; both now reach `…/post`. A raw base segment that decodes to a
  separator (`/docs%2Fv1/page` matched against `/docs/v1/*`) is 404.
- **Known limitation: proxy redirects.** The proxy handler follows upstream
  redirects with the runtime's `fetch`, so a redirect hop is not checked
  against the host policy, and with the
  `retain_authorization_on_cross_origin_redirect` compatibility flag visitor
  request headers, `Authorization` included, can reach a redirect target on
  another origin.
- **Long request paths are a 404, not a 500.** KV refuses a key over 512 bytes
  even on read, so route lookups no longer ask for one.
- **A refused path records no analytics.** A preservePath or proxy request
  whose path the route refuses is a 404 decided before dispatch: no click or
  proxy row is recorded, and its unified traffic event is `not_found`.

### Security

- **One outbound host policy** (`src/utils/host-policy.ts`) for the preview
  fetcher (every hop) and the proxy target check: names (one trailing dot
  stripped, empty labels and non-canonical numeric hosts refused, `localhost`,
  `*.localhost`, `*.internal`, `*.local` and internal metadata names refused),
  a numeric IPv4 block list of every non-public range, and an IPv6 allow-list
  of global unicast `2000::/3` minus Teredo, documentation, benchmarking,
  ORCHID and 6to4. Hostnames are not resolved.
- **Dependency audit:** `pnpm audit` reports no known vulnerabilities, with
  pako added.

---

## v1.37.1 (2026-10-06) — Failed backups fail loudly; health survives R2 errors; security headers on every dashboard path

**Why:** follow-ups to v1.37.0, from its own follow-up list and from a second
look at its backup, health and dashboard changes. A failed nightly backup was only
logged, so the cron invocation still counted as a success and no failure alert
could see it. Backup health answered 500 when R2 failed a listing or a HEAD,
instead of the 200 critical report the endpoint promises. The dashboard's nginx
served `/assets/`, `/env-config.js` and `/health` without its CSP and other
security headers. No REST API or storage change; no D1 migration.

### Backups

- **A failed backup now fails the cron invocation.** The scheduled handler
  logs `[Scheduled] Backup failed: <message>`, then rejects its `waitUntil`
  promise with `Backup failed: <message>`, which the runtime records as the
  invocation's outcome, so Cron Events and Workers observability show the
  failure. The unified-traffic prune now has its own `waitUntil` instead of
  sharing a `Promise.all` with the backup, so a failed backup neither cuts the
  prune short nor stands in for its result.
- **Backup failures carry fixed text only.** `<message>` is the message of a
  backup integrity, listing or archive-read error (each fixed text), or
  `BACKUP_BUCKET not configured`, else `Storage or platform error`
  (`fixedBackupFailure`, decided by error class). Before, the raw error went
  into the log line and would have gone into the rejection, and a KV value
  that was not JSON reached both through the runtime's parse error, which
  quotes the start of the value. `backupKV` now reads values as text and parses
  them itself: a malformed value fails with `KV record is not valid JSON`, with
  no cause, and is located in the log by its listing prefix and index, never
  its key or value; a stored JSON `null` is still skipped. Any other error is
  logged once, as it is (`[Backup] Platform error:`), except a `SyntaxError`,
  logged by name only; the duplicate `[Backup] Failed:` line is gone.
- **What a failed run leaves behind.** A run that fails before its archive
  write writes nothing. One whose manifest write fails has already stored the
  archive it verified; a re-run verifies its own archive and overwrites both
  objects, so re-running is safe either way.
- **Backup health answers 200 whatever R2 does** (whenever `BACKUP_BUCKET` is
  bound; without it the endpoint answers 503, as before). Each R2 failure is a
  critical issue with its own fixed message: a failed list call, on any page,
  `Backup listing failed`; a failed HEAD `Backup files could not be checked`,
  with `filesComplete: false` and no archive scan; a failed manifest GET or
  body read `Backup manifest could not be read`, no longer reported as a
  missing manifest; a rejected archive GET or an archive stream that fails
  mid-read `Backup archive could not be read` (`BackupReadError`), no longer
  reported as a content failure. A read rejected by verification's own cancel
  (workerd rejects a pending read on a cancelled native stream) is not a read
  failure, so a size, count or content failure is still reported as such. Each R2 error is logged and never put in the
  response; the list, head and manifest failures used to escape as a 500. Only
  the R2 calls are wrapped, so a programming error still throws rather than
  pass for an R2 outage.
- **The listing-cursor error is matched by class.** KV and R2 listings throw a
  `BackupListingError` (message unchanged, `Backup listing cursor invalid`),
  and health recognises it by class, never by its text.
- **One gzip member, pinned.** A verifier that stops after the first gzip
  member would accept trailing bytes. The runtime's `DecompressionStream`
  refuses them; new tests pin that for trailing junk and for a second member,
  in one chunk, split at the member boundary, across chunks and byte by byte,
  both in memory before the write and as a stored R2 object.
- **A decompression bomb stops at the cap.** workerd's `DecompressionStream`
  inflates each written chunk in full before any of it is read, so a small,
  high-ratio archive delivered as one chunk could expand far past the 16 MiB
  inflated cap before the cap was checked. Verification now writes the archive
  to the inflater in slices of at most 4 KiB (`INFLATE_SLICE_BYTES`), and only
  once the previous slice's output has been read, so at most one slice's
  output, about 4 MiB, is held. Slicing alone was not enough: the inflater
  accepts every write at once. "Read" is inferred from timing: workerd
  settles a read of already-queued output before a 0 ms timer (measured at the
  deployed compatibility date), and the bomb test's write count pins that
  ordering; if it changed, the bound would degrade towards the archive's full
  expansion. The line buffer can additionally hold up to the inflated cap.
  If the inflated stream ends while archive bytes are still unwritten, the
  scan fails as a content error instead of waiting.

### Link previews

- **A body cancel that rejects no longer replaces the result.** Cancelling an
  unread body on an already-errored stream could reject, and that rejection
  replaced the preview's real outcome (the size-limit error, the HTTP status,
  the minimal non-HTML result or the next redirect hop). Every cancel now drops
  its own rejection.

### Dashboard

- **Security headers on every path.** nginx drops all server-level
  `add_header` directives in a location that has its own, so `/assets/`,
  `/env-config.js` and `/health` were served without the CSP, HSTS,
  `X-Frame-Options` and the rest. Cache-Control now comes from a `map` sent by
  one server-level `add_header`, and `/health` sets its type with
  `default_type`, so no location uses `add_header`; the Cache-Control values
  are unchanged. `scripts/check-dashboard-security.test.mjs` fails on any
  location-level `add_header`. **Dashboard container deployers:** rebuild the
  image to pick this up.
- **Navigation state is cleared through the router.** The Routes page (opened
  from Storage with a route to edit) and the QR page (opened from Save as QR
  Code on a domain) cleared the hand-off with
  `window.history.replaceState({}, '')`, behind React Router's back, which left
  its `location.state` stale. Both now use `useClearNavigationState`
  (`admin/src/lib/navigation-state.ts`), a replace navigation to the same path,
  query and hash with `state: null`.

### MCP

- **The `linkedRoute.path` catalogue entry carries its constraints.** `create_qr`
  and `update_qr` advertised only the path's type, so a client could send a path
  the server then refused. It now declares `minLength: 1` and `pattern: '^/'`,
  and a test checks the catalogue accepts and refuses the same paths as
  `QRLinkedRouteInputSchema`.

### Security

- **`source-map-js` raised to 1.2.2 (Dependabot alert, high).** The vulnerable
  1.2.1 reached the tree only through dev tooling (`magicast`, used by the
  Vitest coverage providers, and `@tailwindcss/node`), both of which pin it, so
  Dependabot could not raise it. A `pnpm.overrides` entry,
  `"source-map-js@<1.2.2": "1.2.2"`, lifts every copy; `pnpm why source-map-js`
  now lists 1.2.2 only. Nothing in the Worker bundle changes.

### CI

- **Each CI test runs once.** Root, `shared`, `admin` and `mcp` run only under
  coverage; `slackbot`, which has no coverage run, keeps its plain run. A gate
  (`scripts/check-ci-test-coverage.mjs`, in `test:gates`) fails when a
  workspace package with tests is run by neither, and credits only exact,
  unconditional commands.
- **Version tag pushes skip CI.** A `v*` tag's commit is tested by the run for
  its branch, and no deployment runs from tags; trust a tag only once that run
  has finished green. Other tags still run CI.
- **Each `main` run is isolated.** Every run on `main` has its own concurrency
  group, so a later push neither cancels nor replaces it; a newer push to any
  other branch still cancels that branch's older run.
- **The heavy backup tests carry a 30 s timeout,** after one passed Vitest's
  5 s default on a slow runner.

### Follow-ups from v1.37.0 now done

Rethrow a failed backup; detect the listing cursor error by class; keep the
security headers on the nginx `/assets/`, `/env-config.js` and `/health`
locations (through a map rather than by repeating them); drop the
`LISTING_CURSOR_INVALID` alias in `src/backup/health.ts`; tell an R2 read error
from corruption in health (its own message now, though still critical, not the
suggested warning). Still open: the QR pending store's handling of a newer
pending edit against a stale listing, which waits for a redesign of that store.

---

## v1.37.0 (2026-10-05) — Writes name their domain; backups are verified before they count; a hardened dashboard container

**Breaking for direct API callers:** REST writes now require a domain, in the
`X-Domain` header or the `?domain=` query parameter. A route or QR write that
names none, or names two that disagree, answers 400 and writes nothing. The
dashboard, the MCP server and the shared `EdgeRouterClient` already send one.
No D1 migration.

**Dashboard container deployers:** `admin/nginx.conf` is now
`admin/nginx.conf.template`, rendered by the start scripts when the container
starts; never mount or copy the template as an nginx config, because its
placeholders are not valid CSP sources. The image takes only
`VITE_API_URL` at build time and reads `ADMIN_API_KEY` from the container's
environment. An optional `R2_PREVIEW_ORIGINS` allows PDF previews from your R2
custom domains; a malformed value stops the container rather than reaching the
header. **Expose the dashboard only on a private network or behind an
authenticating front door** (Tailscale Serve, Cloudflare Access or similar):
the plain image serves `/env-config.js`, holding the full admin key, to anyone
who can load the page. The compose files now publish it on `127.0.0.1` only.

**Why:** the admin API defaulted a write's domain to the admin host, which is
itself a supported domain, so a write that forgot its domain landed in the
wrong namespace without an error. The daily backup wrote whatever it read
without checking it could be restored, dropped falsy values, and read KV one
key at a time, which fails above about 1,000 records. The dashboard container
could carry a developer's admin key into the image, did not build in its
default form, and its CSP reported an eval violation on every load (zod's
probe) and blocked the PDF previews.

### Admin API

- **Route create, update, delete, seed and migrate, and QR create, update and
  delete, require a domain** in `?domain=` or the `X-Domain` header. Without
  one the request answers 400 `An explicit domain is required (X-Domain header
  or domain query parameter).` and nothing is written. The old fallback was
  `ADMIN_API_DOMAIN`, and the admin host is itself a supported domain
  (`bifrost.example.com` in the example config), so a write without a domain
  landed in the admin host's namespace without an error. Reads that need one
  domain (a route by `path`, QR codes) keep that default, and only when it is
  a supported domain; otherwise they answer 400. This closes follow-up 1 of
  v1.35.0.
- **A route or QR request whose `X-Domain` header and `?domain=` disagree
  answers 400** `Conflicting domain parameters: …` instead of silently using
  the header: writes, single-domain reads and route lists alike. The analytics
  endpoints read only `?domain=` and ignore `X-Domain`.
- **The OpenAPI schema marks every write with `DomainQueryWrite`** (optional in
  the spec, because the header can carry the domain instead).
- **A QR create or update must link a supported domain** (`linkedRoute.domain`,
  400 otherwise); the handlers still require it to be the QR code's own domain.
  Stored records are read as before, so a domain retired later never makes one
  unreadable.
- **`GET /api/metadata/og` follows at most five redirects.** It had no cap, so
  an A→B→A loop ran until the Worker's subrequest limit; past the cap it now
  answers 502 with `Too many redirects (max 5)`. Each hop is still SSRF-checked
  and has its own 5 s timeout. The cap is checked before the `Location` header
  is read, so at the cap every 3xx (no `Location`, a malformed one or an SSRF
  target) ends as `Too many redirects`.
- **Link previews release every body they do not read to the end** — a
  redirect, an error answer, a non-HTML file, a `Content-Length` over the 1 MB
  limit, or a stream that runs past it — so no early exit leaves a connection
  open or keeps the rest of a large body arriving.
- **Link previews decode HTML entities in one pass.** The old chain decoded
  twice (`&#38;amp;` became `&`), and astral or surrogate references produced
  invalid strings; `&#0;` and surrogates now give U+FFFD and out-of-range
  references are left as written. A page's `og:image` and `og:url` are kept
  only when they resolve to `http:` or `https:`, so a `javascript:` or `data:`
  value is dropped.

### Backups

- **A backup is verified before it is written, and a failed one writes
  nothing.** The daily job checks the gzip in memory (the stream must be
  complete with a valid checksum, every line a `{key, value}` record with a
  non-null value, no key repeated, and the count equal to the records it read),
  then writes the archive once, with its SHA-256 so R2 refuses a corrupted
  upload and its record count as `routeCount` metadata, and then
  `manifest.json`. There is no temporary object. A run that fails writes
  nothing, so the previous backup stays in place and the health check turns
  warning, then critical, as that backup ages.
- **Archives are capped at 16 MiB, compressed and inflated,** enforced while
  streaming. The cap is derived from the write schemas: 50 QR codes with the
  largest logo plus 10,000 typical routes fit with room to spare. The job
  counts the serialised records while it reads KV and stops as soon as they
  pass the cap, with `Backup exceeds the size limit (MAX_BACKUP_BYTES)`, before
  any gzip and without reading the rest of the namespace.
- **Each failed check has its own message:** missing or empty archive, size
  limit, record count mismatch and duplicate key. None names a key or a value;
  decoder and JSON errors stay `Backup content verification failed`. The
  backup also stops on a duplicate key while reading, and on a KV listing page
  that is truncated without a cursor or repeats one.
- **The backup reads KV in bulk.** KV allows 1,000 operations per invocation
  on every plan and counts a bulk read as one; the job read one key at a time,
  so it failed above about 1,000 records. It now reads 100 keys per call, about
  11 operations per 1,000 records, which holds about 89,000 records; the 16 MiB
  byte cap is reached first for any record over about 190 bytes. Records keep
  their order and values.
- **Falsy values are backed up.** A record whose JSON value was `false`, `0` or
  `""` was dropped by a truthiness check and lost on restore.
- **The health check is stricter:** it lists every page of `daily/` before
  picking the latest backup, validates the manifest's version, date and
  archive path, treats an empty file as missing, and re-verifies the latest
  archive's contents against the archive's own record count without loading
  its records. A failed check is critical and reports its fixed message; a manifest whose count no
  longer matches its archive (a manifest write that failed on a same-day
  re-run, or two overlapping runs) is a warning. It reports the archive's
  record count and inflated size (`lastBackup.archive`) and warns past half
  the cap. A broken listing cursor is reported as a critical issue, and a
  listing page without directory prefixes counts as none; the endpoint still
  answers 200.
- **A restore rehearsal test** writes routes and a QR code, backs them up,
  empties the namespace, restores from the verified archive and exercises the
  result through the Worker. R2 file content is not in the backup and is
  recovered separately.

### Dashboard

- **A newly created QR code stays visible.** KV listing is eventually
  consistent, so a list fetched right after a create could miss the new code.
  Codes created in the session are now merged into the first page of every
  list for their domain whose filters match (the Worker's own filter) until the
  server lists them, the code is deleted, or five minutes pass. Page 1 grows by
  those codes rather than dropping a server row, and the list's total and page
  count stay the server's, so the pagination never announces a page that does
  not exist. The User Guide explains where a new code appears.
- **Route and QR writes always name a domain.** From the all-domains view the
  route's own domain is sent; a route with no domain shows an error instead of
  being sent.
- **"Save as QR Code" on the Routes page** uses the route's own domain (or the
  filtered one) and opens the QR page on that domain; it no longer falls back
  to the first domain in the list.

### Dashboard security and container

- **No eval violation under the dashboard's CSP.** The static policy
  (`script-src 'self'`) refused zod's `new Function` probe, so every load
  reported a `script-src` eval violation. Zod now runs jitless:
  `admin/src/lib/zod-jitless.ts` is `main.tsx`'s first import and shares a
  dedicated `zod` chunk with zod, because import order alone did not survive
  chunking. A boot check logs if zod is not jitless. The fix is never
  `'unsafe-eval'`.
- **PDF previews load under the CSP.** `object-src 'none'` blocked the storage
  and route-editor PDF previews served from the R2 custom domains. The nginx
  config is now a template (`admin/nginx.conf.template`) rendered at container
  start by `admin/scripts/render-nginx-conf.sh`: `R2_PREVIEW_ORIGINS`
  (space-separated bare `https://host[:port]` origins) joins `object-src` and
  `frame-src`. Unset, the policy keeps `object-src 'none'` and
  `frame-src 'self'`; any other value stops the container before nginx starts.
  The rendered file is written atomically.
- **The API key can no longer break or inject into `env-config.js`.** Both
  start scripts pasted `ADMIN_API_KEY` between double quotes, so a `"`, `\` or
  newline in the key broke the file and a crafted value could add script to
  every dashboard page. `admin/scripts/write-env-config.sh` now writes the key
  as a JSON string literal, escaping quotes, backslashes and every control
  character, and writes the file atomically.
- **The default dashboard image builds.** Its Dockerfile copied an
  `admin/scripts/start.sh` that did not exist; the script now exists, renders
  the nginx config, writes `env-config.js` and starts nginx. The Tailscale image
  renders before `tailscaled` starts.
- **`admin/docker-compose.yml` builds** with the repository root as its
  context (the Dockerfile copies the workspace from there), and the production
  and Tailscale compose files pass `ADMIN_API_KEY` (and optionally
  `R2_PREVIEW_ORIGINS`) to the container.
- **The documented build no longer passes the API key as a build argument.**
  The README and the CI/CD example passed `--build-arg VITE_ADMIN_API_KEY`,
  which the Dockerfile never declared, so it did nothing (and the example put a
  secret into build arguments). `ADMIN_API_KEY` is runtime container
  environment; `VITE_ADMIN_API_KEY` is for local development only.
- **The admin key can no longer be built into an image.** `COPY admin/` put
  `admin/.env.local` into the build stage, and the dashboard read
  `VITE_ADMIN_API_KEY` in every build, so a developer's local key was inlined
  into the shipped bundle. `.dockerignore` now keeps every `.env` and
  `.env.*` file (except `.env.example`), `.dev.vars` and `admin/auth.env` out
  of the build context, and `admin/src/env.ts` reads `VITE_ADMIN_API_KEY` only
  in development. `auth.env` and the mounted Tailscale state `admin/tailscale/`
  are ignored by git and kept out of the build context too.
- **The compose files publish the dashboard on `127.0.0.1:3001` only,** and the
  README's `docker run` example does the same, with a warning never to expose
  the plain image directly to the internet.
- **Both images remove nginx's stock site,** so a launch that bypasses the start
  script finds no config rather than one without the dashboard's CSP and
  headers.
- **`write-env-config.sh` stops if encoding the key fails** instead of writing
  a broken `env-config.js`; the previous file stays in place.
- `scripts/check-dashboard-security.test.mjs` (in `test:gates`) pins the
  template's CSP and placeholders, the renderer's accepted and refused values,
  an exact round trip of hostile keys through `env-config.js`, the failing
  encoder, the `.dockerignore` exclusions, the loopback ports and the stock
  site's removal, and runs one production build with a synthetic
  `VITE_ADMIN_API_KEY` to check the key is absent from the bundle.

### MCP

- **`create_qr` and `update_qr` advertise `linkedRoute` as `{ domain, path }`,
  both required, with `domain` enumerated** like every other domain field, and
  their input schemas accept only a supported domain. This closes the
  `linkedRoute.domain` part of follow-up 2 of v1.35.0. The MCP server's own
  `requireDomain()` guard is unchanged: it refuses a missing domain, and the
  API refuses an unsupported one.

### Follow-ups

- **Link previews: one deadline across redirect hops.** Each hop has its own
  5 s timeout, so a preview that follows five redirects can take about 30 s.
- **Backup health verifies the archive on every call,** and reads each object
  twice: a HEAD for the file check, then a GET of the same objects for the
  manifest and the content scan. Record a verified archive's SHA-256 or ETag
  and skip the scan while the stored object still matches, and take sizes from
  the GET instead of a separate HEAD.
- **Backup health cannot tell an R2 read error from corruption.** Both are
  reported critical as `Backup content verification failed`; report R2 errors
  as a warning and only a content failure as critical.
- **A new QR code can be missing from MCP `list_qrs`, the REST API and other
  browser tabs** until KV listing catches up: only the dashboard that created
  it merges it. A server-side recent-writes key would give every client the
  same list.
- **A failed backup still completes the cron invocation.** `handleScheduled`
  returns `{ success: false }` and the scheduled handler only logs it, so an
  invocation-error alert never sees it. Rethrow after logging.
- **Keep the admin key out of the browser.** Proxy `/api` through nginx and add
  `X-Admin-Key` server-side, so the key never reaches the browser and
  `/env-config.js` no longer carries it.
- **A pending QR code can show on page 1 after the server has moved it to page
  2.** The pending store drops a code only when the page it merges into lists
  it, so a code the server lists on a later page still appears on page 1 for up
  to five minutes.
- **Detect an invalid backup listing cursor by error class,** not by matching
  the error's message text.
- **The 16 MiB backup cap is all-or-nothing across every domain.** About 120
  QR codes with the largest logo, or one route target of several MiB, stop
  every backup until `MAX_BACKUP_BYTES` is raised; health warns from 8 MiB.
  Possible remedies: skip and report oversized records, or stream the gzip so
  the cap can be higher.
- **Release the collected `lines` array after the join** in `backupKV`. At the
  cap the job peaks at about 48–70 MiB (the lines, the joined NDJSON and its
  gzip).
- **The backup's byte counter is one byte stricter than the verifier:** it
  counts a newline after the last record, which the joined NDJSON does not
  have.
- **Repeat the security headers in the nginx `/assets/`, `/env-config.js` and
  `/health` locations.** A location with its own `add_header` does not inherit
  the server-level ones.
- **Add a shared `nextCursor` helper** for the R2 and KV listings, and drop the
  `LISTING_CURSOR_INVALID` alias in `src/backup/health.ts`.
- **Simplify the double read in `getDomainFromRequest`,** which reads each
  selector once for the conflict check and again to validate it.

---

## v1.36.2 (2026-10-02) — Partial route updates keep stored flags; request-body validation; TypeScript 6

**Why:** a maintenance release with one behaviour fix that matters to every
operator. `PUT /api/routes` wrote four stored fields the request never named, so
a one-field edit could put a disabled route back in service. Alongside it: the
admin write endpoints now refuse malformed and wrong-typed bodies instead of
storing them or answering 500, the default Worker runtime moves forward eighteen
months, the toolchain moves to TypeScript 6 with the strictness flags the code
had been written without, and every known dependency advisory is cleared.

### Fixed

- **A one-field route update no longer re-enables a disabled route or resets its
  flags.** `UpdateRouteSchema` was derived from the create schema with Zod's
  `.partial()`, which makes a field optional but KEEPS its `.default()`. Parsing
  `{ "cacheControl": "no-store" }` therefore also produced `enabled: true`,
  `preserveQuery: true`, `preservePath: false` and `forceDownload: false`, and
  `updateRoute` spreads the parsed body over the stored record. Any update that
  left `enabled` out re-enabled a disabled route — reachable from the API and
  from the MCP `update_route` tool — and every update that left the other three
  out, including the enable / disable toggle in the dashboard, MCP
  `toggle_route` and the Slack bot, reset `preserveQuery`, `preservePath` and
  `forceDownload` to their create defaults. The update schema now declares those
  four as plain optionals: an update writes the fields it names and leaves the
  rest as stored. Create defaults are unchanged. **Check routes you disabled and
  later edited**, and routes whose preserve-query, preserve-path or
  force-download setting differs from the default: an earlier edit or toggle may
  have changed them.
- **Admin write endpoints validate their JSON body before touching storage.**
  Storage rename, move, metadata and comment, and route transfer, read the body
  through a type cast, so a wrong-typed field reached R2 or KV — a numeric
  `contentType` was stored as `"5"`, a `null` one as `"null"` — and malformed
  JSON or a non-string key answered 500. Each now parses the body with a schema
  first and answers 400 with no storage call. Route create, update and seed
  answer malformed JSON with 400 `Invalid JSON body` instead of 500; update
  refuses a body that is not a JSON object (a `null` body used to reach KV as an
  empty patch before failing). The schemas gate types only and add no new
  limits, so every body accepted before is accepted now.
- **A storage move with an empty `destinationKey` is refused.** It skipped key
  validation and wrote to the empty key; it now goes through the same check
  that already refused an empty source key.
- **`updateRoute` keeps the stored `type` and `target` when a patch carries
  either as `undefined`.** A parsed JSON body never produces that shape, so no
  API caller is affected; a direct caller used to write a record with no type.
- **`/.oxlintrc.json` is denied** alongside the other tooling-config paths in
  the sensitive-path middleware.

### Security

- **`pnpm audit` reports no known vulnerabilities** (19 advisories before: 4
  high, 12 moderate, 3 low). All four packages are transitive: `undici` (the
  test pool's local runtime) and `brace-expansion` (ESLint) are development
  tooling, `ip-address` arrives through the MCP SDK and `fast-uri` through a
  dashboard form library. None is in the Worker bundle. Each is fixed through
  its existing `pnpm.overrides` entry, raised to a patched version:

  | Package | Advisories | Override now resolves |
  |---------|-----------|-----------------------|
  | `undici` | 10, incl. GHSA-rfgv-xxqx-mfg5 and GHSA-w293-vg96-wgc3 (high) | 7.29.1 (8.x target 8.10.2) |
  | `brace-expansion` | GHSA-qhr7-859c-m2p7, GHSA-6j4f-fj2g-mc7p (high), GHSA-q2hr-2g5m-vwhr | 5.0.12 |
  | `ip-address` | GHSA-rpw4-54j3-4h4q, GHSA-2vr4-cq9g-pvrc, GHSA-j6r3-76f7-8jcv, GHSA-h3mg-xc3c-68pw | 10.7.3 |
  | `fast-uri` | GHSA-hrr3-gc8f-f4qj, GHSA-jvvf-x445-j334 | 4.2.1 (floor `>=4.1.5 <5`) |

  No override was removed or loosened; the `hono` and `fast-uri` floors gained a
  ceiling at the next major.
- **The dashboard build strips HTML comments to a fixed point.** The transform
  that keeps maintainer notes in `admin/index.html` out of the shipped page made
  one replacement pass, which could leave a comment behind: removing an inner
  comment can join the text around it into a new one, and a comment that was
  never closed matched nothing and shipped whole. The replacement now repeats
  until the output stops changing, and an unterminated comment fails the build.
  The only input is the repository's own file at build time, so this was never
  reachable by a visitor; today's built page is byte-identical.
- **Secrets are scanned before a commit exists.** The pre-commit hook runs
  gitleaks on the staged changes with the same `.gitleaks.toml` as CI, then
  lint-staged. With no local `gitleaks` binary it warns and continues.

### Changed

- **`compatibility_date` moves from 2025-01-01 to 2026-07-22 in both Workers.**
  `wrangler.toml` is the default a self-hoster deploys, so this is the runtime a
  new deployment gets. One flag is held back:
  `retain_authorization_on_cross_origin_redirect` stays listed because the proxy
  handler forwards a visitor's `Authorization` header and follows redirects, and
  whether an upstream depends on that cannot be known from the code. The date
  stops short of 2026-08-04, so Node.js compatibility does NOT become default-on.
  The bundle is byte-identical across the change. **An existing deployment
  should take the new date as its own deploy, to a development environment
  first**, then review its proxy routes and remove the held-back flag.
- **Tests read the runtime settings that ship.** The Workers test pool declared
  its own compatibility date and enabled `nodejs_compat`, which the Worker
  config does not have. It now reads the date and flags from `wrangler.toml`, so
  the two cannot drift.
- **TypeScript 6.0** (`typescript@~6.0`) in all five packages. The range is a
  tilde on purpose: npm's `latest` tag is TypeScript 7, which the lint toolchain
  cannot use yet.
- **Stricter compiler flags, with the code fixed to match.** `noImplicitOverride`,
  `noImplicitReturns`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax` and
  `noPropertyAccessFromIndexSignature` are on in every project;
  `noUncheckedIndexedAccess` everywhere except the Worker;
  `exactOptionalPropertyTypes` everywhere except the dashboard app. The two
  exceptions and their reasons are recorded in `CLAUDE.md` → TypeScript
  configuration. The fixes are type declarations, bracket reads, explicit
  returns, guarded indexed reads and omitted option keys, each chosen to keep
  the previous behaviour.
- **Oxlint now loads its config.** The file was named `oxlint.json`, which Oxlint
  does not auto-discover, so only default rules ran. It is `.oxlintrc.json` now,
  with every disabled rule listed with its reason in `CLAUDE.md`.
- **Node pins name the 24 line.** `.nvmrc` is `24`, and `@types/node` is `^24`
  in every package so code cannot type-check against APIs Node 24 lacks.
- **OpenAPI `info.version` is level with the release again.** It was left at
  1.36.0 by v1.36.1; it and the `check-openapi` gate's expectation are 1.36.2.

### Dependencies

- **Wrangler 4.131.0 -> 4.146.0**, still pinned exactly in the root and
  `slackbot` packages, with both `worker-configuration.d.ts` files regenerated.
  The dry-run bundles are byte-identical before and after.
- **In-range sweep:** `hono` 4.13.12, `zod` 4.6.5, `drizzle-orm` 0.45.3,
  `drizzle-kit` 0.31.11, `@modelcontextprotocol/sdk` 1.31.0,
  `@tanstack/react-query` 5.104.0, `react-hook-form` 7.89.0, `react-router`
  8.4.0, `tailwind-merge` 3.7.0, `vite` 8.3.2, `@biomejs/biome` 2.5.15, `oxlint`
  and `eslint-plugin-oxlint` 1.86.0, `eslint` 10.11.0, `typescript-eslint`
  8.71.0, `eslint-plugin-react-refresh` 0.5.7, `lint-staged` 17.6.0, `tsx`
  4.23.15, `yaml` 2.9.1 and `happy-dom` 20.14.5.
- **Held back deliberately:** TypeScript 7, Vitest 5 and the coverage packages,
  `@cloudflare/vitest-pool-workers` 0.22 (a 0.x minor is a breaking line),
  `@types/node` 26, `@tanstack/react-table` 9 and `lucide-react` 1.x — each
  needs its own migration pass.

### Behaviour to know about

- **Editing a disabled route no longer trips the credential-target guard.** The
  guard reads the route as it will be after the update. An edit that leaves a
  disabled route disabled was refused before only because the same edit was
  about to re-enable it; re-enabling is still guarded.
- **`forceDownload` survives a change of route type.** The dashboard form sends
  it only for an `r2` route, so changing an `r2` route to another type leaves a
  stored `true` in place instead of resetting it. Only the R2 handler reads it.
- **The migration 0012 replay gate tolerates Wrangler's newer SQL splitter**,
  which keeps the comment block that precedes a statement attached to it. The
  gate strips only LEADING comment lines; a header line that lost its `-- `
  prefix still fails it.

### Tests

New: request-body cases for every validated endpoint (malformed, wrong-type and
missing-field bodies are 400 with no storage call, and previously accepted
bodies still succeed); the partial-update contract through the real `PUT`
handler and on the schema, including a test that fails when a create default is
added without an update entry; `updateRoute` keeping the stored type and target;
and the two ways a comment used to survive the dashboard build.

---

## v1.36.1 (2026-09-19) — Simplified credential policy

- Replace recursive URL reconstruction with bounded inspection and whole-field masking; preserve ordinary campaign fields and use one name-based policy across analytics streams.
- Protect stored destination copies in analytics, proxy error logs, and audit snapshots without changing live redirects or proxy requests.
- Retain route acknowledgement and add portable contract/property tests plus a vendored policy checksum gate. See [policy and trade-offs](docs/credential-redaction.md).

## v1.36.0 (2026-09-17) — Credential redaction in the analytics recorders, a route-target guard, and an authenticated changelog

**Why:** a short link is routinely used as the
landing URL of a magic-link, verification or OAuth flow, so a request arriving
at one can carry a live credential in its query string — and the page that
redirected through it can carry another in its `Referer`. The four per-feature
analytics recorders stored both verbatim, and nothing stopped an operator
configuring a route whose TARGET carried one, which is worse: a target is
stored in KV, copied into the click analytics, and exercised by every visitor. Separately, the dashboard compiled this changelog
into its JavaScript bundle, which is served with no credential check.

### Security and analytics

- **`link_clicks`, `page_views`, `file_downloads` and `proxy_requests` store
  `[redacted]` for credential-named query values.** One wrapper,
  `legacyQueryString(url)` in `src/utils/unified-traffic.ts`, used at all four
  recorder sites in `src/index.ts`. Every non-sensitive parameter — `utm_*`
  included — stays byte-identical, because these tables are the
  campaign-attribution source.
- **The same rows no longer keep a raw `Referer`.** `legacyReferrer()` redacts
  the referrer's query with the same predicate — a plain string scan, no URL
  parsing, no clamp, no scheme filter — so everything else in the referrer is
  byte-identical. A referrer whose only `?` sits inside its fragment is a hash
  route, not a query, and is returned untouched.
- **Sanitised fields sit AFTER the `...analyticsData` spread** at all four
  sites, so a future `getAnalyticsData` field can never overwrite a redaction.
- **The four ambiguous names keep SHORT values.** `code`, `state`, `session`
  and `ticket` read equally as campaign data and as bearer material, so they are
  redacted only when the value is credential-SHAPED: 20+ characters, OR all-hex
  at 12+, OR upper-plus-lower-plus-digit at 10+. `?code=SUMMER25`, `?state=CA`,
  `?session=morning` and `?ticket=vip` are stored as sent; an OAuth
  authorisation code or a CSRF state is not. ⚠️ The third test has a cost: a
  mixed-case campaign value carrying a digit, such as `Summer2026Sale`, is
  redacted too — name those parameters `promo=` or `tier=`, which are never
  matched, or keep the value single-case. A documented residual: an all-numeric
  OTP-shaped code stays raw.
- **Only the BARE names are ambiguous.** `cas_ticket`, `ticket_id` and
  `code_verifier` are always redacted, and `key` is unchanged because it is the
  conventional API-key parameter.
- **A credential nested inside a non-sensitive value is caught.** Before a
  segment whose own name is innocuous is stored, one bounded second look checks
  a `;` sub-pair (`?utm_source=x;token=…`), a nested query inside the decoded
  value (`?next=https%3A%2F%2Fapp.example%3Ftoken%3D…`, and the duplicated-`?` form
  `?a=1?token=…`), a nested FRAGMENT, and a packed `k=v&k=v` body
  (`?rt=uid%3D1%26access_token%3D…`). Both readings are COMBINED rather than
  alternatives, so neither discards the other's redactions. Depth is exactly
  one — no recursion, no decode loop — so double-encoded nesting is out of
  scope by design. An encoded tab, LF or CR is stripped from the decoded value
  first, because the URL parser strips it and a browser would then send
  `token=…` from a value that scanned clean.
- **Stored fidelity is explicit:** a value in which nothing was redacted is
  stored byte-identically; a value in which something was redacted is
  re-encoded. The legacy wrappers apply no length clamp.

### Route targets

- **A route TARGET can no longer carry a credential unnoticed.** `POST /api/routes`,
  `PUT /api/routes` (update and re-enable), `POST /api/routes/seed` and
  `POST /api/routes/transfer` refuse a target whose query or fragment carries a
  credential-named parameter, answering `400` with `ROUTE_TARGET_CREDENTIAL` and
  the parameter NAMES — never the values. The write proceeds only when the
  request sets `acknowledgeCredentialTarget: true`, a request-only flag stripped
  before anything reaches KV. Disabling a route is never refused, and `r2`
  object keys are not URLs so they are not examined.
- **The guard errs wide on purpose.** It uses the name-only predicate, not the
  narrowed rule above, so `?code=SUMMER25` in a TARGET is flagged. A human is
  being asked and can acknowledge in one click; the narrowed rule exists for
  stored rows that nobody reviews. ⚠️ It is write-time only — targets already in
  KV were never examined; see **Follow-ups**.
- **The guard also scans the target's FRAGMENT.** A referrer's fragment is left
  alone because browsers strip it before sending one, but a route target travels
  the other way: the Worker puts it in `Location:` and the browser keeps it. So
  `https://app.example/#/reset?token=…` and an implicit-flow `#access_token=…` are
  caught, in both the hash-routed-query and the bare `k=v` shapes.
- **Control characters can no longer hide a parameter name.** The URL parser
  strips tab, LF and CR from anywhere in a URL, so a target reading
  `to<TAB>ken=LIVE` scanned clean and then served `?token=LIVE`. Targets now
  refuse control characters at the schema, and the guard scans both the
  control-stripped target and the parsed URL, so a route stored before this
  release is examined properly too.
- **A TRANSFER needs its own acknowledgement.** It cannot change a target, but
  it re-publishes it on another host: a link acknowledged for one brand's domain
  was never acknowledged for another's audience. A migrate, which only moves the
  slug within one domain, is unchanged.
- **The dashboard asks, rather than failing.** A refused create, save, enable or
  transfer raises a confirmation naming the parameters, and confirming re-sends
  the same write with the acknowledgement. An acknowledged write records the
  parameter names in the audit row.
- **`create_route`, `update_route`, `toggle_route` and `transfer_route` expose
  the same optional flag**, described so an agent asks the human before setting
  it. The flag is parsed through the shared MCP boolean coercion, so a client
  that stringifies its arguments is understood rather than refused for ever.

### Fixed

- **Route reads and writes now use ONE key, in both directions.** Path
  normalisation strips `?` and `#` before decoding, so it is not idempotent —
  `/p%3Fx` collapses to `/p` on a second pass — and every mutation normalises
  before it writes. Two mirror defects followed.
  - **A read that did not normalise at all.** `getRoute()` built its key from
    the RAW path, so it missed on any alias of a stored path: `/Promo`,
    `/promo/`, `//promo`, `/pro%6do`. All four admin pre-reads used it, and a
    miss is silent — so re-enabling or transferring a stored credential-bearing
    route through an alias SKIPPED the new target guard entirely, a create
    through an alias overwrote the aliased record instead of answering `409`,
    and a delete audited an empty before-state. `getRoute()` and
    `getRouteSafe()` now normalise, which is also what `POST /api/routes/seed`
    needs for its existence check. Every one of those aliases passes
    `RoutePathSchema`, so nothing refused them earlier.
  - **A read that normalised twice.** `updateRoute`, `deleteRoute`,
    `migrateRoute` and `transferRoute` normalise once themselves, so they now
    read through `getRouteByNormalizedPath()` rather than normalising again —
    otherwise the read resolves a different record from the write, by which an
    update could publish a second, unexamined copy of a route. `deleteRoute()`
    also now normalises its path exactly once, like every other mutation.
- **Route paths refuse `?`, `#` and a double-encoded `%`.** A path such as
  `/p%3Fx` was accepted, stored under a key containing `?`, and listed back in a
  form that normalised to a DIFFERENT route — so an edit or delete aimed at the
  listed value hit the wrong record. `/p%253Fx` orphaned the route entirely. The
  same check now runs on `POST /api/routes/migrate`, which previously validated
  only the leading slash.
- **The stdio `toggle_route` understands a stringified `enabled`, and names what
  it refuses.** Some MCP clients stringify every argument. This template's
  schema was a bare `z.boolean()`, so `enabled: "false"` was REFUSED with a
  schema type error — safe (the route was never wrongly enabled) but opaque, and
  the caller never learned that its own serialisation was the problem. `"false"`
  now disables, and anything the shared schema does not recognise — `"off"`,
  `"disabled"`, `"n"` — is answered with a message naming the received value,
  leaving the route untouched. A toggle is often the response to an abused link,
  so it fails closed either way. ⚠️ The coercion is deliberately explicit rather
  than `z.coerce.boolean()`, which is JS-truthy and would turn `"false"` into an
  ENABLE.
- **The API client carries a refusal's sentence as well as its code.** A handler
  that sends both `error` and `message` is using `error` as a machine code, and
  the sentence is the part a human or an MCP caller needs. Bodies without
  `message` are byte-identical to before.

### Also in this release

- **Two more `;` shapes, fixed before this release shipped.** A `;`
  inside a parameter NAME (`?access_token;v=LIVE`) or inside the VALUE after a
  sensitive name (`?token=prefix;SECRET`) escaped both the stored row and the
  target guard, because the per-piece reading saw a bare flag and a valueless
  piece. The segment is now read as ONE pair first. ⚠️ Documented cost: a
  `;`-joined attribution tail after a sensitive name is redacted with it, since
  a server that does not split on `;` reads it as part of the value.
- **A second `?` inside a value no longer hides everything after it.**
  `?a=1?b=2?token=LIVE` kept the credential in both the stored row and the
  guard, because the opener consumes only the first `?`. Each piece is now read
  as one pair FIRST and, only when its name is innocuous, split on `?` as well —
  splitting first undid the whole-pair reading inside an already-opened nested
  query, leaving `access_token?v=LIVE` raw and `token=prefix?SECRET` leaking its
  tail. The benign `?a=1?page=2;b=3` stays byte-identical, and a `?` tail after
  a sensitive name goes with its value, exactly like a `;` tail. ⚠️ The four
  ambiguous legacy names weigh the value UP TO the first `;`, so
  `?code=SUMMER25;utm_source=mail` is still a campaign code rather than a
  24-character credential; a sensitive NAME still takes the whole value.
- **A decoded head is scanned path segment by path segment.** A value that is a
  URL whose PATH carries a pair (`https://app.example/auth/token=SECRET`)
  reported the whole URL text as the parameter name in the refusal message and
  the audit row; it now reports `token`, and a `reset-token` path segment is not
  a false positive. A head is path-shaped when its name carries `://`, starts
  with `/`, or opens with a host-shaped segment, so a scheme-less
  `app.example/auth/token=S` is read as a path too; a packed `k=v&k=v` body is
  still read as whole pairs, so a `/` inside a name or a value stays part of it.
  Within a path, the non-pair segments after a redacted pair are the rest of
  that value and go with it — a redacted value may legitimately contain `/`
  (standard base64, Google OAuth codes), so `…/access_token=AAAA/BBBB` no longer
  keeps `BBBB`. A tail carrying its own `=` starts a new pair. The same
  path-aware reading now covers a hash-route fragment, so `#/auth/token=S`
  reports `token` rather than the URL text in front of it.
- **Route paths refuse control characters, raw AND once-decoded**, which targets
  already did. A path holding a tab — or `%09`, which normalisation decodes into
  one — was stored under a key no request could ever match, because the URL
  parser strips tab, LF and CR from a request URL before routing.
- **`POST /api/routes/transfer` validates its path through `RoutePathSchema`.**
  It was the last write path checking only the leading slash, so a legacy
  non-round-tripping key could still be re-published on a second domain.
- **`POST /api/routes/normalize-case` skips a path that fails the route-path
  schema** rather than re-keying it, which would only mint a fresh, still
  unmanageable key.
- **Both changelog gates now run in CI**, not only in `pnpm run check`: the
  freshness check before the build steps, the `admin/dist` scan immediately
  after the dashboard build. A new `check:changelog-chunk` gate caps the
  changelog route chunk at 32,768 deterministic gzip bytes and fails closed on
  zero or multiple matches — a size tripwire that is really a security one,
  since a jump past it means the markdown is back in a publicly served bundle.
- **The public sanitisation gate flags single-label `https://` hosts.** RFC 2606
  reserves `.example` precisely so a written example cannot collide with a real
  name, while a host with no dot in it — a bare `app`, `idp` or `x` after the
  scheme — reads as an internal hostname and may one day resolve. Existing
  examples across the docs and tests moved to `.example` names.

### Changed

- **The changelog is served from an authenticated route.** The dashboard used to
  compile `CHANGELOG.md` into its JavaScript bundle, and the built assets are
  served with no credential check. The page now fetches `GET /api/changelog`,
  which is mounted on the admin chain and so inherits the same `ADMIN_API_KEY`
  middleware as route management, returning `text/markdown` with
  `private, max-age=300`. A build gate (`pnpm run check:changelog-bundle`) fails
  the release if a release heading reappears anywhere under `admin/dist`, so the
  import cannot return silently.
- **`CHANGELOG.md` now has a generated companion the Worker serves.** Run
  `pnpm run changelog:generate` after ANY changelog edit; `pnpm run check` fails
  while `src/generated/changelog-text.ts` is stale. Wrangler can load a Markdown
  text module, but the Workers test pool refuses a `.md` specifier, so the
  document is a checked-in module instead.
- **Recorder test harness lifted.** The execution-context helper, the
  worker-serving helper and the four legacy analytics DDLs live in
  `test/helpers.ts` rather than being copy-pasted per suite. The worker is
  imported lazily there, so suites that never serve a request do not pull the
  generated changelog module into their bundle.
- **`ApiError` moved to `admin/src/lib/api-error.ts`**, so a caller that needs
  only the error shape does not import the API client, which validates the
  runtime environment at module load.
- **Tooling:** the root lint, format, Workers-pool test and benchmark sweeps now
  ignore `.claude/worktrees/**`, where a coding harness places isolated
  worktrees, and the test sweep excludes nested `node_modules` explicitly (its
  exclude list replaces vitest's defaults). `vitest bench <file>` filters by
  substring, so a sibling copy would double the routing gate's measurements.

### Behaviour to know about

Neither the recorders nor the guard rewrites anything already stored. Rows
written before this release keep whatever they captured, and route targets
already in KV were never examined.

### Follow-ups

- Sweep the route store for targets that predate the write-time guard, and
  re-examine them. The guard only fires on a write.
- Scrub historic analytics rows written before this release, which may hold
  credential values in `query_string` or `referrer`.
- **Legacy `?`/`#` route keys must be repaired by EXACT KEY, never through the
  API.** A record stored under such a key before this release cannot be reached
  by any API call: `PUT /api/routes` and `POST /api/routes/migrate` refuse the
  path outright, `POST /api/routes/normalize-case` now skips it rather than
  minting a fresh unmanageable key, and `DELETE /api/routes` is actively
  DANGEROUS — `deleteRoute()` normalises, so `DELETE ?path=/p?x` resolves to
  `/p` and would delete a different, live route. Use the KV console or a
  list-only script that operates on the exact stored key: read the record, write
  it to a valid path, then delete the old key directly. Recreating through the
  API loses the original `createdAt`, so capture the record first if that
  timestamp matters.
- **Malformed percent-encoding suppresses the nested read.** A value that fails
  `decodeURIComponent` has no second reading, so a credential nested behind a
  broken escape is stored as sent. Documented decision, not an oversight: the
  alternative is guessing at what the bytes meant.
- **The referrer's own parameter names are not control-stripped.** The nested
  reading strips tab/LF/CR from a decoded value, but the outer referrer scan
  reads the header as received. Not exploitable in practice — a browser strips
  those characters before sending a `Referer`, so only a hand-built header
  reaches it, and such a client can simply omit the header instead.
- **The whole-segment re-encode folds `;` pieces.** When the second reading
  fires on a segment, the rebuilt value is re-encoded as one unit, so `;`
  separators inside it come back percent-encoded. A fidelity cost on a row that
  already had something redacted, never a correctness one.
- **The legacy shape predicate decodes a nested value a second time.** Inside a
  nested reading the ambiguous-name rule decodes the value it is weighing, which
  is one decode past the documented depth bound. It can only fail OPEN — a value
  that decodes to something under the length and shape floors — so it never
  stores more than the rule intends.
- **An empty-value `?token=` is refused by the route-target guard.** The name
  matches, so the write is refused even though there is no credential to leak.
  Fail-safe, and one acknowledgement clears it.

### Tests

Unit matrix for the redaction rules (ambiguous-name shape, `;` sub-pairs,
nested query and fragment, packed pair lists, control stripping, byte fidelity,
`findCredentialParams`); worker-driven tests that read the persisted D1 row back
for all four recorders across both columns; guard tests for create, update,
re-enable, seed, transfer and migrate, including that the acknowledgement never
reaches KV; single-key regression tests for update, delete and migrate; an
authenticated-changelog route test; catalog and schema tests for the
acknowledgement flag; and a node-native gate test for the bundle scanner.

---

## v1.35.1 (2026-09-13) — MCP: route timestamps render correctly

**Why:** `get_route` — and every other MCP reply that prints a route's details —
dated every route to the year 58000. The formatter treated the stored
timestamps as Unix seconds when they are epoch milliseconds, so each displayed
date was the real one multiplied by a thousand. No stored route data changed —
the defect was confined to the MCP text rendering — but it made the details
block useless for telling a fresh route from an old one.

### Fixed

- **Route `Created:` / `Updated:` lines show the real dates again.** Routes are
  stamped with `Date.now()` in `src/kv/routes.ts`, i.e. epoch MILLISECONDS, but
  `formatRouteDetails` in `mcp/src/tools/routes.ts` passed
  `route.createdAt * 1000` (and the same for `updatedAt`) to `new Date()` — a
  thousandfold overshoot that put every route roughly 56,000 years into the
  future. Both lines now go through one `formatRouteTimestamp()` helper that
  hands the stored value to `new Date()` unchanged, so the unit is stated once
  instead of being re-derived at each call site. Every handler that renders the
  details block is fixed with it: `get_route`, `create_route`, `update_route`,
  `toggle_route`, `migrate_route` and `transfer_route`. `mcp/src/tools/analytics.ts`
  is deliberately untouched — its `Math.floor(Date.now() / 1000)` is the
  analytics API's own seconds contract, not a route timestamp. The route
  fixtures in `mcp/src/tools/*.test.ts` now hold milliseconds, exactly as the KV
  layer writes them, and the `get_route` details test pins the rendered output
  at `Created: 2024-01-01T00:00:00.000Z` and `Updated: 2024-01-01T00:00:00.000Z`
  — a seconds-versus-milliseconds regression cannot pass it. A second `get_route`
  test stamps a route from the live clock and asserts both rendered lines carry
  the current year, so the fixture and the expected literal cannot be reverted
  as a pair and stay green.

---

## v1.35.0 (2026-09-13) — MCP: `EDGE_ROUTER_DOMAIN` removed; every domain-scoped call names its domain

**Why:** v1.34.1 made the seven route tools refuse a missing domain, but left
two halves of the same contract disagreeing — the stdio server still defaulted
the domain from `EDGE_ROUTER_DOMAIN`, and the QR tools defaulted from it too,
falling through server-side to the API's `ADMIN_API_DOMAIN` when unset. That is
the silent wrong-domain hazard v1.34.1 removed from the route tools, still open
on every QR read and write: a QR meant for one domain landed on whatever host
the API happened to default to. This release deletes the default plumbing
outright.

### Breaking

- **`EDGE_ROUTER_DOMAIN` is removed.** Nothing reads it: not
  `createClientFromEnv` (`shared/src/client.ts`), not the stdio server
  (`mcp/src/index.ts`). `EdgeRouterClient` has no `defaultDomain` config field
  and no `getDomain()` helper, so no client method fills in a missing domain.
- **`domain` is REQUIRED and enumerated on 14 tools** — the seven route tools
  (`list_routes`, `get_route`, `create_route`, `update_route`, `delete_route`,
  `toggle_route`, `migrate_route`), the six QR tools (`list_qrs`, `get_qr`,
  `create_qr`, `update_qr`, `delete_qr`, `get_route_qr`) and `get_slug_stats`.
  `transfer_route` keeps both `from_domain` and `to_domain` required, as
  before; its error text just no longer names the environment variable. The
  requiredness lives in the SHARED schemas (`RequiredDomainSchema` in
  `shared/src/schemas.ts`, the QR field in `shared/src/qr.ts`) and in the
  catalog's `required` arrays (`shared/src/tools.ts`). Before this release
  `transfer_route` was the ONLY tool in the catalog listing a domain field
  under `required`, and it is not one of the 14 — so all 14 `domain` entries
  are new. `list_routes` and `list_qrs` had no `required` array at all, so one
  was created rather than extended.
- **The three analytics tools keep an OPTIONAL but ENUMERATED domain**
  (`get_analytics_summary`, `get_clicks`, `get_views`) — `OptionalDomainSchema`
  in `shared/src/schemas.ts`, so the catalog and the schemas advertise the same
  choices and a client picks one without guessing. Omitting it means all
  domains: the query layer adds `WHERE domain = ?` only when a value is
  present, so it is a scope, never a default. The stdio server no longer
  injects a hidden environment filter there. `get_slug_stats` is the exception
  in that family and is now required: the same slug can exist on several
  domains, and an unscoped read silently merged their clicks into one total.
- **QR tools can no longer reach the API's admin-host fallback from MCP.** With
  `domain` required at the schema level and guarded in the stdio handlers, an
  omitted domain is refused before any request is built.
- **Analytics results widen for anyone who used `EDGE_ROUTER_DOMAIN` as a
  scope.** The stdio server used to inject the variable as a hidden filter on
  `get_analytics_summary`, `get_clicks` and `get_views`, so an operator who set
  it saw one domain's numbers by default. Those three calls now report ALL
  domains when `domain` is omitted. Pass it explicitly to narrow — the value is
  enumerated, so a client can pick one without guessing.
- **Stdio boot warning.** A stale `EDGE_ROUTER_DOMAIN` never fails startup: the
  server logs one stderr line — `EDGE_ROUTER_DOMAIN is set but ignored since
  v1.35.0 — pass domain on every route, QR and slug-stats call.` — and serves
  normally.

### Changed

- **`shared/src/client.ts`** lost `EdgeRouterClientConfig.defaultDomain`, the
  private field, the constructor assignment, and `getDomain()`. The seven route
  methods, the seven QR methods and `getSlugStats` take a required `domain`;
  `getAnalyticsSummary` / `getClicks` / `getViews` keep `domain?`. The request
  builder still skips `undefined` params, so an omitted analytics domain sends
  no query parameter at all.
- **Handlers** (`mcp/src/tools/{routes,qr,analytics}.ts`): all 17 lost their
  third `defaultDomain` parameter, and the 17 dispatch cases in
  `mcp/src/index.ts` lost the trailing argument. `routes.ts` exports
  `NO_DOMAIN_ERROR` and a `requireDomain()` helper that the QR and slug-stats
  handlers share. The low-level stdio `Server` validates nothing, so these
  guards are the enforcement on that transport.
- **Catalog descriptions** (`shared/src/tools.ts`): no description mentions an
  environment variable or the admin-host fallback any more, and
  `get_slug_stats` gets its own wording (the same slug can exist on several
  domains).
- **Tests.** `mcp/src/tools/routes.no-domain.test.ts` is parameterised over all
  14 required tools (error text, every supported domain listed, no client call,
  empty string refused too). `shared/src/tools.test.ts` gains a catalog
  contract block pinning the 14 required and the 3 optional, the enum on every
  `domain` property, and the absence of any environment-variable wording.
  `shared/src/schemas.test.ts` pins the required and optional enums.
  `mcp/src/tools/analytics.test.ts` adds real-client cases proving an omitted
  analytics domain sends no `domain` query param and a supplied one scopes the
  request to exactly it. `shared/src/client.test.ts` proves a stale
  `EDGE_ROUTER_DOMAIN` is ignored end to end.
- **Docs.** `CLAUDE.md`, `README.md`, `mcp/README.md` and the dashboard's MCP
  install snippets drop the variable; `mcp/PLAN.md` carries a historical
  banner. The "install mcp" trigger no longer asks the user for a default
  domain.

**Follow-ups** (this repo has no `TODO.md`, so they are recorded here):
1. **REST API: require an explicit domain on mutating endpoints instead of the
   `ADMIN_API_DOMAIN` fallback.** `getRequiredDomainFromRequest`
   (`src/routes/request-context.ts`) still resolves `X-Domain` > `?domain` >
   `ADMIN_API_DOMAIN` > a hardcoded literal. It is no longer reachable from
   MCP, but it still backs every QR endpoint (`src/routes/qr.ts` — list, get,
   create, update, delete, `/:id/image`, `/from-route`) and the mutating route
   endpoints in `src/routes/admin.ts` (`POST`/`PUT`/`DELETE /api/routes`,
   `/api/routes/seed`, `/api/routes/migrate`, and the single-route
   `GET /api/routes?path=`). Decide whether the dashboard relies on it before
   removing it.
2. **stdio MCP server: validate arguments through the shared Zod schemas at
   dispatch.** `mcp/src/index.ts` uses the low-level SDK `Server`, which
   validates nothing: handlers receive raw JSON-RPC `arguments` cast with `as`.
   That is why the domain contract is enforced by hand-written handler guards.
   Parsing each tool's arguments through the matching shared `*InputSchema`
   would cover every other field too and keep the catalog, the schemas and the
   wire from drifting apart. It also closes `requireDomain()` accepting any
   non-empty string without checking it against `SUPPORTED_DOMAINS` (the API
   refuses an unsupported one, so it is a worse error rather than a wrong
   write); it is the moment to move `requireDomain` / `NO_DOMAIN_ERROR` out of
   `mcp/src/tools/routes.ts` into a neutral `mcp/src/tools/domain.ts` under an
   honest name, now that the QR and analytics handlers import them from a file
   named after route tools; to enumerate `linkedRoute.domain` in the QR schemas
   (`shared/src/qr.ts` still types it as a bare `z.string()`); and to export one
   required/optional tool-list constant from `shared` so the 14/3 split stops
   being hand-maintained in `shared/src/tools.ts`, `shared/src/tools.test.ts`
   and `mcp/src/tools/routes.no-domain.test.ts` independently. It is also what
   enforces enum membership for the three optional-domain analytics tools: the
   catalog and the shared schemas both enumerate `domain`, but nothing on the
   stdio path parses them, so a misspelled domain is passed to the API as a
   filter and comes back as an empty result rather than an error. Deliberately
   not patched piecemeal here — one guard per tool would be the third
   hand-maintained copy of the same list.
3. **stdio refusals are returned as success-shaped results.** `mcp/src/index.ts`
   returns each handler's error string as ordinary `content` with no
   `isError: true`, so a client cannot tell a refusal from an answer without
   reading the prose. Fix with structured handler errors plus stdio wire
   assertions on `isError`.
4. **The stdio `Server` metadata version is a static `'1.0.0'`**
   (`mcp/src/index.ts`), so `initialize` reports a version unrelated to the
   release. Source it from the root package version at build time.
5. **Slack bot: never default the domain — require or confirm it, especially for
   delete/toggle.** `slackbot/src/slack/events.ts:219` resolves
   `command.domain || accessibleDomains[0] || '<placeholder>'` before `create`,
   `delete` and `toggle`, so a message that names no domain acts on whichever
   domain happens to sort first in the user's permissions. This is the same
   hazard the MCP layer just closed, still open on the Slack surface.
6. **Test files are not typechecked by any tsconfig; include them.** `*.test.ts`
   sits outside every project's `include`, so a type error in a test surfaces
   only as a runtime failure — or not at all, in a branch the test never takes.
7. **Derive the 14-tool handler-guard list from the catalog.** The guarded tools
   and the catalog's `required` arrays are maintained by hand in separate files,
   so a new domain-bearing tool can ship with a catalog `required` entry and no
   handler guard — advertised as required, unenforced on the only transport this
   repo has.
8. **`formatRouteTimestamp()` throws on a missing or non-finite value.** Added
   in v1.35.1, `mcp/src/tools/routes.ts` hands the stored number straight to
   `new Date()` and calls `.toISOString()`, which raises a `RangeError` on
   `undefined`, `null` or `NaN`. It is unreachable from a real record — every KV
   route write stamps both fields — and all six call sites sit inside a handler
   `try`/`catch`, so it would surface as an error string rather than a crash.
   Guard it, and validate client responses against `RouteSchema`, when the
   shared-client validation work in item 2 lands.

---

## v1.34.1 (2026-09-11) — MCP: the domain parameter says when it is required

**[fix] The no-domain error from the seven route tools now lists
`SUPPORTED_DOMAINS`** and says `EDGE_ROUTER_DOMAIN` is set in the MCP server's
environment — it is read by the server process, never sent by the client. The
previous text told the caller to set an environment variable without naming a
single valid domain.

**[fix] `transfer_route` gains the guard the other seven route tools had.** It
was the only route handler with no missing-domain check and no
`EDGE_ROUTER_DOMAIN` fallback, so an omitted domain reached the API and came
back as its raw 400. Both domains are required and never defaulted — a transfer deletes the
  route from the source, so guessing it from `EDGE_ROUTER_DOMAIN` would delete
  from a domain the caller never named — and a missing one returns an error
  naming which, with the supported domains. Every route handler's guard is pinned in
`mcp/src/tools/routes.no-domain.test.ts`.

**[docs] The `domain` description no longer reads as if a default always
exists.** The shared tool catalog stops reusing one description for three
different behaviours: the seven route tools say the field is optional only when
the server process sets `EDGE_ROUTER_DOMAIN`, and otherwise required; the
analytics tools call it an optional scope (the env default first, else every
domain the caller may see); the QR tools say it selects the QR's domain
namespace (the env default first, else the API's `ADMIN_API_DOMAIN`). The `list_routes` Zod schema and the `mcp/README.md`
environment table match.

---

## v1.34.0 (2026-09-11) — Feedback priority P0-P3, severity removed

**[feature] The feedback queue now has one urgency axis: a four-level P0-P3
priority.** `0` is **P0 - Mission-critical**, `1` **P1 - Urgent**, `2`
**P2 - Important**, `3` **P3 - Routine**, replacing the Linear-style
0-none / 1-urgent / 2-high / 3-medium / 4-low integer. Because **0 is the TOP
level**, a new item starts at the BOTTOM of the scale and triage raises it:
`FEEDBACK_PRIORITY_DEFAULT` is `3`, the create path writes it explicitly rather
than relying on a column default, and the submit dialog lets the reporter pick a
level. The levels and their labels are spelled exactly once, in
`shared/src/feedback.ts` — `FEEDBACK_PRIORITIES`, `formatFeedbackPriority()`,
and a `FEEDBACK_PRIORITY_SCALE_DESCRIPTION` derived from them by value lookup,
never by array index.

**[feature] The queue table gains a Logged column, and priority reads as a
label everywhere.** Each row shows the submission date with an age hint
(`48d ago`) from `formatFeedbackAge()` — computed once per render into a Map
keyed by row id, so every row is measured against the same instant. The table
cell, the detail dialog, the markdown export, and the `feedback_triage` audit
extras (`priorityLabel`) all print `P2 - Important` rather than a bare `2`; the
number alone stops meaning anything once the scale changes, and an audit row
outlives the release that wrote it.

**[fix] Priority validation never coerces.** `FeedbackPriorityInputSchema` is a
`z.preprocess` over digit-only strings, deliberately **not**
`z.coerce.number()`: coercion turns `null`, `''`, `false`, and `[]` into `0`,
which on this scale is P0 - Mission-critical. A malformed `priority` part on
`POST /api/feedback` is rejected with a 400 instead of silently filing the item
at the top of the queue. An out-of-range `?priority=` list filter is ignored
rather than 400-ed, matching the lenient per-field coercion the other filters
use.

### Breaking changes

- **`priority` is now bounded 0..3, and stored values are rescaled.** Migration
  `drizzle/0012_feedback_priority_scale.sql` maps old `0` (none) and `4` (low)
  to `3` and leaves old `1`, `2`, and `3` on their existing numbers — so a `1`
  now reads P1 - Urgent, a `2` reads P2 - Important, and a `3` reads
  P3 - Routine. It then moves the column to `NOT NULL DEFAULT 3`. Every old `0`
  becomes `3` even on a triaged row: on the old scale `0` was both "none" and
  the column default, so a stored `0` is not evidence anyone chose it, and
  carrying it across would promote those rows to P0 and drown the real ones.
  Re-triage by hand afterwards. A `priority` of `4` is now rejected by the API, the triage patch,
  and the OpenAPI schema.
- **`severity` is removed from the feedback feature entirely** — the column, the
  `FEEDBACK_SEVERITIES` enum and `FeedbackSeverity` type, the submit and triage
  schemas, the `FeedbackItem` shape, the OpenAPI blocks, and both dashboard
  dialogs. **Migration 0012 drops the column, so any stored severity values are
  lost**; export the table first (`GET /api/feedback/export?format=json`) if you
  want to keep them. Non-feedback severities (backup health, analytics insights,
  error display) are untouched.
- **Deploy the v1.34.0 Worker to an environment FIRST, then apply `0012` to
  that environment in the same window, once per environment, never twice.** The
  migration drops `severity`, and the old Worker names that column on every
  feedback insert and — through drizzle's expanded select — every feedback read,
  so applying first breaks submit, list, detail, and export with a 500
  (`no such column: severity`) until the deploy lands. Deploying first costs
  nothing: the new Worker never names `severity`, and it writes priority `3`
  explicitly on create, which the rescale maps to `3`. Do not triage between the
  two steps — a priority set to `0` before the rescale runs is mapped down to
  `3` along with the legacy zeroes. And never replay the file: this template
  applies migrations file by file and keeps no `d1_migrations` ledger, so
  nothing mechanical stops a second run, which maps every deliberate P0 back
  down to P3 (the final `DROP COLUMN` then fails, but only after the damage).
  Read the default back first — a `dflt_value` of `3` means it is already
  applied. README Step 5 carries the full upgrade note.

**[test] `scripts/check-migration-0012.test.mjs` replays the migration on an
in-memory SQLite in `pnpm run test:gates`.** It builds the pre-migration table
from the repo's own `0009_feedback.sql` so the fixture cannot drift, executes
every statement (a malformed one throws), and pins the column shape, the
recreated index, the full value mapping, the absence of any index/trigger/view
referencing `severity`, and the one-shot property. It also proves it is not
vacuous: a header line stripped of its `-- ` prefix must fail, because
`wrangler d1 execute --file` reports success and exits 0 on a file it could not
parse.

---

## v1.33.1 (2026-09-11) — Dependency security sweep

**[security] All known advisories cleared — `pnpm audit` reports no known
vulnerabilities.** Fourteen advisories (nine moderate, five high) were resolved
by raising the `pnpm.overrides` floors rather than pinning inside a vulnerable
range:

| Package | Advisories | Floor |
|---------|-----------|-------|
| `hono` | GHSA-gqvv-2mrq-wpjv, GHSA-g6gw-c38x-mqfc, GHSA-crvj-82cr-hjcx | `>=4.13.5` (resolves 4.13.7) |
| `fast-uri` | GHSA-f65p-4m7j-42xc, GHSA-fph4-wmhf-6fwf, GHSA-jqff-g426-hqxp, GHSA-5jgf-p345-68v8 | `>=4.1.3` |
| `qs` | GHSA-4mjr-xmp4-gh2g, GHSA-x5fp-wj9c-mxmx | `>=6.16.0` |
| `sharp` | GHSA-rgj7-g3m4-5g8c | `>=0.35.4` |
| `vitest`, `@vitest/mocker` | GHSA-82fw-gwwq-j7x9 | 4.1.11 via the in-range sweep |

The `nanoid` override moved from `<3.3.17 -> 3.3.17` to `<3.3.18 -> 3.3.18`, so
the floor no longer sits on a version that later advisories reach.

**[chore] In-range minor/patch sweep across all five workspaces.** `zod` 4.6.2,
`hono` 4.13.7, `vitest` and `@vitest/coverage-*` 4.1.11, `@biomejs/biome`
2.5.13, `vite` 8.3.0, `@modelcontextprotocol/sdk` 1.30.x, `react`/`react-dom`
19.3 with matching `@types`, `react-hook-form`, `@tanstack/react-query`, the
`@radix-ui/*` set, `recharts`, `sonner`, `react-router`, `happy-dom`,
`lint-staged`, `tsx`, `eslint`, `typescript-eslint`, `@vitejs/plugin-react`,
and `eslint-plugin-react-refresh`. Held back deliberately:
`@cloudflare/vitest-pool-workers` 0.18.x, TypeScript 5.9.x, Vitest 4.x,
`@tanstack/react-table` 8.x, `@types/node` on its current major, and
`lucide-react` 0.575.x — each is a major-version move that needs its own
migration pass.

**[chore] Wrangler 4.114.0 -> 4.131.0.** Pinned exactly in the root and
`slackbot` packages, with both `worker-configuration.d.ts` runtime-type files
regenerated.

**[chore] Oxlint and `eslint-plugin-oxlint` 1.75.0 -> 1.82.0.** Root and
dashboard lint both stay green at `--max-warnings=0`; no new rules fired, so no
rule disables were added.

**[fix] Pre-commit hook no longer fails when only Biome-ignored files are
staged.** `worker-configuration.d.ts` is excluded in `biome.json`, so a commit
touching nothing else handed Biome an empty file set and it exited 1 with "No
files were processed". The lint-staged Biome tasks now pass
`--no-errors-on-unmatched`; every file Biome does format is still formatted.

---

## v1.33.0 (2026-08-26) — Range and conditional R2 serving

**[feature] R2 routes now honour `Range` and the HTTP precondition headers.**
`handleR2` hands the request's own headers to `bucket.get()` as `onlyIf` and
`range`, so R2 evaluates them, and the handler maps the result onto real HTTP:
**206** with a `Content-Range` carrying absolute offsets (all three `R2Range`
shapes, including suffix `bytes=-N`, resolved against the full object size, with
the slice length clamped to the bytes that remain), **304** for a failed
`If-None-Match`/`If-Modified-Since`, and **412** for a failed
`If-Match`/`If-Unmodified-Since`. `Accept-Ranges: bytes` and `Last-Modified` are
emitted on every shape. Entity-tag comparison follows RFC 9110 §13.1 — weak for
`If-None-Match`, strong for `If-Match`, `*` always matching. Byte-range resume,
media seeking, and cache revalidation all work for the first time; previously
the handler ignored both headers and streamed the whole object with a 200.

**[fix] `ETag` is the quoted `httpEtag` everywhere, never R2's raw `etag`.** The
raw value is a bare hash, which is not a valid HTTP entity-tag. A conforming
client echoes it back unquoted in `If-None-Match` and R2 rejects the request
outright. Because every object stored by an earlier release was served with the
raw form, returning clients WILL send it back: the handler degrades stepwise
when R2 refuses the request options — drop the range, then the precondition,
then read unconditionally — and warns instead of returning a 500. RFC 9110
§13.1/§14.2 explicitly permit ignoring a validator or `Range` that cannot be
used. A malformed or unsatisfiable `Range` recovers the same way, as a full 200.
A plain unconditional read that fails is still rethrown: degradation is scoped
to unusable request options, never to an R2 outage. The admin storage-download
and feedback-attachment endpoints emit `httpEtag` too.

**[fix] `If-Range` is evaluated by the handler (RFC 9110 §13.1.5).** R2's
`Headers`-shaped `range` option parses only `Range`, so `If-Range` is outside
its conditional model. A stale validator means the client's cached copy no
longer matches and its byte offsets are meaningless, so the `Range` is discarded
and the object re-read in full. Entity-tag form uses strong comparison; date
form is an exact match at second granularity. An `If-Range` value that is
neither form is IGNORED and the range proceeds, per the specification's MUST.

**[fix] The edge cache key is the URL alone, and range/conditional requests
bypass the cache in both directions.** The key previously carried the request
headers. Cloudflare's Cache API keys on URL, so those headers were **inert** —
they never fragmented the cache, and removing them is hazard removal rather than
a hit-rate fix. The corollary of a URL-only key is that a range or conditional
request must skip both the lookup and the write: a URL-keyed entry holds the
full 200 body, so serving it would ignore `Range` and never produce a 304. 206
and 304 responses are never written to `caches.default` — one client's byte
range replayed to the next requester as a whole object is a correctness bug.

**[fix] Route and object mutations purge the edge cache instead of waiting out
`max-age`.** New `purgeRouteUrl()` is the route-side complement of
`purgeR2CacheForObject()`: the object is unchanged but the route→object mapping
is, so the route's own URL holds the stale body. Route create, update, toggle,
delete, migrate, and transfer purge the route's URL for **r2 routes only**;
migrate and transfer purge both URLs, and an update purges when either the
before- or after-type is r2. Object delete, rename, move, metadata update, and
overwrite-upload purge the affected object URLs. Purge URLs are percent-encoded
per segment, since the cache entry lives under the encoded request URL. Every
purge now runs outside the audit-logging try block and carries its own rejection
handler, so cache invalidation is never skipped because an audit write threw and
a Cloudflare API failure cannot abort the invocation. Wildcard routes are
skipped with a warning: purge-by-URL does not expand `*` and purge-by-prefix is
an Enterprise feature, so issuing the call would delete nothing while reporting
success. Zone purge only — never `caches.default.delete()`, which evicts a
single colo while reading as a global purge.

**[fix] `file_downloads` records GET 200s only.** The gate was `response.ok`,
which also matched a 206 (one row per byte-range slice, `file_size` set to the
slice, cache status permanently MISS) and a HEAD probe (headers only, no bytes).
A 304 transfers nothing. The served R2 key is now resolved before the cache
lookup and recorded in preference to the route target, so a cache HIT is
attributed to the object actually served. In the unified traffic stream, 304
maps to the `success` outcome rather than `redirect`.

**[security] Unhandled-error diagnostics are credential-redacted.** A thrown
Error's message and stack are attacker-influenceable and routinely carry the
credential the failing call was holding. Both the structured log line and the
development-only diagnostic echoed in the response body now pass through the
shared `redactSensitive()` redactor.

**[feature] Leaderboard cards expand, and Recent Activity rows navigate.** The
two Top Routes cards gained accessible expand/minimise controls, so long source
and destination URLs get the full grid width without changing the underlying
analytics result. Recent Activity's Type cell was inert text; each row now links
to the matching Analytics page with the event's period, domain, country, path,
and monitoring state already applied, while the canonical source URL continues
to open the public route. Leaderboard metadata rows moved to the accessible
`charcoal-500` contrast token.

**[test] Drift guards for R2 bindings and supported domains.** Wrangler does not
inherit bindings into `[env.*]`, so a bucket added to the catalogue, the binding
map, and the top-level `[[r2_buckets]]` but not to `[[env.dev.r2_buckets]]` was
invisible to CI and would surface only on a deployed development Worker as a
handled 404. A new suite asserts every catalogue bucket has a development
binding, that production logical names equal their physical `bucket_name`, that
the out-of-catalogue `BACKUP_BUCKET` and `FEEDBACK_BUCKET` are declared in both
environments, and that `FEEDBACK_BUCKET` never joins the generic storage
resolver. `SUPPORTED_DOMAINS` parity is now asserted on runtime VALUES in exact
order — source-text parsing cannot see what a module actually exports — with the
dashboard copy covered by its own runtime suite. The dashboard coverage scope
now also includes `src/context/filter-types.ts`, which previously carried no
coverage mapping at all.

**[security] The built SPA shell no longer ships HTML comments.** A
`stripHtmlComments()` Vite plugin removes them from the build artefact while the
maintainer rationale stays in `admin/index.html` source; conditional and
hydration-marker forms are preserved.

### Deliberate strictness

Conditional-request handling has seven places where a naive implementation could
fail open, so this one is deliberately strict at each: strong preconditions are
re-evaluated after any degraded read that dropped `onlyIf` (412 rather than a
silent 200); `If-Unmodified-Since` is withheld from `onlyIf` when `If-Match` is
present, since §13.2.2 makes the date validator subordinate and R2's precedence
between the two is undocumented; the `If-Range` full re-read keeps `onlyIf` and
fails closed to 404 if the object was overwritten in the race window; an
unusable `If-Range` value is ignored rather than treated as a mismatch (§13.1.5
MUST); non-GET/HEAD methods receive 412 never 304 (§15.4.5) and never receive
the `range` option (§14.2); `If-Match` against a missing object returns 412 not
404 (§13.1.1); and a zero-length resolved range returns 416 rather than an
invalid `Content-Range`. Each is easy to lose in a refactor that only chases the
happy path, so the suite pins all seven.

### Known considerations

- **Download counts will step DOWN.** From this release a download delivered as
  a 206 is not recorded, and that includes a full-object `Range: bytes=0-`,
  which is what many media players and download managers send once they see
  `Accept-Ranges`. HEAD probes are no longer counted either. This is an
  instrumentation change, not a traffic change; the unified `traffic_events`
  stream still records every request, 206s included.
- **An unsatisfiable or malformed `Range` degrades to a full 200**, not a 416.
  RFC 9110 §14.2 permits ignoring a Range that cannot be used, and it is the
  same recovery path that stops a legacy unquoted validator returning a 500.
- **Query-string and mixed-case URL variants are separate cache entries** and
  expire via TTL only. A purge covers the canonical route URL; purge-by-prefix
  is an Enterprise feature.
- **Range and conditional requests bypass the edge cache by design**, and that
  cuts both ways for anyone watching the numbers. An unauthenticated client can
  force every request to origin by sending `Range: bytes=0-` — each one a full
  R2 read, with cache-hit rate driven towards zero. A **malformed conditional
  header** is worse: it cannot be satisfied, so the request degrades to a full
  200, which is cache-bypassed AND **recorded** as a download. Repeat it and the
  download count climbs while the cache-hit rate falls, with no corresponding
  traffic. Self-hosters serving large public objects should put a WAF
  rate-limit rule in front of their R2-serving paths, scoped to those paths and
  keyed on client IP — never on a caller-controlled header, which an attacker
  simply rotates.
- **Purge results are not surfaced.** `purgeRouteUrl()` and
  `purgeR2CacheForObject()` both return a `PurgeCacheResult`, and the automatic
  callers discard it inside `waitUntil`. A failed purge is logged but invisible
  to the operator who made the mutation; a future release may return it in the
  mutation response.
- **The admin OG-metadata endpoint echoes upstream fetch-error text.** It sits
  behind admin authentication, so this is a defence-in-depth note rather than an
  exposure: an authenticated operator can learn details of an upstream failure
  from the error string.
## v1.32.0 (2026-08-12) — domain-aware analytics and public release hardening

**[feature] The Dashboard is now a domain-aware operational overview.** Leaderboards
show canonical full source URLs and use explicit labels: **Top Routes - Redirect**,
**Top Routes - Proxy**, and **Top Website Pages** for service-bound HTML. Filters,
recent activity, period deltas, formula-safe CSV export, and bounded actionable
signals make route errors, cache performance, scanner noise, and traffic changes
visible without obscuring the underlying evidence.

**[analytics] Cloudflare Health Checks are excluded by default.** The exact,
case-sensitive `Cloudflare-Healthchecks/1.0` token is the only monitoring classifier;
unrelated bots and scanners remain visible. A labelled toggle restores matching rows.
Legacy headline totals are explicitly marked partial rather than presented as all
traffic.

**[analytics] Optional unified request shadow stream.** Migration `0011` and
`UNIFIED_TRAFFIC_*` controls add dormant-by-default, privacy-bounded public-request
capture. It records response outcomes without query strings, IP addresses, referrers,
User-Agent strings, or target URLs, remains separate from legacy headline totals,
and has bounded retention pruning after cutover.

**[security/ci] Public-distribution gates are permanent.** CI now fails on forbidden
private paths/content, non-placeholder Wrangler resource IDs, leaked secrets, stale
runtime bindings, dashboard security-header drift, or regression tests. The
Docker/nginx dashboard has a strict static-bundle CSP (`script-src 'self'`) plus
HSTS and baseline browser hardening; request logs drop query strings and configured
route targets.

**[docs/test]** API contracts, OpenAPI, migration/setup instructions, the in-dashboard
guide, version surfaces, and analytics/security tests were updated together.

**Verification:** see [PERFORMANCE.md](./PERFORMANCE.md) for the final v1.32.0
quality, coverage, bundle, routing, and Wrangler dry-run evidence.

## v1.31.0 (2026-08-10) — performance: concurrent wildcard lookup and route-level chunks

**[performance] Wildcard route lookup now parallelises fallback KV reads.** The
exact key remains first, while wildcard results are inspected in deterministic
most-specific-first order after concurrent loading. With the repository's 2 ms
KV latency model, an eight-segment root-wildcard hit improved from 19.9804 ms to
4.6129 ms (4.33x), and a full miss from 20.0000 ms to 4.6129 ms (4.34x).

**[performance] Every dashboard page is now a static route-level dynamic import.**
The shared shell stays eager and a common Suspense fallback covers navigation.
The production build's initial JavaScript fell from 959.61 kB to 241.45 kB raw
and from 280.85 kB to 75.53 kB gzip (73.11% smaller). A source-level regression
test protects all 13 page boundaries.

**[security] The dependency audit baseline is clear.** Updated Hono and exact
transitive resolutions for `undici`, `fast-uri`, `ip-address`, `brace-expansion`,
`nanoid`, and `postcss`; `pnpm audit` moved from 16 advisories (5 high) to zero.

**[security] The distributed tree received a fresh public-sanitisation pass.**
Private-origin comments, personal example data, and a machine-local Miniflare
UUID were replaced with generic examples or runtime discovery. Gitleaks now has
an exact allowlist for four documented public placeholders/test fixtures without
excluding any paths or weakening the default rules.

**[docs/test]** Added `PERFORMANCE.md`, a reproducible routing benchmark,
wildcard concurrency/precedence coverage, route-splitting coverage, and Istanbul
coverage for the Workers pool. Deployment docs now match the repository's active
CI-only workflow; the CI/CD file remains an opt-in example.

**Verification:** `pnpm run check`, `pnpm run test:coverage`,
`pnpm -C admin run build`, `pnpm install --frozen-lockfile`, `pnpm audit`,
Gitleaks, and Wrangler dry-run.

## v1.30.5 (2026-07-29) — security: react-router v8 migration (CSRF advisory); Dependabot groups

**[security] admin: react-router-dom 7.18.1 -> react-router 8.3.0.** Clears HIGH advisory
GHSA-qwww-vcr4-c8h2 (RSC Mode CSRF bypass). No 7.x patch exists and react-router-dom has
no v8 line — in v8 you import from `react-router` directly, so this is a package swap +
import rewrite (all 8 APIs used are unchanged declarative-mode exports). The advisory was
not exploitable here (the dashboard is a Vite SPA; RSC Mode is unused) but the migration
clears the alert.

**[ci] `.github/dependabot.yml` added**: weekly npm updates grouped into dev/prod bucket
PRs (majors stay individual). No github-actions ecosystem — the only workflow file is
`ci-cd.yml.example`, which Dependabot does not scan.

## v1.30.4 (2026-07-27) — security: sensitive-path hardening, security.txt, WAF guidance

**[security] New `denySensitivePaths` middleware** (`src/middleware/sensitive-paths.ts`). Returns **404** for build-system and source-tree paths (`/wrangler.toml`, `/package.json`, `/src/*`, `/.git/*`, `/node_modules/*`, …, case-insensitively) and for **query-string path traversal** on the admin host, across up to three URL-decode passes so single-, double- and triple-encoded probes (`?file=../../etc`, `..%2f`, `%2e%2e%2f`, …) are all caught. Mounted before the KV catch-all. 29 tests.

Deliberately **not** denied: `/docs`, `/admin`, `/backup`, `/swagger`, `/openapi.json` — these are plausible KV short-link names an operator may legitimately register, and since an unmatched path returns the same response as any random string they disclose nothing. Denying them would break a real feature to satisfy a scanner.

**[security] RFC 9116 `security.txt`** served at `/.well-known/security.txt` on every supported domain. Set `SECURITY_CONTACT_EMAIL` in `wrangler.toml` `[vars]` to your own address — the default is a placeholder, which is worse than useless. `Expires` is 365 days from **request** time, not build time, so it cannot silently age out between deploys.

**[docs] New `docs/cloudflare-waf.md`** — the WAF Custom Rules a self-hoster should deploy, with expressions, plan constraints (all rules use `contains`/`eq` only, so they work on Free and Pro — `matches`/regex needs Business+), false-positive analysis, and smoke tests including a must-NOT-block case. A Worker cannot configure its own zone, so this layer was previously undocumented and every deployment shipped without it.

**Verification:** `pnpm run check` green — 582 root tests (up from 553), 206 shared / 202 admin / 104 slackbot / 92 mcp, typechecks, both runtime-types gates.

---

## v1.30.3 (2026-07-27) — security: sharp advisory; runtime-types migration; Vite 8; vitest 4

**[security] Closed an open Dependabot HIGH alert.** Added `pnpm` override `"sharp": ">=0.35.0"` — GHSA-f88m-g3jw-g9cj (sharp inherited libvips vulnerabilities, vulnerable `<0.35.0`). `pnpm audit` 2 high -> 1 high.

**[security] Residual advisory documented, not fixable by a bump.** `react-router` GHSA-qwww-vcr4-c8h2 is patched only in `>=8.3.0`, but `react-router-dom` has no 8.x line. The advisory is **RSC-mode-specific** and states classic client-side SPAs are unaffected; this dashboard is declarative `<BrowserRouter>` with no data router, loaders, actions, or RSC. Accepted with justification.

**[refactor] Runtime types now generated by `wrangler types`.** This repo pins `compatibility_date = "2025-01-01"` while the previous ambient types were dated `2026-07-02` — a **~19-month gap**, meaning types advertised runtime APIs the Worker may not have had enabled. Both Workers (root + `slackbot/`) now commit a `worker-configuration.d.ts` generated from their own `wrangler.toml`, carrying `workerd@1.20260722.1 2025-01-01`. Generated with `--include-env=false` so the hand-authored `Bindings` type is preserved. `@cloudflare/workers-types` removed from both manifests (optional peer of wrangler). Typecheck passed with no source change beyond removing one direct import. `compatibility_date` deliberately unchanged.

**[ci] Runtime-types freshness gate** — `types:check` added to `pnpm run check` **and** to `.github/workflows/ci.yml`, since the CI job enumerates commands inline and never invokes `check`.

**[refactor] `vitest` 3.2.7 -> 4.1.10 with `@cloudflare/vitest-pool-workers` 0.12.21 -> 0.18.8** — coupled migration to the `cloudflareTest()` plugin API. The pool now isolates per test **FILE** rather than per test, surfacing **10 genuine test failures** (KV left dirty between tests; stacked `console.log` spies). Fixed with `beforeEach(clearAllRoutes)`, `afterEach(mockRestore)`, and a new `test/setup.ts`. No assertion weakened or skipped.

**[chore] Vite 7.3.5 -> 8.1.5 + `@vitejs/plugin-react` 5 -> 6** (admin), bumped together (plugin-react 6 requires vite ^8). Vite 8 moves to Rolldown; no `rollupOptions` present so no config migration. Main bundle slightly smaller: `index.js` 958.55 -> 956.13 kB (gzip 284.05 -> 279.11 kB); build 1.78s -> 248ms.

**[chore] Toolchain catch-up:** `lint-staged` 16 -> 17, `wrangler` 4.110.0 -> 4.114.0, `hono` 4.12.31 -> 4.12.32.

**Verification:** `pnpm run check` green after each unit and at release — lint, format, typecheck, **1157 tests** (553 root / 206 shared / 202 admin / 92 mcp / 104 slackbot), both runtime-types gates, plus `pnpm install --frozen-lockfile` at every step.

---

## v1.30.2 (2026-07-24) — fix: Reference field eats typed hyphens (controlled-input trailing-trim)

**[fix] Hyphens are now typeable in the QR "Reference" field.** The controlled input re-based on the fully-normalised value on EVERY keystroke, and `normalizeQrId()`'s final step strips trailing hyphens — but the end of the string is exactly where kebab-case hyphens are typed, so each one vanished the moment it was entered (`office` → type `-` → field snapped back to `office` → next char produced `officew`). Pasted values and interior separators survived, which made the loss look intermittent. Fix: new `normalizeQrIdInput()` (identical chain WITHOUT the trailing trim) runs on keystrokes; the full `normalizeQrId()` now applies on blur AND at submit (the submit previously sent the raw value, so a trailing hyphen would also have 400'd against `QR_ID_REGEX`). Regression tests cover the keystroke sequence, separator-run collapse, and the exact input-variant+trim equivalence.

## v1.30.0 (2026-07-24) — QR codes, in-dashboard User Guide, and file-comment MCP writes

The largest feature release to date, shipped generic for self-hosters.

### QR codes

- **Unified QR resource** with optional route linking: URL / text / Wi-Fi / vCard payloads, KV-persisted under `qr:{domain}:{id}` in the existing ROUTES namespace (full-namespace scanners skip the prefix), CRUD at `/api/qr` + ephemeral `GET /api/qr/from-route`, authed-only SVG serving (`Cache-Control: private, no-store` — Wi-Fi payloads can carry credentials). Route-linked codes encode the SHORT URL: re-point the route, never reprint.
- **Neutral by default, preset-ready**: the template ships no branded presets — every code defaults to black-on-white with full custom colour/logo fields. Add your own presets to `shared/src/qr-brand-presets.ts`; a drift-guard test forces every SUPPORTED_DOMAIN to be either branded or deliberately neutral, so new domains can never ship with an undecided design.
- **Editor**: live preview with contrast warnings, Wi-Fi security categories (WPA universal / Enterprise 802.1X / Open / WEP) with credential redaction in audit rows, SVG + PNG downloads (canvas raster, wide-logo support), a Reference field with kebab normalisation + payload-derived prefill, field tooltips, and a Routes-page quick-QR action.
- **API + audit**: plain-Hono routes under the admin chain (byte-budget payload cap, same-domain link guard, type immutability); new audit actions `qr_create` / `qr_update` / `qr_delete` (dashboard filters/icons derive automatically); OpenAPI spec gains the four QR path templates (seven operations) + enum values.
- **MCP**: 6 new tools (`list_qrs`, `get_qr`, `create_qr`, `update_qr`, `delete_qr`, `get_route_qr`) — catalog 22 → 29 tools.

### `update_object_comment` MCP tool

File comments (readable via object list/meta responses) are now writable via MCP: input `{bucket, key, comment}` with comment REQUIRED — `null`/`''` clears, absence is a 400 (never a silent clear) — riding the existing `PUT /api/storage/:bucket/comment/:key` endpoint. Storage tools 10 → 11. Nullable-boundary regression tests included.

### User Guide + Resources group

- **In-dashboard User Guide** (`/guide`, lazy-loaded): 11 task-first sections covering the whole platform for a self-hosted single-operator deployment, with a coverage parity test (every sidebar page must be documented or CI fails) and a first-visit **welcome dialog** (localStorage once-per-browser, never re-prompts).
- **MCP tab** (`/integrations/mcp`): tool catalog derived live from the shared definitions + stdio install instructions for Claude Code / Claude Desktop.
- **Sidebar Resources group** (User Guide → MCP → Changelog, order pinned by test) via a new `layout/nav-items.ts` module; Cmd+K palette gains QR Codes / User Guide / MCP entries; contextual `?` help icons deep-link into guide sections.
- **Changelog release dates**: version headers now carry dates rendered on the Changelog page; all undated historical headers were backfilled from git history (80/80 dated).

**Also in this release:** `backupKV` now includes `qr:{domain}:` keys (QR records were silently absent from daily backups) + regression test; MCP tab snippets corrected to `EDGE_ROUTER_API_KEY` (the variable the stdio server actually reads); the Routes-row "QR Code" action (preview/downloads + Save-as-QR route linking with dedup guard) added so the dynamic-QR workflow is reachable from the dashboard; `@vitest/coverage-v8` realigned to the vitest-3 root graph (admin carries its own v4 pin); mcp/README tool tables completed + catalog count pins in tests; guide prose corrected; deep sanitisation pass on fixtures/comments (generic names, example-family domains); 9 QR route integration tests added. **Known considerations:** admin API errors are plain-text `HTTPException` responses repo-wide (the dashboard shows a generic message rather than the server detail); stored-QR dashboard previews always encode the short URL (the Worker's image endpoint additionally falls back to the stored payload if a linked route was deleted); MCP `clearLinkedRoute` expects a real boolean.

### Internals & chores

- `src/routes/request-context.ts` extracted from admin.ts (shared domain/actor helpers for the admin sub-routers); dialog `feedbackTrigger` prop (in-dialog feedback button); `qrcode-svg` dependency (shared).
- Dependency refresh: within-range `pnpm update -r` + `@vitest/coverage-v8` 3.x → 4.1.10 (vitest 4 peer), audit clean. Includes the 2026-07-10 security-advisory patches.

## v1.29.0 (2026-06-24) — Storage-tab pagination + proxy preserveQuery fix

- **[feature] Storage-tab offset pagination.** The Storage tab can now page through a folder beyond 100 items — prev/next + page-size selector + total count. `GET /api/storage/:bucket/objects` gains an **offset mode** (triggered by an explicit `offset` query param): one capped `bucket.list` (`LIST_MATERIALISE_CAP = 1000`, a single call), a synthesised `total`, and a combined folders-first slice, returning `meta:{total,count,offset,limit,hasMore}` + `capped`. **Cursor/legacy mode (no `offset`) is preserved** so the MCP server's forward-cursor pagination is unaffected. Files: `src/routes/storage.ts`, `shared/src/{types,client}.ts`, `admin/src/lib/api-client.ts`, `admin/src/pages/storage.tsx`, `openapi/bifrost-api.yaml`, `test/storage.test.ts`.
- **[fix] Proxy routes honour `preserveQuery`.** `handleProxy` now drops the query string upstream when a route sets `preserveQuery=false` (was unconditional; redirect routes already honoured it). `src/handlers/proxy.ts`.
- **[test] Deterministic audit-poller test.** Froze the clock in `test/audit/cf-audit-poll.test.ts` to remove a wall-clock dependency in the watermark assertion (assertion unchanged).

## v1.28.0 (2026-06-10) — External R2 operations audit capture (optional, ships dormant)

Closes the audit blind spot for self-hosters who want it: R2 operations made **outside Bifrost** (Cloudflare dashboard, Wrangler, direct S3/REST API keys) can now land in the same `audit_logs` table and dashboard audit page, labelled by a new `source` column (`bifrost` | `r2_event` | `cf_audit`).

- **[feature] Layer 1 — R2 event consumer** (`src/queue/r2-events.ts`, `queue()` export): R2 event notifications → Cloudflare Queue (60s delivery delay) → consumer with exact structured correlation dedup (events explained by Bifrost's own audit rows are dropped — never substring matching; one create + one delete slot per row via `r2_event_correlations`), at-least-once idempotency via `r2_event_seen` fingerprints written in the same atomic D1 batch, and STRICT inserts (failure → retry → DLQ, never ack-and-lose). Backup-cron writes system-attributed; feedback-bucket writes always recorded with pipeline attribution. **Requires Workers Paid (Queues).**
- **[feature] Layer 2 — CF account audit-log poller** (`src/audit/cf-audit-poll.ts`, new `*/30 * * * *` cron): records R2/queue-scoped control-plane changes **with the real Cloudflare actor** — and tamper-protects Layer 1 (rule deletion is itself captured). Watermark cursor with 60s overlap re-query + exact `json_extract` idempotency. **Works on the free plan.**
- **[feature] Surface**: migration `drizzle/0010_external_audit_capture.sql` (`source` column + 3 tables + indexes), 3 new audit actions (18→21), `?source=` API filter, admin UI Source filter + per-row source badges + detail-dialog Source field, API Shield schema updated (new enum values + `source` param).
- **[config] Dormant by default / free-plan graceful degradation**: both flags ship `"off"`, the queue consumer block ships commented out (an active block would break `wrangler deploy` for free-plan upgraders), the poller no-ops loudly-logged when unconfigured, and the new `*/30` cron is free-plan-safe. Full setup + the two Cloudflare API-token traps (account-owned `cfat_` tokens rejected; no dedicated audit-logs permission — use Account Settings: Read): README → "External R2 operations audit capture". Plan-gating contract: CLAUDE.md.
- **[fix] Audit action filter** now derives from the canonical shared `AuditActionSchema` (was an inline copy) — the three new actions are filterable and the list can never drift again. `computeNavTargets` skips `cf_config_change` rows (their `path` is `resource.type/resource.id`, not a real bucket/key — previously produced a dead-end "View file in storage" link; regression-tested).

Rollback: flip `R2_EVENT_AUDIT` / `CF_AUDIT_POLL` to `"off"` + redeploy. The migration is additive (`source` defaults `'bifrost'`).

## v1.27.1 (2026-06-04) — dependency maintenance (minor/patch)

Routine in-major dependency refresh across the workspace. No source changes; all checks green (lint + format + typecheck + test, 515 + 117 + 80 + 158 + 104 tests passing).

### Bumps

- **Root:** `@cloudflare/workers-types` 4.20260601.1 → 4.20260604.1, `oxlint` 1.67.0 → 1.68.0, `wrangler` 4.95.0 → 4.98.0
- **admin:** `@tanstack/react-query` 5.100.14 → 5.101.0, `react` + `react-dom` 19.2.6 → 19.2.7, `react-router-dom` 7.16.0 → 7.17.0, `@types/react` 19.2.15 → 19.2.16, `eslint-plugin-oxlint` 1.67.0 → 1.68.0, `typescript-eslint` 8.60.0 → 8.60.1, `vitest` 4.1.7 → 4.1.8
- **mcp / shared:** `vitest` 4.1.7 → 4.1.8
- **slackbot:** `@cloudflare/workers-types` 4.20260601.1 → 4.20260604.1, `wrangler` 4.95.0 → 4.98.0

### Security

- **Resolved moderate `esbuild` advisory (GHSA-67mh-4wv8-2f99)** — the deprecated `@esbuild-kit/core-utils` loader nested in `drizzle-kit` pinned `esbuild@0.18.20` (`<=0.24.2`). Added scoped pnpm override `"@esbuild-kit/core-utils>esbuild": ">=0.25.0"`; `drizzle-kit` still runs (`db:generate`). Dev-only / transitive.
- **Critical `vitest` advisory (GHSA-5xrq-8626-4rwp, `<4.1.0`) NOT resolved on root + slackbot** — patched range is `>=4.1.0`, a major bump blocked by the `@cloudflare/vitest-pool-workers` 2.0.x–3.2.x peer constraint (see Deferred). admin/mcp/shared are already on `vitest` 4.1.8 (patched). The advisory only applies when the Vitest **UI server** is listening (`--ui`); this repo runs `vitest run` with no UI in dev or CI, so exposure is nil.

### Deferred (major — not applied)

- **Dependabot PR #18** — `vitest` 3.2.4 → 4.1.0 (root + slackbot): major bump, deferred. Root/slackbot stay on `vitest` 3.2.4 and `@vitest/coverage-v8` 3.2.4 because `@cloudflare/vitest-pool-workers` requires the `vitest` 2.0.x–3.2.x peer range; moving to vitest 4 needs a coordinated pool-workers major bump.
- Other majors held: `@vitejs/plugin-react` 6.x, `lint-staged` 17.x, `typescript` 6.x, `vite` 8.x, `@cloudflare/vitest-pool-workers` 0.16.x, `lucide-react` 1.x.

---

## v1.27.0 (2026-06-04) — R2 key normalization + storage rename UX + typography DRY

### R2 object-key normalization (lowercase + kebab-case)

NEW R2 keys are normalized to lowercase-kebab, fixing the R2 case-sensitivity footgun (`Report.pdf` ≠ `report.pdf` → a route target with the wrong case 404s) and `%20` URL noise. **Write-time-only — existing objects + their live URLs are untouched** (no forced migration).

- **Shared normalizer:** `normalizeR2Key()` (`shared/src/r2-key.ts`) — per-segment slugify (lowercase; NFKD-transliterate accents → `cafe`; whitespace + URL-noisy specials → `-`; collapse/trim) preserving `/` (subdir) and the extension dot. Idempotent. Single source shared by the worker + dashboard.
- **Server (flag-gated `R2_KEY_NORMALIZE`):** `validateR2Key(key, { normalize })` applies it at the NEW-key sites only — upload, rename-target, move-dest (`src/routes/storage.ts`). Read/delete/metadata/comment/purge reference EXISTING keys and are never normalized. The dangerous-pattern REJECT still runs first (security pre-gate). Replace-keeps-existing-key guard on overwrite; collision → existing 409.
- **Default `R2_KEY_NORMALIZE = "sanitize"`** in `wrangler.toml [vars]` (both envs). The dashboard normalizes its own keys client-side regardless; the flag governs programmatic callers (API/MCP). 90s rollback: flip to `"off"`.
- **Dashboard:** the upload + rename dialogs clean the OS-filename auto-fill, show a live **"Saved as: …"** preview, and submit the normalized key (kebab placeholder + helper). Route path inputs carry the same kebab hint.

### Storage rename modal: surface key normalization

The **Edit Object → Rename** flow now always explains the Rename button's state instead of going silently dead when uppercase/spaces normalize back to the current key. Always-on preview (red error → grey "Normalizes to the current name — nothing to rename" no-op → "Saved as `<normalized>`" → amber "Key will change") + a disabled-reason tooltip. Frontend-only; the empty-input guard mirrors the submit guard (button-enabled ⟺ the rename fires).

### Typography DRY (`--mono-features`)

Behaviour-preserving cleanup of `admin/src/index.css`: the duplicated Maple Mono `font-feature-settings` (cv01 + cv32–cv37) are hoisted into a single `--mono-features` `@theme` custom property, referenced via `var()` on both mono surfaces (`code,pre,kbd,samp` + `.font-mono`). Zero visual change. Test guardrail added in `typography.test.ts`.

- **Dependency posture:** `pnpm.overrides` reviewed — already current; no change.
- **Tests:** +`normalizeR2Key` suite (`shared/src/r2-key.test.ts`); +`validateR2Key({ normalize })` cases; +route-level upload/rename normalization.

## v1.26.2 (2026-06-01) — Feedback attachment input hardening

Defense-in-depth follow-up to v1.26.1 (no functional change to valid flows). `pnpm run check` green.

- `feedback-dialog.tsx`: both attachment paths (auto screenshot + file picker) now route through a `makeAttachment()` helper that validates the blob MIME type against the accepted-image set and asserts the `URL.createObjectURL()` result uses the `blob:` scheme before storing it.
- Belt-and-braces for the CodeQL `js/xss-through-dom` alert, which was dismissed as a false positive after a data-flow review (`a.url` is always an opaque local `blob:` URL used only as an `<img src>`, never interpreted as HTML).

## v1.26.1 (2026-06-01) — Dependency maintenance + security patches

Security + routine dependency refresh; no functional changes. `pnpm run check` green.

- **Security (transitive overrides):** `qs` ≥6.15.2 (CVE-2026-8723 DoS), `fast-uri` ≥3.1.2 (CVE-2026-6321/6322 — two HIGH: path-traversal + host-confusion, via the MCP SDK's ajv), `postcss` ≥8.5.10 (dev), `ws` ≥8.20.1, `brace-expansion` ≥5.0.6 (corrected a stale override key range).
- **In-major refresh:** hono 4.12.23, @tanstack/react-query, react-hook-form, react-router-dom, @hookform/resolvers, tailwind-merge, @biomejs/biome 2.4.16, @types/react + @types/node, eslint 10.4.1, oxlint + eslint-plugin-oxlint 1.67.0, typescript-eslint, vitest 4.1.7, @tailwindcss/vite + tailwindcss, @cloudflare/workers-types, wrangler 4.95.0.
- **Accepted (dev-only):** esbuild GHSA-67mh-4wv8-2f99 — drizzle-kit's deprecated @esbuild-kit chain; a dev-server-only advisory, never invoked (drizzle-kit one-shot-transpiles its config), so zero runtime exposure.
- **Deferred (breaking majors):** typescript 6, vitest 4 stack, vite 8 / @vitejs/plugin-react 6, lint-staged 17, lucide-react 1.

## v1.26.0 (2026-05-31) — Audit UX + file comments + feedback work-queue

Three new admin-dashboard features, all gated by the existing `ADMIN_API_KEY`.

**Audit UX** — audit-log rows are clickable, opening a detail dialog with pretty-printed details, copy-raw-JSON, open-live-URL, and jump-to-route / jump-to-storage navigation.

**File comments** — free-text note per R2 object, stored in a new `file_comments` D1 sidecar (PK `bucket`+`key`). Surfaced via a comment field in the storage edit dialog + an indicator in the object list; carried across rename/move; new `PUT /api/storage/:bucket/comment/:key` endpoint. Migration `0008_file_comments.sql`.

**Feedback work-queue** — in-dashboard feedback (bug / feature / question / other) with typed taxonomy, human IDs `F-<n>` (via a `counters` table), screenshots + a redacted diagnostic capture bundle stored in a dedicated `FEEDBACK_BUCKET` R2 bucket, an admin triage queue, and a structured export. Trigger via header pill, global `⌘/`, sidebar, or the feedback page. Migration `0009_feedback.sql`. OpenAPI schema extended for API Shield.

Self-hosters: create an R2 bucket and bind it as `FEEDBACK_BUCKET`, then apply migrations `0008`/`0009` per environment (not auto-applied by CI).

## v1.25.1 (2026-05-27) — Noto Sans R2 path consolidation

Noto Sans SC + TC moved from two separate R2 prefixes (`/fonts/noto-sans-sc/` + `/fonts/noto-sans-tc/`) into a single consolidated `/fonts/noto-sans/` directory. Both `@font-face` declarations updated in `admin/src/index.css`; matching typography test assertions updated in `admin/src/lib/typography.test.ts`.

If you've forked bifrost-router and self-host your own brand fonts, this change does not affect you — your `@font-face` URLs are unaffected.

---

## v1.25.0 (2026-05-27) — Canonical four-font typography stack

Adds three font families to the dashboard's default typography stack — Inter italic (so `<em>` renders true italic instead of synthesised oblique), Maple Mono NL for code surfaces, and Noto Sans SC + TC for Chinese-language content. All four are SIL OFL 1.1 licensed and load from the same CDN as the existing Inter face.

### What changes on the dashboard

| Surface | Before (v1.24.0) | After (v1.25.0) |
|---|---|---|
| Latin body | Inter Variable (roman only) | Inter Variable (roman + italic) — `<em>` now renders true italic |
| `<code>`/`<pre>`/`<kbd>`/`<samp>` | Tailwind 4 default mono (`ui-monospace, monospace`) — system mono per OS | Maple Mono NL Variable with `cv01` + `cv32`–`cv37` feature settings (engineering `@`, continuous-slash `$`, non-cursive italic) |
| Inline mono utility | None | `.font-mono` utility class — applies Maple Mono NL + feature settings to non-semantic spans (e.g. R2 keys in `<span>` elements) |
| Simplified Chinese (`[lang^="zh-Hans"]`, `lang="zh-CN/SG/MY"`) | Inter → system stack | Inter (Latin) → Noto Sans SC (CJK) → PingFang SC → Hiragino Sans GB → Microsoft YaHei |
| Traditional Chinese (`[lang^="zh-Hant"]`, `lang="zh-TW/HK"`) | Inter → system stack | Inter (Latin) → Noto Sans TC (CJK) → PingFang TC → Hiragino Sans CNS → Microsoft JhengHei |

### Implementation

| File | Change |
|---|---|
| `admin/src/index.css` | Six `@font-face` declarations (Inter ×2, Maple ×2, Noto SC, Noto TC). `--font-mono`, `--font-sans-sc`, `--font-sans-tc` tokens added inside `@theme inline`. `code, pre, kbd, samp { font-family: var(--font-mono); font-feature-settings: 'cv01' 1, 'cv32'-'cv37' 1; letter-spacing: 0; }` in `@layer base`. CJK locale scoping via `[lang^="zh-Hans"]` / `[lang^="zh-Hant"]`. `.font-mono` utility class. Top-of-file comment block updated to document all four families and how to swap them for your own brand fonts. |
| `admin/src/lib/typography.test.ts` | New regression suite (21 assertions): every `@font-face` URL, every family token, `font-optical-sizing: auto` on body, mono surfaces bind `--font-mono`, all seven Maple feature settings active, CJK locale scoping present, every face declaration carries `font-display: swap`. |
| `admin/vitest.config.ts` | `test.css.include` enabled for `index.css` so `?raw` imports in tests resolve to real source (Vitest stubs CSS to empty strings by default). |

### Forking note

If you fork bifrost-router to use your own brand fonts, the canonical replacement pattern is:

1. Self-host your font woff2 files (or use a CDN you control)
2. Replace the six `@font-face` declarations at the top of `admin/src/index.css`
3. Update the four `--font-*` tokens in `@theme inline` to reference your families
4. Update or delete `admin/src/lib/typography.test.ts` — the URLs and family names are pinned to the default fonts

### Performance characteristics

- **Inter italic** (~120 KB): Lazy-loaded — only fetched on first `<em>` render.
- **Maple Mono NL** (~120 KB roman + ~141 KB italic): Lazy-loaded — only fetched on first code-surface render.
- **Noto Sans SC** (~7.4 MB) + **Noto Sans TC** (~5.2 MB): Lazy-loaded — only fetched on pages with `lang="zh-*"` scoping. English-only dashboards never trigger these.

All five new face declarations carry `font-display: swap` so non-blocking; FCP is unchanged from v1.24.0.

---

## v1.24.0 (2026-05-27) — Global security headers hardening + CI gate

Tightens `secureHeaders()` and adds a closed-allowlist Permissions-Policy header on every response. Brings the template's security headers in line with a production hardening baseline. Also closes a recursive-typecheck CI gap that hides root Worker type errors from the `check` chain.

### `src/index.ts` — secureHeaders hardening

- **HSTS upgraded** from `max-age=15552000` (180 days) to `max-age=31536000` (1 year — the HSTS-preload-eligible threshold).
- **`xFrameOptions: 'DENY'`** added. Hono's default is `SAMEORIGIN`; `DENY` is strictly stronger (clickjacking defence).
- The remaining Hono defaults (`xContentTypeOptions`, `crossOriginOpenerPolicy`, `crossOriginResourcePolicy`, `referrerPolicy`, `xDnsPrefetchControl`, `xDownloadOptions`, `xPermittedCrossDomainPolicies`) are kept.

### `src/index.ts` — Permissions-Policy global middleware

Hono's `secureHeaders()` API does not support Permissions-Policy, so it's attached via a separate global middleware that runs after `next()` (so it modifies the populated response). The 27-feature deny list:

```
accelerometer, ambient-light-sensor, autoplay, battery, camera,
cross-origin-isolated, display-capture, encrypted-media,
execution-while-not-rendered, execution-while-out-of-viewport,
fullscreen (self only), geolocation, gyroscope, keyboard-map,
magnetometer, microphone, midi, navigation-override, payment,
picture-in-picture, publickey-credentials-get, screen-wake-lock,
sync-xhr, usb, web-share, xr-spatial-tracking,
interest-cohort, attribution-reporting
```

`interest-cohort` (FLoC) and `attribution-reporting` are privacy-adjacent denials. `fullscreen=(self)` allows same-origin fullscreen (admin dashboard may use it) while denying cross-origin embeds. All others are `()` (closed allowlist).

**Forker note:** if your deployment uses any of the denied browser features, edit the `PERMISSIONS_POLICY` array in `src/index.ts` before deploying. The defaults are safe for the reference admin dashboard.

### `package.json` — CI gate

Added `pnpm run typecheck` (root) to the `check` chain. Previously only `pnpm run -r typecheck` ran, which is recursive across workspaces and silently skips the root Worker. The repo currently has 0 root errors, so the gate is preventive — future regressions caught at `check` time.

### `test/middleware/secure-headers.test.ts` — regression coverage

- Updated HSTS assertion from `max-age=15552000` to `max-age=31536000`.
- Updated `x-frame-options` assertion from `SAMEORIGIN` to `DENY`.
- New `Permissions-Policy` describe block: 2 cases asserting the camera/microphone/geolocation/payment/FLoC/attribution-reporting denials are present, no `=none` (must use `=()`), and the header attaches to JSON API responses too.

### Non-goals (explicit skips)

| Item | Reason |
|---|---|
| HSTS `includeSubDomains` + `preload` | Requires per-subdomain HTTPS audit. Forkers should audit their own subdomain inventory before adding these directives. |
| CSP framework | Defer for template; forkers should scope CSP to their dashboard's specific origins. |
| Third-party analytics | Out of scope for open-source template. |
| An external identity provider / JWKS | Out of scope (template ships with simple `X-Admin-Key` auth). |

### Rollback

Single-commit revert per file. No data migration, no schema, no state.

---

## v1.23.0 (2026-05-26) — Dashboard typography: Gilroy → Inter Variable (full Inter v4 spec)

Replaces Gilroy with **Inter Variable v4.1** as the dashboard typeface. Single-pass migration consolidating the full Inter v4 design-system stack — font swap, optical sizing, weight standardisation, and the size-tied tracking table — into one Y-bump.

### Why Inter v4

- **Open licence (SIL OFL 1.1)** — Inter is freely usable and redistributable; suitable for forks of this open-source repo.
- **Variable font** — single woff2 file carries all weights (100–900) AND optical sizes (14–32) via the `opsz` axis. Replaces 4 static Gilroy TTF downloads.
- **Industry standard** — Linear / GitHub / Mozilla / Stripe all use Inter for dashboards.

### Font asset

Public CDN default configured in `admin/src/index.css` (matches the previous Gilroy hosting pattern). Forkers self-hosting their own font should update both the `@font-face` declaration in `admin/src/index.css` and the `<link rel="preload">` in `admin/index.html` — see comment block at the top of `index.css` for the substitution pattern.

### Dashboard code changes

#### `admin/src/index.css`

- **Removed:** 4 `@font-face` Gilroy TTF declarations (Regular/Medium/SemiBold/Bold).
- **Added:** 1 `@font-face` Inter Variable woff2 declaration with `font-weight: 100 900` range, `format("woff2-variations")`.
- **Token rename:** `--font-gilroy` → `--font-inter`.
- **Paired-token tracking table** (Tailwind 4) — every `--text-{name}` token now carries `--letter-spacing` per Inter v4 spec (positive <16px for small-text legibility, near-zero at 16px, increasingly negative >16px for display polish). Tailwind built-in classes (`text-xs` through `text-7xl`) also overridden.
- **Optical sizing:** `body { font-optical-sizing: auto; }` engages Inter v4's `opsz` axis.
- **Deleted redundant manual classes:** `.text-display`, `.text-huge`, `.text-xlarge`, `.text-large` removed from `@layer utilities` (Tailwind 4 auto-generates from paired tokens).
- **Utility class rename:** `.font-gilroy` → `.font-inter`.
- **Body + headings:** `var(--font-gilroy)` → `var(--font-inter)`.
- **Header comment block** updated to describe the Inter v4 axis pattern and how forkers can substitute their own brand font.

#### `admin/index.html`

- **Added** `<link rel="preload">` for Inter Variable woff2 — eliminates flash-of-unstyled-text on first paint.

#### `admin/src/components/ui/sidebar.tsx` — Option A weight drop

- Removed `font-medium` (500) on the always-on `sidebar-group-label` (line 388) and `sidebar-menu-badge` (line 563). These elements now use default 400 weight; combined with `opsz auto`, they read with the right visual texture.
- **Kept** `data-[active=true]:font-medium` (line 454) — the active-menu-item emphasis pattern.

#### Component renames (11 files)

All `font-gilroy` Tailwind utility class references renamed to `font-inter` across admin components and pages.

### Inter v4 tracking table (rsms.me/inter spec)

| Token / Tailwind class | Size | Letter-spacing |
|---|---|---|
| `text-mini` | 9px | +0.0089em |
| `text-tiny` / `text-xs` | 12px | +0.005em |
| `text-small` / `text-sm` | 14px | +0.003em |
| `text-base` | 16px | -0.0011em |
| `text-large` / `text-lg` | 18px | -0.0033em |
| `text-xl` | 20px | -0.0067em |
| `text-xlarge` / `text-2xl` | 24px | -0.0125em |
| `text-3xl` | 30px | -0.0175em |
| `text-huge` / `text-4xl` | 32–36px | -0.0192em / -0.0217em |
| `text-display` / `text-5xl` | 48px | -0.0289em |
| `text-6xl` / `text-7xl` | 60–72px | -0.0322em / -0.0344em |

### Design system standard locked

Dashboard now uses ONLY standard 100-step weights (400 default, 500 medium for active emphasis, 600 semibold for wordmark / banners). No arbitrary intermediate weights. Tracking applied automatically per Tailwind size class — no per-component tuning required.

### Forker note: customising the font

The dashboard inherits all Inter v4 behaviour (opsz axis + tracking table + weight stops) from the `@font-face` declaration and the `@theme inline` tokens in `admin/src/index.css`. To swap to a different brand font:

1. Replace the `@font-face` declaration with your own font's URL + format
2. Update `--font-inter` in `@theme inline` to reference your font name
3. If your font ISN'T variable, drop the tracking-table paired tokens (or keep them — they degrade gracefully)
4. Rebuild the dashboard (`pnpm --filter admin build`)

### Testing posture

CSS + className changes only; no logic or component-behaviour changes. Existing test suite must still pass. CI runs lint/format/typecheck/test on every push.

### Rollback

- **L0 (5 min):** revert this commit + retag previous version. Dashboard rebuilds with Gilroy classes; Inter preload becomes harmless 404 on subsequent forks.

---

## v1.22.12 (2026-05-07)

### Changed
- **Bump minor/patch dependencies** — routine refresh + security pickups:
  - `hono` `^4.12.12` → `^4.12.18` (root + slackbot) — picks up GHSA-69xw-7hcm-h432 (JSX tag-name HTML injection) and GHSA-9vqf-7f2p-gf9v (bodyLimit bypass for chunked requests). Supersedes Dependabot PR #6.
  - `wrangler` `4.82.2` → `4.90.0` (root + slackbot)
  - `@cloudflare/workers-types` `^4.20260415.1` → `^4.20260507.1` (root + slackbot)
  - `@biomejs/biome` `^2.4.12` → `^2.4.14` (root)
  - `oxlint` / `eslint-plugin-oxlint` `^1.60.0` → `^1.63.0` (root + admin)
  - `zod` `^4.3.6` → `^4.4.3` (all packages)
  - `@types/node` `^25.6.0` → `^25.6.1` (admin/shared/mcp/slackbot)
  - `react` / `react-dom` `^19.2.5` → `^19.2.6` (admin)
  - `@tanstack/react-query` `^5.99.0` → `^5.100.9` (admin)
  - `react-hook-form` `^7.72.1` → `^7.75.0` (admin)
  - `react-router-dom` `^7.14.1` → `^7.15.0` (admin)
  - `tailwindcss` / `@tailwindcss/vite` `^4.2.2` → `^4.2.4` (admin)
  - `eslint` `^10.2.0` → `^10.3.0` (admin)
  - `typescript-eslint` `^8.58.2` → `^8.59.2` (admin)
  - Added `pnpm.overrides` entry `ip-address@<=10.1.0` → `>=10.1.1` to resolve GHSA-v2v4-37r5-5v8g (XSS in `Address6` HTML-emitting methods, transitive via `mcp > @modelcontextprotocol/sdk > express-rate-limit > ip-address`).
  - `pnpm-lock.yaml` regenerated. Major-version updates (`typescript` 6, `vite` 8, `vitest` 4 root/slackbot, `@vitest/coverage-v8` 4, `@vitejs/plugin-react` 6, `@cloudflare/vitest-pool-workers` 0.16, `lint-staged` 17, `lucide-react` 1.x) were intentionally deferred. CI parity validated locally: lint, admin lint, format check, root + workspace typechecks, and full test suite (root 471 + workspace 100% passing) all green. `pnpm audit --prod` reports no known vulnerabilities.

---

## v1.22.11 (2026-05-07)

### Changed
- Trimmed verbosity introduced by the v1.22.7–v1.22.10 series:
  - `src/utils/safe-service-fetch.ts` — dropped the unused `SafeServiceFetchContext` interface; inlined the param shape on the function signature.
  - `CHANGELOG.md` — collapsed v1.22.7–v1.22.10 narrative blocks; added an umbrella note at the top of the series.
  - `CLAUDE.md` — replaced the multi-paragraph "Service-Binding Fetch Resilience" subsection with a 2-line pointer to the helper JSDoc.

  Pure cleanup. No behaviour change.

---

> **v1.22.7–v1.22.10 — scanner-resilience series.** Three releases fixing
> `scriptThrewException` on double-URL-encoded scanner paths. v1.22.7
> enables observability, v1.22.9 adds a tested `safeServiceFetch` helper
> around the service-binding fallback (there is no v1.22.8), v1.22.10
> corrects the failure status code from 404 to 503.

## v1.22.10 (2026-05-07)

### Changed
- `safeServiceFetch` failure path now serves **503 instead of 404** — 404 conflated "URL doesn't exist" with "upstream is unavailable", hiding incidents and confusing CDN cache. One-line change in `src/index.ts`; helper unchanged.

---

## v1.22.9 (2026-05-07)

### Added
- `safeServiceFetch` helper for service-binding fetch resilience — `src/utils/safe-service-fetch.ts` exports `safeServiceFetch(service, req, ctx) → Promise<Response | null>` which wraps `service.fetch(new Request(req))` in `try/catch`. URL-parse errors (e.g. `/%252fmaster%252f.env` from scanners) and binding failures return `null` + `warn` log instead of `scriptThrewException`. The service-fallback branch in `src/index.ts` calls the helper. 8 unit tests in `test/utils/safe-service-fetch.test.ts`.

---

## v1.22.7 (2026-05-06)

### Fixed
- Added `enabled = true` to the top-level `[observability]` block in `wrangler.toml`. Without the parent flag, Cloudflare retains no Workers Logs or Traces — child flags alone don't persist.

---

## v1.22.6 (2026-04-15)

### Changed
- **Bump minor/patch dependencies** — routine dev-tooling refresh:
  - `@biomejs/biome` `^2.4.11` → `^2.4.12` (root)
  - `@cloudflare/workers-types` `^4.20260414.1` → `^4.20260415.1` (root + slackbot)
  - `wrangler` `4.81.1` → `4.82.2` (root + slackbot)
  - `pnpm-lock.yaml` regenerated. No dependabot PRs or security alerts were open at the time of this bump. Major-version updates (`typescript` 6, `vite` 8, `vitest` 4 root/slackbot, `@vitest/coverage-v8` 4, `@vitejs/plugin-react` 6, `@cloudflare/vitest-pool-workers` 0.14, `lucide-react` 1.x) were intentionally deferred. CI parity validated locally: lint, admin lint, format check, root + workspace typechecks, full test suite (root 463 + shared 68 + admin 79 + mcp 80 + slackbot 104 = 794 tests), and admin dashboard build all pass.

---

## v1.22.5 (2026-04-15)

### Changed
- **Restore Gilroy `@font-face` declarations (public CDN default)** — v1.22.4 removed the four `@font-face` blocks that loaded Gilroy from a public CDN, thinking it was a leak. The CDN bucket is in fact a public R2 bucket intended to serve the font publicly, so it's an appropriate default for this template. Restored the declarations in `admin/src/index.css` with an updated comment explaining that (a) the default loads from this public CDN, (b) the `font-display: swap` fallback stack handles CDN-unreachable cases gracefully, and (c) self-hosters can replace the blocks with their own font URLs. The rest of the v1.22.4 sanitisation sweep (the `VITE_API_URL` default, server comments, absolute-path examples, JSDoc host examples, and the changelog wording) remains unchanged.

---

## v1.22.4 (2026-04-15)

### Changed
- **Sanitisation sweep for public distribution** — remove or genericise residual references to personal/team infrastructure that had leaked into the public template:
  - **`VITE_API_URL` default** — `admin/Dockerfile`, `admin/Dockerfile.tailscale`, and `admin/.env.example` defaulted to a personal domain. Now defaults to `https://yourdomain.com` — self-hosters must set `VITE_API_URL` to their own Bifrost admin API origin at build time.
  - **Gilroy font `@font-face` blocks** — `admin/src/index.css` previously loaded the Gilroy typeface from a third-party CDN hard-coded into the template. Removed the four `@font-face` declarations; kept the `--font-gilroy` CSS variable with its `ui-sans-serif, system-ui, sans-serif` fallback stack so existing `font-gilroy` utility classes continue to resolve gracefully. Replaced with an inline comment documenting how self-hosters can supply their own brand font.
  - **Private brand naming in dashboard CSS and JSDoc** — renamed to generic "Brand"/"Color Palette" labels in `admin/src/index.css` and `admin/src/lib/parse-changelog.ts`.
  - **`hostHeader` JSDoc examples** — changed to `"example.com"` in `shared/src/types.ts`, `shared/src/tools.ts`, `src/types.ts` (4 occurrences).
  - **Server-specific comment in `admin/docker-compose.prod.yml`** — changed to generic "your server".
  - **Absolute-path example in `mcp/PLAN.md`** — changed to `/path/to/bifrost-router/mcp/dist/index.js` (two occurrences).
  - **Stale excluded path in `.dockerignore`** — removed (file does not exist in this repo; it was a stale leftover).
  - **`CHANGELOG.md` wording** — historical entries reworded to remove internal names. No functional history was altered.
- **`CONTRIBUTING.md` GitHub Issues link** — kept as-is (`github.com/henrychong-ai/bifrost-router`). This is the canonical public-repo URL that contributors need to file issues against; the `henrychong-ai` GitHub org owns this public template.

---

## v1.22.3 (2026-04-15)

### Changed
- **Docker build cache optimisations — `admin/Dockerfile.tailscale` + `.dockerignore`** — bundle of six changes that move the build-cache hit rate on typical release-tag builds from ~16% (baseline) to ~40–60%, and skip `pnpm install` / vite build entirely on source-only commits:
  - **Defer `CHANGELOG.md` COPY to post-install** — `CHANGELOG.md` is consumed by vite (`admin/src/pages/changelog.tsx` imports it via `?raw`), not by `pnpm install`. Moving it after install stops every CHANGELOG edit from busting the install layer.
  - **pnpm store cache mount** — `RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store/v3 pnpm install ...`. Even when the install layer itself invalidates (e.g. root `package.json` version bump on a release), packages are served from the mounted store instead of re-downloaded. Typical install drops from ~13s to ~3s on invalidation.
  - **Vite pre-bundling cache mount** — `RUN --mount=type=cache,id=vite-deps,target=/app/admin/node_modules/.vite pnpm run build`. Preserves the `optimizeDeps` scan across builds.
  - **apk cache mount in stage-1** — `RUN --mount=type=cache,id=apk-cache,target=/var/cache/apk` with `ln -s /var/cache/apk /etc/apk/cache` (`--no-cache` removed so the mount actually persists).
  - **`COPY --link` on stage-1 cross-stage and static copies** — Tailscale binaries, `dist` from builder, nginx.conf, start script. BuildKit computes layers in parallel instead of sequentially.
  - **`.dockerignore` excludes build-irrelevant `admin/` files** — `admin/Dockerfile*`, `admin/docker-compose*.yml`, `admin/eslint.config.js`, `admin/vitest.config.ts`, `admin/README.md`, `admin/dist`, `shared/dist`. Removed the `!admin/**/*.md` re-inclusion. Editing the Dockerfile itself no longer invalidates the source COPY layer.
- **BuildKit requirement** — these mount/link directives require BuildKit ≥ 0.10. `docker/setup-buildx-action@v3` in CI pipelines (used by `ci-cd.yml.example`) provides this automatically. Self-hosters running `docker build` locally should use a recent Docker Desktop / Docker Engine with BuildKit enabled (the default since Docker 23).

---

## v1.22.2 (2026-04-14)

### Added
- **Drift-detection test for `SUPPORTED_DOMAINS`** — `test/supported-domains-consistency.test.ts` asserts that all three hardcoded copies (`src/types.ts`, `shared/src/types.ts`, `admin/src/context/filter-types.ts`) plus the OpenAPI `DomainQuery` enum contain identical domain lists. Self-hosters adding new domains will get a CI failure if they miss any of the 4 locations.

### Changed
- **"Adding a New Supported Domain" checklist updated from 4 → 6 locations** — `shared/src/types.ts` and `admin/src/context/filter-types.ts` were silently missing from the checklist, which let the copies drift.

---

## v1.22.1 (2026-04-14)

### Changed
- **Use `routeKey()` helper in normalize-case endpoint** — `POST /api/routes/normalize-case` now uses the existing `routeKey(domain, path)` helper from `src/kv/schema.ts` instead of hand-constructing keys. Refactor-only; no behaviour change.

---

## v1.22.0 (2026-04-14)

**Case-insensitive routing + dependency bumps**

### Changed
- **Case-insensitive paths** — All route paths are normalized to lowercase. Visitors can use any case in the URL (e.g., `/LinkedIn`, `/LINKEDIN`, `/linkedin`) and it will match the stored route. `normalizePath()` now applies `.toLowerCase()` as the final step.
- **Dashboard path input** — Path inputs in create and edit mode automatically convert to lowercase as the user types.
- **Removed case conflict checks** — Case conflict detection in route creation, migration, and transfer is removed (now redundant since all paths are lowercase). The exact-match duplicate check remains.
- **Dependency bumps** — wrangler 4.78.0 → 4.81.1, biome 2.4.9 → 2.4.11, oxlint 1.57.0 → 1.60.0, plus minor/patch updates across the monorepo.

### Added
- **`POST /api/routes/normalize-case`** — One-time migration endpoint to convert existing KV routes with uppercase paths to lowercase. Idempotent and safe to re-run. Self-hosters should run this once after upgrading if they have pre-existing routes with uppercase paths.
- **Oxlint 1.60 rule handling** — Disabled `vitest/require-mock-type-parameters` and `react/hook-use-state` (intentional — see CLAUDE.md rationale). Removed deleted `unicorn/prevent-abbreviations` rule.

---

## v1.21.2 (2026-04-12)

### Fixed
- Add `sharp` to `pnpm.onlyBuiltDependencies` — resolves "Ignored build scripts" warning during install

---

## v1.21.1 (2026-04-11)

**Security patches — dependabot advisories resolved**

### Security
- **hono 4.12.9 → 4.12.12** — Patches cookie prefix bypass (GHSA-r5rp-j6wh-rvv4), cookie name validation in `setCookie()`, IPv4-mapped IPv6 `ipRestriction()` bypass, `serveStatic` repeated-slash middleware bypass, and `toSSG()` path traversal
- **@hono/node-server 1.19.11 → 1.19.13** (transitive via `@modelcontextprotocol/sdk`) — `serveStatic` middleware bypass
- **vite 7.3.1 → 7.3.2** — Patches WebSocket arbitrary file read, `server.fs.deny` query bypass, and optimized deps `.map` path traversal
- **path-to-regexp 8.3.0 → 8.4.2** (transitive via `express`) — DoS via sequential optional groups and multiple wildcards
- **brace-expansion 5.0.2 → 5.0.5** (transitive via `minimatch`) — Zero-step sequence process hang / memory exhaustion

### Dependencies
- Added pnpm overrides for `hono`, `@hono/node-server`, `path-to-regexp`, `brace-expansion`, and `vite` to force patched versions across all workspace packages

---

## v1.21.0 (2026-03-27)

### Added
- **Copy target URL** — Copy icon next to destination URL in route edit dialog (redirect/proxy targets and R2 file URLs)
- **Path case conflict blocking** — Red error + disabled submit when a case-insensitive path duplicate exists (e.g., creating `/TEST1` when `/test1` exists)

### Fixed
- **Duplicate target self-match** — Route no longer flags itself as a duplicate when editing
- **Case-insensitive target detection** — Duplicate target check now uses case-insensitive matching
- **Server-side path enforcement** — API returns 409 for case-insensitive path conflicts on create, migrate, and transfer

---

## v1.20.0 (2026-03-27)

**Duplicate target detection — real-time cross-domain route conflict awareness**

### Added
- **Duplicate target warning** — When creating or editing a route, an inline callout appears below the Target field if another route (same domain or any accessible domain) already points to the same URL. Non-blocking — routes can still be created intentionally.
- **Cross-domain prefetch** — Routes for all accessible domains are prefetched on dialog open for instant cross-domain duplicate detection.

---

## v1.19.0 (2026-03-26)

**Copy Link — one-click URL sharing for routes and files**

### Added
- **Copy Link (Routes)** — "Copy Link" in route three-dot menu copies the public URL to clipboard. Route URL with copy icon shown in edit dialog header.
- **Copy Link (Storage)** — "Copy Link" in file three-dot menu copies the R2 custom domain URL to clipboard. Copy icon added next to file URL in edit dialog.
- **`copyToClipboard` utility** — Shared clipboard helper with toast feedback

### Tests
- 3 new `copyToClipboard` unit tests

---

## v1.18.3 (2026-03-26)

### Dependencies
- wrangler 4.73.0 → 4.77.0, hono 4.12.7 → 4.12.9, @biomejs/biome 2.4.6 → 2.4.9
- @cloudflare/workers-types → 20260317.1, lint-staged → 16.4.0, oxlint 1.55.0 → 1.57.0
- pnpm 10.32.1 → 10.33.0

---

## v1.18.2 (2026-04-12)

### Fixed
- **Docker build** — Add `CHANGELOG.md` to Dockerfile COPY step and `.dockerignore` whitelist so the changelog dashboard page can resolve `?raw` import during container build

---

## v1.18.0 (2026-03-26)

### Added
- **Changelog dashboard** — New `/changelog` page with searchable version history, section badges, current version highlighting, and inline code rendering.
- **Sidebar changelog link** — Changelog nav item pinned at bottom of sidebar, clickable version in footer

### Changed
- **Vitest config** — Root vitest now excludes workspace packages (admin, shared, mcp, slackbot) to prevent Workers pool from picking up Node.js-only tests

---

## v1.17.2 (2026-03-26)

### Fixed
- **Security** — Patch 6 Dependabot alerts (all dev-only): picomatch ReDoS + method injection (→2.3.2/4.0.4), yaml stack overflow (→2.8.3), flatted prototype pollution (→3.4.2)

---

## v1.17.1 (2026-03-26)

### Fixed
- **Audit logging** — Fix typecheck errors in transfer route and cache purge handlers using non-existent `actor` property instead of `actorLogin`/`actorName`

---

## v1.17.0 (2026-03-26)

### Changed
- **Backup system** — Removed D1 analytics backup; D1 is now covered by Cloudflare Time Travel (automatic 30-day PITR). Backup system now backs up KV routes only (~8KB/day).
- **Backup retention** — Changed from 30-day daily / 90-day weekly to indefinite retention (negligible storage cost)
- **Manifest version** — Bumped to 2.0.0 (removed `d1` and `retention` fields)
- **Dashboard** — Removed D1 analytics row count from backup health widget

### Removed
- `src/backup/d1.ts` — D1 table export (redundant with Time Travel)
- `src/backup/retention.ts` — Backup cleanup (no longer needed with indefinite retention)

---

## v1.16.4 (2026-03-15)

### Fixed
- **Storage cross-nav** — Fix race condition where auto-open fired against cached data from wrong bucket before bucket selection completed

---

## v1.16.3 (2026-03-15)

### Added
- **Storage dialog** — "View in Routes" clickable rows for associated routes, navigates to routes tab and auto-opens route's edit dialog
- **Cross-navigation** — Branded pill buttons for "View in Storage" and "View in Routes" actions (blue-50/blue-700 pill style)

---

## v1.16.2 (2026-03-15)

### Added
- **Routes dialog** — "View in Storage" button for R2 routes, navigates to storage tab and auto-opens the file's edit dialog

---

## v1.16.1 (2026-03-13)

### Fixed
- **Storage dialog** — Aligned popup width to match routes dialog (`sm:max-w-xl lg:max-w-2xl`)

---

## v1.16.0 (2026-03-13)

**Route preview + standalone target links**

### Added
- **Route dialog** — R2 file preview (image thumbnail, PDF inline) at top of form
- **Route dialog** — Standalone "open target" link for all route types (redirect, proxy, R2)

### Changed
- **Route dialog** — Moved LinkPreview from inline in Target field to top of form
- **Storage dialog** — Fixed PDF preview (`<iframe>` → `<object>` with fallback)
- **Storage dialog** — Moved "open in browser" link from Object Info section to directly below preview
- **LinkPreview component** — Removed embedded link (replaced by standalone target link)

---

## v1.15.2 (2026-03-13)
**Fix storage file preview: include httpMetadata in R2 list responses**

### Fixed
- **R2 list endpoint missing `include` option**: `bucket.list()` in `src/routes/storage.ts` was not passing `include: ['httpMetadata', 'customMetadata']`, so `httpMetadata.contentType` was always undefined in list responses — causing image and PDF previews in the storage edit dialog to never render

### Added
- **Regression test**: `includes httpMetadata and customMetadata in list response` test in `test/storage.test.ts` verifies contentType is returned when listing objects

### Changed
- Total test count: 1039 → 1040

---

## v1.15.1 (2026-03-13)
**Add test infrastructure for admin dashboard**

### Added
- **Admin test suite**: Set up Vitest 4.1 with `vitest.config.ts`, test scripts, and `@/` path alias resolution
- **constants.test.ts**: 20 tests covering `getR2ObjectUrl()` (URL encoding, bucket mapping, null cases), `getPersistedPageSize()` / `persistPageSize()` (localStorage mocking, fallbacks), `R2_BUCKET_CUSTOM_DOMAINS` completeness
- **utils.test.ts**: 14 tests covering `formatBytes()` (edge cases, unit boundaries) and `cn()` (Tailwind conflict resolution, falsy values)

### Changed
- Total test count: 971 → 1039 (34 new admin tests + organic growth across packages)

---

## v1.15.0 (2026-03-13)
**Storage dashboard: file preview and "Open in Browser"**

### Added
- **File preview in storage edit dialog**: Image files (`image/*`) show inline thumbnail preview at top of dialog; PDF files (`application/pdf`) show scrollable iframe preview using browser's built-in PDF renderer
- **"Open in Browser" link**: Below Object Info section, shows the public R2 custom domain URL (e.g., `files.example.com/photo.jpg`) with ExternalLink icon — clickable to open in new tab
- **"Open in Browser" context menu item**: Added as first item in file row dropdown menu, mirroring Routes tab's "Open Target" pattern
- **R2 bucket domain mapping in frontend**: `R2_BUCKET_CUSTOM_DOMAINS` and `getR2ObjectUrl()` in `admin/src/lib/constants.ts` — maps all 8 buckets to their Cloudflare custom domains

---

## v1.14.1 (2026-03-13)
**Fix cache purge, improve toast feedback, update dependencies**

### Fixed
- **Cache purge**: Set `CLOUDFLARE_API_TOKEN` Worker secret — cache purge was returning "No cache entries to purge" because the secret was never configured after v1.14.0 deploy
- **Purge cache toast**: Distinguish "API token not configured" from "no URLs found" — shows actionable message when URLs are found but token is missing

### Changed
- **Dependencies**: wrangler 4.72.0 → 4.73.0, pnpm 10.28.2 → 10.32.1

### Documentation
- Added R2 Cache Purge setup instructions to CLAUDE.md (Worker secret + token permissions)
- Added `.dev.vars` config reference for local development

---

## v1.14.0 (2026-03-13)
**Cache Purge, Route Transfer, Storage Dialog, D1 Pagination**

Six changes. Adds global CDN cache purge, route domain transfer, unified storage edit dialog, paginated D1 backups with error isolation, and dependency updates.

### Added
- **Zone Cache Purge**: `POST /api/storage/:bucket/purge-cache/:key` — purge Cloudflare CDN cache globally via Zone Cache Purge API. Collects URLs from KV routes + R2 custom domains, groups by zone, batches of 30. New `src/utils/cache.ts` module
- **Route Domain Transfer**: `POST /api/routes/transfer` — move routes between domains preserving config and createdAt. New `transferRoute()` in `src/kv/routes.ts`
- **Routes by R2 Target**: `GET /api/routes/by-target?bucket=&target=` — find all routes serving a specific R2 object. New `findRoutesByR2Target()` function
- **Storage Edit Dialog**: Click file rows to open unified edit popup with rename, metadata editing, file replacement, associated routes view, and purge cache button
- **Route Transfer UI**: Domain dropdown in routes edit dialog to transfer routes between domains with confirmation
- **Zone IDs & R2 Custom Domains**: `CLOUDFLARE_ZONE_IDS` (8 zones) and `R2_BUCKET_CUSTOM_DOMAINS` (8 buckets) in `src/types.ts`
- **MCP tools**: `purge_cache` (storage) and `transfer_route` (route) — 20 → 22 tools (8 route + 4 analytics + 10 storage)
- **Audit actions**: `transfer` and `r2_cache_purge` added to audit action enum

### Changed
- **D1 Backup Pagination**: Paginated queries (5,000 rows/page) via ReadableStream + native CompressionStream('gzip'). Replaces loading all rows into memory
- **D1 Error Isolation**: Per-table try/catch — single table failure no longer crashes entire backup. `failedTables` tracked in manifest
- **OpenAPI schema**: 3 new endpoints, 2 new audit actions, 2 new schema definitions

### Dependencies
- oxlint 1.48 → 1.55, wrangler 4.66 → 4.72, biome 2.4.2 → 2.4.6
- @cloudflare/vitest-pool-workers 0.12.13 → 0.12.21, workers-types to latest
- eslint-plugin-oxlint 1.48 → 1.55
- admin/vite.config.ts: `__dirname` → `import.meta.dirname` (ESM compat)

### Tests
- Test count: 969 → 971 (root: 719, shared: 68, MCP: 80, slackbot: 104)

---

## v1.13.1 (2026-03-08)
**MCP: Add file_path parameter to upload_object tool**

Add direct file upload from disk to the `upload_object` MCP tool, bypassing base64 encoding through the context window.

### Added
- **file_path upload mode**: `upload_object` accepts `file_path` to read files directly from disk — faster and avoids ~33% base64 size overhead
- **MIME auto-detection**: Content type auto-detected from file extension (25 common types) when using `file_path` mode; `content_type` optional override
- **Pre-read size guard**: File size checked via `stat` before reading into memory, preventing unnecessary I/O for oversized files
- **Zod schema update**: `R2UploadInputSchema` updated with `file_path`, optional fields, and `.refine()` validators for mutual exclusivity

### Changed
- **upload_object schema**: `required` reduced from `['bucket', 'key', 'content_base64', 'content_type']` to `['bucket', 'key']` — validation moved to runtime
- **Success output**: Shows `Source: {file_path}` line when uploading from disk

### Tests
- 10 new upload test cases (file_path success, auto-detect, explicit override, pre-read size guard, file not found, directory path, unknown extension, both params, neither params, missing content_type)
- Added `vi.clearAllMocks()` in `beforeEach` for proper mock isolation
- Test count: 959 → 969 (shared: 68, MCP: 69 → 79, slackbot: 104, root: 718)

---

## v1.13.0 (2026-02-25)
**R2 Cross-Bucket Move, Audit Enhancements & Dialog UX Fixes**

R2 cross-bucket move, expanded audit action filtering, and dialog UX improvements. Extends test count from 935 to 949.

### Added
- **R2 cross-bucket move**: `POST /api/storage/:bucket/move` endpoint — move objects between writable buckets with size guard (100 MB limit) and conflict detection
- **R2 move MCP tool**: `move_object` tool in MCP server (19 → 20 tools, 8 → 9 storage tools)
- **R2 move dashboard**: Move to Bucket action in storage dropdown, MoveDialog with writable bucket selector
- **R2 replace audit**: Upload handler distinguishes `r2_replace` (overwrite existing) from `r2_upload` (new file) in audit log
- **Expanded audit filters**: All 12 audit actions filterable in dashboard — added r2_upload, r2_delete, r2_rename, r2_move, r2_replace, r2_metadata_update
- **Audit action schema expansion**: `AuditListQuerySchema.action` enum expanded from 5 to 12 values for full server-side filtering
- **Audit detail parsing**: Enhanced `parseDetails()` for migrate, r2_move, r2_replace, r2_rename, and generic bucket/key actions
- **OpenAPI schema**: Added `POST /api/storage/{bucket}/move` and `r2_move`/`r2_replace` to ActionQuery enum

### Changed
- **Dialog overflow fix**: `DialogContent` now has `max-h-[calc(100vh-4rem)]`, `overflow-y-auto`, and `[&>*]:min-w-0` to prevent content overflow and fix CSS Grid min-width issue
- **Responsive route dialogs**: Create Route and Edit Route dialogs use `sm:max-w-xl lg:max-w-2xl` for better form layout on larger screens
- **Clickable link preview**: LinkPreview URL row changed from `<div>` to `<a>` with hover feedback and external link
- **Rename endpoint clarified**: Rename endpoint description updated from "Rename/move" to "Rename within bucket" (move is now separate)

### Tests
- `test/storage.test.ts`: 8 integration tests for R2 move (success, custom key, 404, 409 conflict, read-only source/dest, same bucket, size limit)
- `mcp/src/tools/storage.test.ts`: 3 unit tests for moveObject handler
- `shared/src/tools.test.ts`: Updated storage tools count and added move_object to expected tools

---

## v1.12.3 (2026-02-20)
**Tests: Comprehensive test coverage**

11 new test files, extending total test count from 487 to 935. Covers KV layer, D1 analytics, backup system, slackbot permissions, MCP storage tools, and R2 copy size guard. Fixes CI gap where root workspace tests were not run in pipeline.

### Added
- `test/kv/schema.test.ts` — KV schema version, key parsing, metadata structure
- `test/kv/routes.test.ts` — Route CRUD with path normalisation, domain isolation, migration
- `test/db/recording.test.ts` — Analytics recording (clicks, views, audit logging)
- `test/db/queries.test.ts` — Analytics query layer (summary, clicks, views, slug stats)
- `test/backup/kv.test.ts` — KV backup creation, serialisation, NDJSON+Gzip format
- `test/backup/d1.test.ts` — D1 backup export with 30-day window
- `test/backup/retention.test.ts` — Retention policy (30-day daily, 90-day weekly)
- `test/backup/manifest.test.ts` — Backup manifest read/write
- `test/backup/scheduled.test.ts` — Scheduled backup orchestration (cron handler)
- `slackbot/test/permissions-kv.test.ts` — Slackbot KV permission CRUD
- `mcp/src/tools/storage.test.ts` — MCP storage handler tests (26 tests across 8 tools)
- R2 copy size guard tests in `test/storage.test.ts` — 7 tests covering rename/metadata 413 guard, boundary conditions, and source integrity

### Fixed
- **CI gap**: Root workspace tests (`pnpm run test`) were excluded from `pnpm run -r test` despite `.` in `pnpm-workspace.yaml`. Added explicit root test step to CI workflow and `check` script.
- `test/kv/routes.test.ts` matches this implementation: `getRoute`/`getRouteSafe`/`deleteRoute` don't call `normalizePath`; `getAllRoutesAllDomains` filters to `SUPPORTED_DOMAINS`

### Infrastructure
- `vitest.config.ts`: `R2_COPY_SIZE_LIMIT_MB: '0.001'` for size guard tests (avoids 100 MB buffers)
- `src/routes/storage.ts`: Export `getR2CopySizeLimit` for test imports
- `.github/workflows/ci-cd.yml`: Split `Test` step into `Test (root)` + `Test (packages)`

---

## v1.12.2 (2026-02-19)
**Security: Runtime env injection for admin API key**

Move `ADMIN_API_KEY` out of the Docker build process entirely. Previously baked into the Vite JS bundle as a build arg (visible in `docker history` and the GHA build cache). Now injected at container startup via `env-config.js`, keeping the key out of the image layers completely.

### Security
- **Changed**: `ADMIN_API_KEY` is no longer a Docker build arg — removed from `Dockerfile.tailscale`, `Dockerfile`, and CI `build-args`
- **Added**: `env-config.js` generated at container startup from `$ADMIN_API_KEY` env var, served by nginx with `no-store` cache headers
- **Changed**: `admin/src/env.ts` reads `window.__ENV__.ADMIN_API_KEY` at runtime, falling back to `VITE_ADMIN_API_KEY` for local dev

### Changed
- `admin/scripts/start-with-tailscale.sh` — generates `/usr/share/nginx/html/env-config.js` before nginx starts
- `admin/scripts/start.sh` (new) — equivalent startup for plain `Dockerfile`
- `admin/nginx.conf` — `location = /env-config.js` with `Cache-Control: no-store` (prevents browser caching stale keys)
- `admin/index.html` — loads `/env-config.js` before the main bundle
- `admin/docker-compose.yml` — `ADMIN_API_KEY` passed as runtime `environment` var (not build arg)
- `admin/src/env.ts` — field renamed from `VITE_ADMIN_API_KEY` to `ADMIN_API_KEY`; runtime injection takes precedence
- CI: `VITE_ADMIN_API_KEY` secret removed from `build-args` — no longer needed in the build

### Fixed
- `mcp/vitest.config.ts` (new) — prevents mcp package from inheriting root cloudflare workers pool config (fixes CI pipeline failure with vitest 4.x)

---

## v1.12.1 (2026-02-19)
**Security: Dependency upgrades and vulnerability fixes**

Bumped all safe non-breaking dependencies. Fixed 3 open Dependabot alerts via pnpm overrides for transitive vulnerabilities.

### Security
- **Fixed**: `qs` >= 6.14.2 (pnpm override) — closes DoS via arrayLimit bypass in comma parsing (CVE-2026-24612 / low)
- **Fixed**: `minimatch` >= 10.0.0 (pnpm override) — closes ReDoS via repeated wildcards (high)

### Changed
- `hono`: 4.11.8 → 4.12.0 (root + slackbot)
- `wrangler`: 4.63.0 → 4.66.0 (root + slackbot)
- `@cloudflare/workers-types`: 4.20260207.0 → 4.20260219.0
- `@cloudflare/vitest-pool-workers`: 0.8.x → 0.12.13
- `@biomejs/biome`: 2.3.15 → 2.4.2
- `oxlint`: 1.47.0 → 1.48.0
- `eslint`: 9.x → 10.0.0 (admin; compatible with eslint-plugin-react-refresh 0.5.0 + typescript-eslint 8.56.0)
- `vitest`: 3.1.0 → 3.2.4 (root + slackbot; pinned to 3.x — @cloudflare/vitest-pool-workers 0.12.x requires vitest ≤ 3.2.x)
- `tailwindcss` + `@tailwindcss/vite`: 4.1.18 → 4.2.0
- `@tanstack/react-query`: 5.90.20 → 5.90.21
- `@types/node`: 24.x → 25.3.0 (mcp, shared, admin; vitest pool workers packages stay on 3.x)
- `lucide-react`: 0.562.0 → 0.575.0
- `drizzle-kit`: 0.31.8 → 0.31.9
- `typescript-eslint`: 8.54.0 → 8.56.0
- `tailwind-merge`: 3.4.0 → 3.5.0
- Added `pnpm.onlyBuiltDependencies` for `esbuild` and `workerd`

---

## v1.12.0 (2026-02-19)
**R2 Storage Management, Route Search & Pagination**

Major feature release. Adds full R2 storage management across API, MCP, and dashboard, plus route search and pagination.

### Added
- **Route search**: Full-text search across route fields (`?search=` on GET /api/routes) — matches path, target, type, status code, bucket, and host header (case-insensitive)
- **Route pagination**: Server-side limit/offset pagination for route listing with `total`, `hasMore`, `offset` metadata
- **R2 Storage API**: 8 endpoints for bucket/object management (`/api/storage/*`) — list buckets, list/get/upload/download/delete/rename objects, update metadata
- **R2 path validation**: Strict reject approach — rejects keys with path traversal, null bytes, hidden components, Windows illegal chars (never silently sanitizes)
- **R2 copy size guard**: Rejects rename/metadata operations on objects > 100MB (configurable via `R2_COPY_SIZE_LIMIT_MB` env var)
- **R2 Storage MCP tools**: 8 new tools for AI-driven R2 management (11 → 19 total): `list_buckets`, `list_objects`, `get_object_meta`, `get_object`, `upload_object`, `delete_object`, `rename_object`, `update_object_metadata`
- **R2 Storage dashboard**: New Storage page for browsing and managing R2 files — bucket selector, folder navigation, upload/download/delete/rename, metadata editing, read-only mode for bifrost-backups
- **PaginationControls component**: Shared pagination component with localStorage page size persistence
- **Command Palette route search**: Dynamic route search results in Cmd+K with server-side search, type badges, and navigation

### Fixed
- Biome: Added `.pnpm-store` exclusion for CI compatibility
- R2 handler: Path traversal test updated for strict reject validation

---

## v1.11.9 (2026-02-18)
**CI/CD: Separate CI and CD into parallel jobs, tooling improvements**

Restructured GitHub Actions pipeline to cleanly separate CI (quality gates) from CD (deployment). Deploy now only triggers on version tags.

### Pipeline Restructure
- **Changed**: Split single job into 4 jobs: `ci`, `deploy-worker`, `build-and-push-container`, `deploy-to-vps`
- **Changed**: Deploy Worker and container build run in **parallel** after CI passes
- **Changed**: Deploy only triggers on version tags (`v*`) or manual dispatch (push to main = CI only)
- **Changed**: Docker metadata always tags `latest` (deploy only runs for releases)

### Tooling
- **Added**: Biome VCS integration (`useIgnoreFile: true`) for CI defense-in-depth
- **Added**: `scripts/upload-api-shield.mjs` for automated API Shield schema uploads
- **Added**: `scripts/**` to oxlint `ignorePatterns`
- **Changed**: Biome `lineWidth` standardised to 100
- **Fixed**: lint-staged `*.{json,md}` glob — removed `md` (biome doesn't format markdown)

### Documentation
- **Updated**: CLAUDE.md — CI/CD trigger table, versioning instructions, test count (653), Hono version
- **Updated**: README.md — tech stack versions (Hono 4.11.8, Wrangler 4.63.0, Zod 4.3.6, pnpm 10.28.2), linting stack (Oxlint + Biome), test count (653)

---

## v1.11.8 (2026-02-13)
**Tooling: Migrate to Oxlint+Biome, fix typecheck errors**

Replaced ESLint+globals with Oxlint (primary linter) and Biome (formatter). Fixed two pre-existing typecheck errors.

### Linting Migration
- **Added**: `oxlint.json` — Oxlint config with native plugins (import, promise, node, vitest, react, jsx-a11y)
- **Added**: `biome.json` — Biome 2.3.15 formatter (linter disabled, Tailwind CSS parser enabled)
- **Removed**: Root `eslint.config.js`, replaced by `oxlint.json`
- **Changed**: `admin/eslint.config.js` — rewritten as residual-only (eslint-plugin-react-refresh + eslint-plugin-oxlint)
- **Changed**: Root devDeps — removed @eslint/js, eslint, globals, typescript-eslint; added oxlint, @biomejs/biome
- **Changed**: Admin devDeps — removed @eslint/js, eslint-plugin-react-hooks, globals; added eslint-plugin-oxlint
- **Changed**: Slackbot — removed lint deps and scripts (covered by root oxlint)
- **Changed**: CI/CD — added `pnpm run format:check` step

### Typecheck Fixes
- **Fixed**: `Cannot find module '@bifrost/shared'` — added missing `@bifrost/shared: workspace:*` dependency to root package.json
- **Fixed**: `Property 'error' does not exist` in migrate route handler — aligned domain validation types with a centralised `error` pattern (renamed `providedValue` → `error` in types + validation function + all 7 call sites)

---

## v1.11.7 (2026-02-12)
**Security: Remove includeSubDomains from HSTS**

Remove `includeSubDomains` directive from Hono `secureHeaders()` HSTS configuration. The directive was causing SSL failures on non-proxied subdomains (e.g., `drive.example.com` CNAME to Google) because browsers enforced HTTPS on all subdomains, but Google's `ghs.googlehosted.com` doesn't have a valid cert for custom subdomains.

All bifrost-served domains are explicitly configured as Cloudflare Custom Domains with individual SSL certs, so `includeSubDomains` provides no additional security benefit.

- **Changed**: `secureHeaders()` → `secureHeaders({ strictTransportSecurity: 'max-age=15552000' })`
- **Added**: `test/middleware/secure-headers.test.ts` - test coverage for security headers

---

## v1.11.6 (2026-02-07)
**Security: Dependency upgrades**

Bump all safe non-breaking dependencies to resolve Dependabot alerts and stay current.

| Package | From | To | Scope |
|---------|------|----|-------|
| hono | 4.11.4/4.11.7 | 4.11.8 | root, slackbot |
| wrangler | 4.59.1 | 4.63.0 | root, slackbot |
| zod | 4.3.5 | 4.3.6 | all |
| @cloudflare/workers-types | 4.20260114.0 | 4.20260207.0 | root, slackbot |
| typescript-eslint | 8.53.0 | 8.54.0 | root, slackbot, admin |
| globals | 17.0.0 | 17.3.0 | root, admin |
| react | 19.2.3 | 19.2.4 | admin |
| react-dom | 19.2.3 | 19.2.4 | admin |
| @tanstack/react-query | 5.90.16 | 5.90.20 | admin |
| react-router-dom | 7.12.0 | 7.13.0 | admin |
| recharts | 3.6.0 | 3.7.0 | admin |
| lucide-react | 0.562.0 | 0.563.0 | admin |
| @vitejs/plugin-react | 5.1.2 | 5.1.3 | admin |
| @types/react | 19.2.8 | 19.2.13 | admin |

Closes CVE-2026-24771, CVE-2026-24473, CVE-2026-24472, CVE-2026-24398 (hono), CVE-2026-0933 (wrangler).

---

## v1.11.5 (2026-02-06)
**Refactor: Switch to Individual Radix UI Packages**

Replaced umbrella `radix-ui` package with individual `@radix-ui/*` packages.

**Changes:**
- Added `@radix-ui/react-alert-dialog@^1.1.15`
- Removed umbrella `radix-ui@^1.4.3` package (26 packages removed from dependency tree)
- Updated `alert-dialog.tsx` import to use individual package

---

## v1.11.4 (2026-02-05)
**Security: Dependabot Alert Fixes**

| Package | From | To | Severity |
|---------|------|-----|----------|
| hono | 4.11.4 | 4.11.7 | MEDIUM |
| @modelcontextprotocol/sdk | 1.25.2 | 1.26.0 | HIGH |

Closes security vulnerabilities in MCP server (cross-client data leak) and Hono (XSS, cache bypass, IP validation bypass).

---

## v1.11.3 (2026-02-05)
**Fix Duplicate Audit Log on Route Migration**

Fixed duplicate audit entries when migrating routes via Edit dialog. Only "migrate" entry is now recorded.

---

## v1.11.2 (2026-02-05)
**AuditAction Schema Single Source of Truth**

Moved `AuditActionSchema` and `AuditLogSchema` to `@bifrost/shared` package to prevent schema drift between backend and frontend.

---

## v1.11.1 (2026-02-05)
**Path Editing in Edit Dialog**

UX improvement: Path field now editable directly in Edit Route dialog with migration confirmation AlertDialog.

---

## v1.11.0 (2026-02-05)
**Route Migration Feature**

Migrate routes to new paths while preserving configuration, creation date, and audit trail.

**New Features:**
- Admin API endpoint (`POST /api/routes/migrate`)
- Admin dashboard UI with migration confirmation
- MCP tool (`migrate_route`)
- New 'migrate' audit action type

---

## v1.10.1 (2026-02-05)
**Command Palette with Cmd+K**

Global Cmd+K (Mac) / Ctrl+K (Windows) command palette for quick navigation and actions.

---

## v1.10.0 (2026-02-05)
**Link Preview & OG Parser**

**New Features:**
- Open Graph Parser API (`GET /api/metadata/og?url=`) with SSRF protection
- Link Preview Component for redirect/proxy targets
- Keyboard Shortcuts Hook and Kbd Component
- CORS centralization

---

## v1.9.7 (2026-02-04)
**Code Quality Improvements & Bug Fixes**

- R2 streaming: `body.tee()` instead of `arrayBuffer()`
- Proxy URL construction: `URL` constructor instead of string concatenation
- Path normalization on KV write
- Backup health endpoint always returns HTTP 200
- CI/CD recursive coverage across monorepo

---

## v1.9.6 (2026-02-04)
**Node 24 & ES2024 Upgrade**

Upgraded TypeScript target from ES2022 to ES2024 across all sub-packages.

---

## v1.9.5 (2026-02-03)
**CI/CD Pipeline Enhancement**

Unified CI/CD pipeline with Worker auto-deployment and Dashboard container auto-deployment via Tailscale.

---

## v1.9.4 (2026-02-02)
**Health Endpoint Version from Environment**

Health endpoint returns version from `VERSION` environment variable in wrangler.toml.

---

## v1.9.0 (2026-01-29)
**Multi-R2 Bucket Support**

R2 routes can serve from 8 buckets: files (default), assets, and 6 additional buckets.

---

## v1.8.0 (2026-01-26)
**Host Header Override for Proxy Routes**

New `hostHeader` option for proxy routes to override HTTP Host header sent to origin.

---

## v1.7.0 (2026-01-23)
**API Shield Schema Validation**

OpenAPI 3.0.3 schema validation at the Cloudflare edge. Block mode active.

---

## v1.6.0 (2026-01-23)
**R2 Backup Health Check System**

New `/api/backups/health` endpoint and dashboard widget for backup monitoring.

---

## v1.5.0 (2026-01-23)
**Force Download Option for R2 Routes**

New `forceDownload` toggle for explicit Content-Disposition control.

---

## v1.4.0 (2026-01-23)
**Preserve Path Feature for Wildcard Redirects**

New `preservePath` toggle for redirect routes to preserve URL path when redirecting.

---

## v1.3.0 (2026-01-16)
**R2 Backup System**

Daily automated backups to R2 with KV routes and D1 analytics (NDJSON + gzip). 30-day retention.

---

## v1.2.0 (2026-01-15)
**Unified KV Architecture**

Migrated from 8 per-domain KV namespaces to single unified `bifrost-routes` namespace with domain-prefixed keys.

---

## v1.0.0 (2026-01-14)
**Bifrost: Complete Rename & Stable Release**

Project renamed from `cloudflare-edge-router` to `bifrost`. All packages, workers, and databases renamed.

---

## v0.9.0 (2026-01-14)
**MCP Server, Slackbot & Monorepo Structure**

- MCP Server for AI-powered route management
- Slackbot for Slack-based route management
- Monorepo migration with pnpm workspaces

---

## v0.8.0 (2026-01-13)
**D1 Analytics & Admin API Security**

D1 analytics database for link clicks and page views. Admin API domain restriction.

---

## v0.7.0 (2026-01-11)
**Security Hardening & KV Key Format Migration**

Security fixes for CORS, auth ordering, and rate limiting. KV key format migration.

---

## v0.6.0 (2026-01-10)
**Multi-Domain Support**

Added `example.com` (151 routes) and `secondary.example.net` (4 routes) domain support.

---

## v0.5.0 (2026-01-09)
**Initial Multi-Domain Routing**

Initial multi-domain routing infrastructure with `links.example.com` as primary domain.
