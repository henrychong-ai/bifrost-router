# Check a backup, and bring links back from it

A backup that nobody has opened is a hope. This page is for somebody who has never done it:
how to see that a backup can be read, that its links work, and how to put links and QR codes
that are gone back into the store.

| You want to | Do |
|---|---|
| Know whether a backup is any good | Steps 1 to 3. They run on your computer and change nothing in your deployment |
| Correct one link, or bring back a few | Steps 1 and 2, then [by hand on the dashboard](#one-link-or-a-few-by-hand) |
| Bring back many links or QR codes, or all of them | Steps 1 to 4. **[Rehearse step 4 first](#rehearse-it-first)**, on your development or a scratch store, before you need it |
| Bring back files, the database, settings, or secrets | [Not from this backup](#what-it-does-not-bring-back) |

## What a backup holds

Every night (20:00 UTC) the Worker stores two files in the bucket `bifrost-backups`,
under `daily/YYYYMMDD/`: `kv-routes.ndjson.gz` with the routes and QR codes, one record a
line, and `manifest.json`, which describes it.

- **It can leave a record out:** one that is not JSON or is nested too deep to be written
  again, one that is longer than 1 MiB as a line, and one with a number too large to keep
  (`1e999`). The manifest counts them, the backup health says so, and the log of the run
  names each by its key. Only a write past Bifrost can make the last kind, and such a link
  can work: write the number smaller, else the link is missing from every backup.
- **The first backup of a day stays** (since v1.62.0). Bifrost only adds backups. A run that
  is repeated reads the archive that is there and adds the manifest if that is missing; it
  replaces nothing. A run that is started before its backup is due (more than 5 minutes
  before 20:00 UTC) stores nothing, on your own computer too.
- **Not in it:** the files of your storage buckets, and the database (visits, audit
  log, feedback). Cloudflare can take the database back to any minute of the last 30
  days, or 7 on the free plan (D1 Time Travel).
- **It is confidential.** It holds the target of each link, the Wi-Fi passwords and
  contact cards of QR codes, and what you have deleted since. A download through Bifrost
  leaves a row in the audit log (`r2_download`). It names a person only when the caller
  says who it is, as the dashboard's Tailscale image does; else it says `api-key`.

## How long backups are kept

**Until you delete them.** Nothing in Bifrost removes one, so what you delete today, a
link or a QR code with its Wi-Fi password, stays in every backup made before. To limit
that, set a lifecycle rule on the bucket:

```bash
wrangler r2 bucket lifecycle add bifrost-backups expire-backups daily/ --expire-days 90
wrangler r2 bucket lifecycle list bifrost-backups
```

⚠️ Cloudflare then deletes every backup older than that, those you have now too, for
good, usually within a day. Download first what you want to keep. Choose more days than it takes
you to notice a mistake: a link that somebody deleted by accident is only in the backups
from before. Less than ten is too little, because the backup health reads the last eight
backups.

**The backup health stays right.** It looks at the newest backup and at the seven stored
before it, however old they are. A day that the rule removed is not among them, if the rule
keeps ten days or more and a backup was stored every day. After an interruption an old day can
be among them while the rule removes it, and is then named for a day when one of its two
files is gone first. If no backup runs for longer than the rule keeps them, none is left: the
health is critical, as it was from 26 hours after the last one on. Once a new backup has run,
it is the only one, and the days without one are no longer named. ⚠️ Nothing here checks that the rule is there, or that it
works, **and nothing notices when older backups were deleted,** by hand or by a rule with too
few days: with only the newest one left the health has no complaint. Look at the oldest
folder in the bucket now and then.

**One look reads the content of the newest backup and of at most two earlier ones** that it
does not know yet. Until the others are read, after an upgrade for one, the answer does not say
so: a damaged one among them shows only after a few looks.

### Optional: a lock, so that nobody changes a backup

Bifrost replaces and deletes no backup, but a mistake in Cloudflare's dashboard, or a
program with a key for the bucket, still can. A bucket lock refuses that until a backup is
old enough:

```bash
wrangler r2 bucket lock add bifrost-backups keep-backups daily/ --retention-days 90
wrangler r2 bucket lock list bifrost-backups
```

- **Never make the lock longer than the lifecycle rule.** Cloudflare goes by the lock, so
  the rule would remove nothing before the lock ends.
- ⚠️ **The lock keeps what you delete, too:** deleted links, and the Wi-Fi passwords of
  deleted QR codes, stay in the backups until it ends. Change a password that must no
  longer work. To take such a backup out all the same, lift the lock, delete both files of
  each day in question, and set the lock again.
- **To lift it:** `wrangler r2 bucket lock remove bifrost-backups --name keep-backups`.
  Whoever may change the settings of the bucket can do that, so it guards against mistakes,
  not against an administrator. Until it is back, nothing is protected.
- **It covers the backups you have now** as well, each from the day it was stored.
- **An older Bifrost (before v1.62.0) cannot repeat a run under the lock,** because it
  replaces the files of the day: the run fails and the first files stay. Without the lock it
  replaces them.

## 1. Download both files of one day

⚠️ **Not into your checkout.** The files hold Wi-Fi passwords and the targets of all
links, and a folder in the checkout is soon committed. Take a folder outside it that
only you can read, and delete it when you are done.

On the Storage page choose the bucket `bifrost-backups` and open the folder of the day.
Or with Wrangler, from the checkout:

```bash
BACKUP=$(mktemp -d ~/bifrost-backup-20261005-XXXXXX) &&
  pnpm exec wrangler r2 object get bifrost-backups/daily/20261005/kv-routes.ndjson.gz --remote --file "$BACKUP/kv-routes.ndjson.gz" &&
  pnpm exec wrangler r2 object get bifrost-backups/daily/20261005/manifest.json --remote --file "$BACKUP/manifest.json" &&
  echo "Both files are in $BACKUP"
```

Each download goes into a new, empty folder, and the commands stop at the first error, so one
that fails cannot empty a copy you have. Without the last line the download is not complete.

Keep the names of the files. A read with Wrangler leaves no row in the audit log.
`.gitignore` names the archive, the unpacked records and folders like `backup-…/`, for
the day somebody forgets.

## 2. Check it

In your checkout, after `pnpm install`. This command needs no build; the next one,
`backup:try`, needs `pnpm -C shared build` first:

```bash
pnpm run backup:drill "$BACKUP"
```

It runs the same scan as the health check (one whole gzip file, its checksum, no
repeated key, the exact number of records) and unpacks the records into a new private
folder. It prints one line, for example:

```json
{"date":"20261005","records":120,"countSource":"manifest","manifest":{"skipped":{"notJson":0,"overLineLimit":0,"largeNumber":0},"sha256Matches":true},"destination":"/tmp/bifrost-restore-AbC123"}
```

- `records` is counted in the archive. `skipped` is what the manifest says: the records that
  the backup had to leave out that night, or `null` for a kind that it does not name.
- `sha256Matches` is `true` when the manifest names the checksum of this archive: then the
  archive has exactly the bytes that the manifest describes. It is `null` when the manifest
  names none, as those from before v1.62.0. **Neither that nor an equal count proves that
  both files are of one run:** the archive keeps the id of its run beside it in Cloudflare
  only (`runId` in its custom metadata), and the manifest has it as `kv.runId`. Compare the
  two if it matters.
- **`The two files do not belong together`** (exit code 2): one of them was not stored by the
  same run, and nothing was unpacked. The archive can still be good. Compare the times at
  which both were stored, and the checksum R2 names for the archive with that of your copy.
  If the archive is the right one, move `manifest.json` out of the folder and give the
  archive's own count, as in the next point.
- **Without a good manifest,** or after `Backup record count does not match`: the archive has
  its own count. Open the file in Cloudflare's dashboard, look for `routeCount` in its custom
  metadata, and give it: `--route-count 120`. No valid manifest is needed then. A manifest
  that names another count still stops it: move `manifest.json` out of the folder first.
- **Any other failure says nothing about the backup yet.** Look at your side first: are
  both files there, under their own names, of the same day, and as large as in the bucket?
  Can the temporary folder be written, and is the disk not full? Download both again. If
  a complete download fails again on a computer where another day passes, this backup
  cannot be used.

⚠️ The unpacked records are plain text. The command prints the line that deletes them.
After a run that you interrupted, look for `bifrost-restore-*` in your temporary folder.

## 3. Try it

```bash
pnpm run backup:try /tmp/bifrost-restore-AbC123
```

It loads the records into a store on your computer, starts the Worker of your checkout
there, and asks it for one redirect and one QR code:

```json
{"records":120,"redirect":"works","qr":"works"}
```

`none to try` means that the backup has no redirect, or no QR code, that one request can
judge: a wildcard route and a route that is switched off are passed over. The command
fails when one of the two does not work, or when there was nothing to try.

It cannot reach your deployment. It takes no option, is given no account or token, stops
when a variable that begins with `CLOUDFLARE_` or `CF_` is set, and refuses every request
of the Worker to the network. Step 4 sets such a variable, so do this one before it.

**It does not prove** that every record serves, that the file behind a file route still
exists, or that a site behind a proxy route answers.

## 4. Bring missing links back

`pnpm run backup:restore` has two commands. `plan` reads the store, changes nothing, and
writes a list for you to read. `write` then adds what is on that list.

⚠️ **It was rehearsed with two records only. Nobody has used it for many records yet,** and nobody has seen it when Cloudflare answers that there are
too many requests (HTTP 429), or with a store of more than 1,000 keys. Your own rehearsal is
what tells you that it works with your account and your settings.

**It only adds links and QR codes that are missing. It never deletes one, and it writes
nothing where it sees that something is. No option changes that.** So:

- **A link that is there and wrong stays wrong.** The tool names it; you correct it on the
  dashboard.
- **There is no undo.** A link that should not have come back is deleted on the dashboard
  ([below](#when-a-wrong-link-came-back)).
- **A link comes back also when somebody deleted it on purpose.** The tool cannot tell a loss
  from a deletion. That is why you read its list.
- **It works while Bifrost is down,** because it talks to Cloudflare itself.

⚠️ **Nobody may make or edit links or QR codes before the plan, during it all, and for ten minutes after
the last command:** not on the dashboard, through an MCP client, or by a script. Cloudflare's
KV cannot write "only if nothing is there". The tool looks at each address directly before it
writes, but a change can take 60 seconds or more to show, and a write that got no answer can
still arrive later. Whoever edits meanwhile can lose that edit.

### Rehearse it first

Do this once now, not on the day you need it. It uses a store that nobody visits, and a
backup with one invented link and one invented QR code. **Never rehearse with a real backup:**
its Wi-Fi passwords would then be in that store too. The tool refuses one for development.

1. **Take a store.** If you have a development environment, its store is in `wrangler.toml`
   under `[[env.dev.kv_namespaces]]`, and you are done. Otherwise make a scratch store:

   ```bash
   pnpm exec wrangler kv namespace create bifrost-scratch
   ```

   Then put the ID that it prints into `wrangler.toml`, as the `id` of `ROUTES` under
   `[env.dev]`. The template has that part already. If your copy has no `[env.dev]`, this is all
   that the tool needs, at the end of the file. You need to deploy nothing:

```toml
[env.dev.vars]
ENVIRONMENT = "development"

[[env.dev.kv_namespaces]]
binding = "ROUTES"
id = "<the ID>"
```

2. **Make the backup.** Put one of your own domains, as in `SUPPORTED_DOMAINS`, in place of
   `links.example.com`. This prints the folder with the two files. The day, 1 January 2000,
   is invented too:

```bash
node --input-type=module <<'EOF'
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const [date, host, now] = ['20000101', 'links.example.com', Date.now()];
const times = { createdAt: now, updatedAt: now };
const target = 'https://example.com/';
const link = { path: '/restore-rehearsal', type: 'redirect', target, statusCode: 302, ...times };
const code = { id: 'restore-rehearsal', domain: host, type: 'text', createdBy: 'rehearsal' };
const records = [
  { key: `${host}:/restore-rehearsal`, value: link },
  {
    key: `qr:${host}:restore-rehearsal`,
    value: { ...code, payload: { text: 'Rehearsal' }, design: {}, ...times },
  },
];
const archive = gzipSync(records.map(record => JSON.stringify(record)).join('\n'));
const kv = {
  domains: [host],
  totalRoutes: records.length,
  file: `daily/${date}/kv-routes.ndjson.gz`,
  skippedNotJson: 0,
  skippedOverLineLimit: 0,
  skippedLargeNumber: 0,
  // The tool knows the rehearsal by this name
  runId: 'rehearsal',
  sha256: createHash('sha256').update(archive).digest('hex'),
};
const folder = mkdtempSync(`${process.env.HOME}/bifrost-rehearsal-`);
writeFileSync(`${folder}/kv-routes.ndjson.gz`, archive);
const manifest = { version: '2.0.0', timestamp: now, date, kv };
writeFileSync(`${folder}/manifest.json`, JSON.stringify(manifest));
console.log(folder);
EOF
```

3. **Do steps 2 and 3 of this page with that folder** (`BACKUP=<the folder>`), then everything below, with
   `development` in place of `production`, twice in the command. The plan has to name the two
   records under TO ADD, and all else in that store under ONLY IN THE STORE.
4. **After `write`, make another plan** from the same folder. It has to say
   `The same in both: 2` and `To add: 0`.
5. **Clean up** as [below](#check-and-clean-up). Delete the two records: on the dashboard of
   your development, or in Cloudflare's dashboard → Storage & databases → KV → the store. A
   scratch store goes as a whole. Then put `wrangler.toml` back as it was.

### Prepare

1. **Stop all editing,** and say when it is over. Then wait two minutes.
2. **Use the checkout that your deployment comes from,** up to date, with your own domains and
   store IDs in it: `pnpm install`, then `pnpm -C shared build`. The tool takes the store
   from `wrangler.toml` (the binding `ROUTES`, at the top level for production and under
   `[env.dev]` for development), and only adds links on a domain in `SUPPORTED_DOMAINS`.
3. **Find out what your store is called.** In Cloudflare's dashboard → Storage & databases →
   KV, open the store in which you see your links, and note its title. The tool asks for it
   with `--store`, and stops when Cloudflare calls the store with the ID in `wrangler.toml` by
   another title. ⚠️ Do not look the title up by that ID: then a wrong ID gives you the wrong
   title too, and nothing notices.
4. **Make a token for this occasion:** Cloudflare's dashboard → Manage account → Account API
   tokens → Create token, with the one permission **Workers KV Storage: Edit** and tomorrow as
   its end. ⚠️ It opens **every** KV store of the account until you delete it. Nobody has tried
   the tool with a token of this one permission yet: the rehearsal tells you.
5. **Give the token and your account to this one terminal.** `read` asks for the token and
   shows nothing as you paste it, so it is neither on the screen nor in the shell's history.
   Never type a token into a command:

   ```bash
   read -rs BIFROST_RESTORE_TOKEN && export BIFROST_RESTORE_TOKEN
   export CLOUDFLARE_ACCOUNT_ID=<your account ID>
   ```

   A password manager can do it too. With 1Password, for example, put
   `op run --env-file=<a file with references> --` before the command.

### Make the plan

With the folder from step 1, not the one that the drill made, because the tool checks both
files again:

```bash
pnpm run backup:restore plan "$BACKUP" production --store "<title of the store>" --made-by production
```

⚠️ `--made-by` says which environment the backup is from. The files do not say it, and the tool
believes you: for production take them only from the bucket that production's `BACKUP_BUCKET`
names in `wrangler.toml`.

It takes one to two minutes, because it reads the list of the store twice, a minute apart. The
second list shows a link that came or went, but **not one whose target was changed**. You see
something like this (invented numbers):

```text
Read 398 records. The list is read again after a minute.
Backup of 20261005: 403 records, as its manifest says
Left out of the archive that night, and not brought back by this tool: 2 not JSON
Made by: production, as you say
SHA-256 of the archive: 3f1c…
Store of production, called "your title": 398 records now
To add: 8
The same in both: 384
Different, left as they are: 8
In the backup and never written: 3
Only in the store, left as they are: 6
Nothing is written yet. Read this first: …/bifrost-restore/20261006T101112Z-production-x1Y2z3/review.txt
```

Each record is counted once: the first four numbers after the store add up to the backup
(8 + 384 + 8 + 3 = 403), and the same, different, and only in the store add up to the store.
What the archive left out that night is in none of them. **If a number surprises you, stop
here.** When it stops by itself: [what it says](#what-the-restore-tool-says).

### Read `review.txt`

Open the file that the plan names, in an editor. It is plain text with link targets and
people's contact data: keep it on your computer, and never paste it anywhere.

- **TO ADD** is what `write` would add. Read all of it. Each record has its address between
  quotation marks, where it leads with the real host first, and after `also:` every other
  field that is set. Wi-Fi passwords and identities of QR codes are not shown.
  - **Was it deleted on purpose?** Compare the addresses with [the audit
    log](#which-links-were-deleted-on-purpose). A file that was taken off the web by deleting
    its link is public again once the link is back. An address that stands here with
    `\u{…}` has the character itself in the audit log, where you may not see it.
  - **`SWITCHED OFF`:** it comes back switched off. A wildcard link above it then answers at
    its address, if there is one.
  - **`ATTENTION: Bifrost would not take this as a new one today: …`:** the record works, and
    a rule that came later refuses to make one like it. It comes back; read the words of the
    rule.
  - **`ATTENTION: its record names another address …`:** somebody wrote it past Bifrost. It
    works at the address that stands above, as before. Pictures of its QR codes lead there too,
    from v1.63.0 on: deploy that version before you bring such a link back.
  - **`ATTENTION: its address has characters that cannot be seen, or could mislead …`:** some
    emoji and accents are written with them, and so are scripts such as Thai and Hindi. Then
    all is well. Otherwise somebody may have wanted to mislead.
  - **`ATTENTION: Bifrost answers this exact address itself …`:** such as `/health`. A link there
    opens only under another spelling, such as `/health/`, as before.
  - **`while its link is there …`:** a QR code that is linked to a link. A new picture of it
    leads to the short address, and to the address that stands first once the link is gone.
- **DIFFERENT:** each field that is not the same, with both values. If the one in the store is
  wrong, correct it on the dashboard afterwards.
  - **`ENDS BY ITSELF at …`:** Cloudflare removes this record at that time. Bifrost gives
    nothing an end, so somebody did it past Bifrost. To keep it, change something small in it
    on the dashboard and save.
- **IN THE BACKUP AND NEVER WRITTEN:** each with its reason. Bifrost cannot read it, does not
  serve its domain, stores no address in this form today (a capital letter, a slash at the
  end), or would not open it (the words of the rule are there), such as a file whose name it
  does not serve. `Bifrost cannot read it` also stands at a link that opens, but whose record
  has a `domain` that is no text: the dashboard's search stops at such a record. If you need
  one of these links, make it on the dashboard.
- **ONLY IN THE STORE:** made since that night, or left out of the archive. They stay.
  `backup:verified-archive` is a note of the backup health, no link.

⚠️ **Look for a wildcard link above each address that does not come back:** one that is never
written, that you leave out, or that the archive left out. When `/docs/old` stays away and
`/docs/*` is under TO ADD, the wildcard answers for `/docs/old` as soon as it is back, and
leads its visitors somewhere else. Leave the wildcard out, make `/docs/old` when the run is
over, and then bring the wildcard back with a new plan.

### Write

Within two hours after the plan **started**, with the folder of the plan. Keep the computer
awake while it runs (on a Mac, put `caffeinate -is` before the command):

```bash
pnpm run backup:restore write <folder of the plan> production --yes
```

To leave records out, name their numbers under TO ADD, with commas and without spaces:
`--except 3,7`. It adds about 80 records a minute, wildcard links last. Then it waits 65
seconds and reads all of them back, up to four times.

- **`Complete for this plan`** (exit code 0): every record of the plan is there, as in the
  backup. It says nothing of what `review.txt` calls different or never written.
- **`NOT complete`** (exit code 1 or 2): the lines above it name the records by their numbers
  in `review.txt`: [what they mean](#what-the-restore-tool-says).

**To stop it,** press Ctrl-C at any moment. **To go on,** wait ten minutes, then make a new
plan and write that. A plan is used up as soon as `write` starts to add its records, and the
new one holds only what is still missing.
That includes what you left out, under another number: read it again.

⚠️ Never run a folder that somebody else gave you: its checksum lies beside it and guards
against accidents only.

### Check and clean up

1. Wait ten minutes. Then open some of the restored links and look at the dashboard.
2. Correct on the dashboard what `review.txt` calls different and wrong.
3. Say that editing is allowed again.
4. Delete the folders of this run, each by its name: that of each plan in `~/bifrost-restore`,
   the backup that you downloaded, and the drill's. They hold everything in plain text. Copies
   in the backups of your computer stay there.
5. Delete the token at Cloudflare, and forget it in the terminal:
   `unset BIFROST_RESTORE_TOKEN CLOUDFLARE_ACCOUNT_ID`.

### When a wrong link came back

Delete it on the dashboard. If that does not run: Cloudflare's dashboard → Storage & databases →
KV → your store, look for the key as `review.txt` names it, without the quotation marks, and
delete that one entry. If it is shown with a `\u{…}`, take the real key from `plan.json` in the
same folder. The next plan from the same backup names it again: leave it out with `--except`.

### If the token leaks

Delete it at Cloudflare first. Whoever had it could read and change every KV store of the
account. Make a new plan from the last good backup, with a new token: DIFFERENT and ONLY IN THE
STORE name what is not as it was that night. Take as known what was readable, as in
[After a leak](secrets.md#after-a-leak).

### Which links were deleted on purpose

The Audit page shows it: the actions `delete`, `qr_delete`, `migrate` and `transfer` since that
night. Or ask the database, in Cloudflare's dashboard → D1 → your database → Console. Begin one
hour before the time of the backup, in UTC, because links are read before the manifest is
written. `address` is the one that went, also for a link that was moved:

```sql
SELECT datetime(created_at, 'unixepoch') AS at, action, actor_login,
  lower(CASE action
    WHEN 'migrate' THEN domain || ':/' || trim(json_extract(details, '$.oldPath'), '/')
    WHEN 'transfer' THEN json_extract(details, '$.fromDomain') || ':/' || trim(path, '/')
    WHEN 'qr_delete' THEN 'qr:' || domain || ':' || substr(path, 5)
    ELSE domain || ':/' || trim(path, '/')
  END) AS address,
  json_extract(details, '$.incomplete') AS incomplete
FROM audit_logs
WHERE created_at >= unixepoch('2026-10-05 19:00:00')
  AND action IN ('delete', 'qr_delete', 'migrate', 'transfer')
ORDER BY address;
```

- **A word under `incomplete`:** the move stopped half-way, and the old address may still have
  its link. Such a row does not show that somebody wanted it gone.
- **Compare by hand a row with a `%`, a `?`, a `#`, two slashes in a row, or a capital letter
  other than A to Z:** Bifrost stores the address in another form than the row has it.
- **A missing row proves nothing.** Bifrost carries out a deletion also when it cannot write
  the row.

### What the restore tool says

The last line of the tool says why it stopped. Below it pnpm prints a line of its own
(`[ELIFECYCLE] Command failed …`). A stop of `plan` never wrote anything.

| Text | Meaning |
|---|---|
| `Cannot find module … shared/dist/index.js` | `shared` is not built. Run `pnpm -C shared build` |
| `Usage: …` | A word is missing, stands twice, or is unknown, or the token or the account is not set in this terminal |
| `wrangler.toml has no ID of a KV store for the binding ROUTES …` | The ID is missing, is still the text of the template, or stands under a binding with another name. The Worker reads its links from `ROUTES`, so the name has to be this |
| `wrangler.toml has no [env.dev] …`, `wrangler.toml does not say ENVIRONMENT = …` | The file is laid out in another way than the template's. Production is the top level, development is `[env.dev]`, and each says its name in its `ENVIRONMENT` |
| `wrangler.toml has an [env.production] …` | The tool takes the top level for production. If `[env.production]` is what you deploy, this tool cannot restore to it |
| `wrangler.toml gives development the link store of another environment too` | A rehearsal would write there. Give development a store of its own |
| `Wrangler cannot read wrangler.toml …` | Something in the file is wrong. The command in the message says what |
| `CLOUDFLARE_ACCOUNT_ID is not …` | It is no account ID (32 digits and letters from a to f), or another one than `CF_ACCOUNT_ID` or `account_id` in `wrangler.toml` |
| `The store with the ID in wrangler.toml has another title …` | The ID, the account, or the title that you gave is wrong. Find out which before you go on. Do not just try the other title |
| `Cloudflare answered about another store …`, `… does not say that this store takes encoded keys` | Cloudflare answers in another way than this tool knows. Do not go on |
| `The backup folder has no file …` | One of the two files is missing or has another name. **Or your browser unpacked the archive,** and there is a `kv-routes.ndjson` without `.gz`: download it again without opening it |
| `manifest.json is not a manifest of a Bifrost backup` | It is damaged. Take another night: the tool takes none without a good manifest. The drill can still unpack such an archive (step 2), for a repair by hand |
| `The two files do not belong together …`, `Backup …` | As for the drill, in step 2. No option helps here |
| `NOT CHECKED: its manifest has no checksum` | The backup is from a Bifrost before v1.62.0. If you know where the file comes from, add `--without-checksum` |
| `Whose backup is it? …`, `The backup was made by …` | `--made-by` is missing, or names the other environment. A backup only goes back to the one that made it |
| `This is the backup of the rehearsal …`, `Development takes only the backup of the rehearsal …` | See [Rehearse it first](#rehearse-it-first) |
| `The store changed while it was read` | Somebody is still editing, or the backup health wrote its note just then. Make the plan again |
| `The list of the store does not prove to be complete`, `Cloudflare did not say what is under each key` | An answer was cut short, or has a form that the tool does not know. Try once more. If it comes again, do not go on |
| `Cloudflare refused a request (HTTP 401)` or `403` | The token is wrong, has ended, or lacks the permission. With 404 the store is not in this account |
| `Cloudflare refused a request (HTTP 413)` | Records that are read together, at most 100, are more than 25 MB. Bifrost stores none that large: look in the store for what else is in it. The tool cannot read such a store |
| `Cloudflare takes no request for … minutes …` | Too many requests. Wait that long, then make a new plan |
| `Cloudflare gave no usable answer 4 times` | The network or Cloudflare. Wait, then make a new plan. **On the free Workers plan it can be the limit of the day** (1,000 writes and 100,000 reads for the whole account): then nothing helps before 00:00 UTC, whatever number of minutes the tool names, and more than 1,000 links take more than one day |
| `The plan is older than 2 hours …`, `… was used already`, `… was changed`, `… by another version of this tool`, `… something in it that may not be written`, `… no time, or one that has yet to come` | Make a new plan. With `at record …` a part was sent already: wait ten minutes first |
| `The plan is for another store or another account` | The environment in the command, or `wrangler.toml`, is not the one of the plan |
| `This plan is in use by another run` | It was started twice. Look at the other terminal |
| `Left alone, because something else is there now` | Somebody made something at that address since the plan. It was not touched |
| `Not confirmed, because it is not there or was changed` | Cloudflare is slow to show it, or somebody changed it. Wait ten minutes and make a new plan. **`Of these, sent without an answer`:** that write can still arrive, so look at the address then |
| `NOT complete, and none of them is confirmed` | It stopped in the middle. The lines above say what became of each record. Wait ten minutes, then make a new plan. A record that is refused again: leave it out with `--except` |
| `The plan would be in the repository` | Your home folder lies inside the checkout, where the plan would soon be committed |
| `The restore tool stopped` | Something else, for example a file that cannot be read, or a full disk |

### How it is built

- **What is written** is the key and the value as `JSON.stringify` makes it, as the Worker
  stores its own.
- **What is refused** is asked of the functions that the Worker uses: the form of an address
  (`normalizeRoutePath`, `NewRoutePathSchema`, `QR_ID_REGEX`), and what it would not open
  (`redirectTargetError`, `validateProxyTarget`, a bucket that is not in `R2_BUCKETS`). The
  rules of previews and galleries, and two of QR codes (a reserved id, a link on another
  domain), only give an `ATTENTION`. **Not asked:** the limits of length, what a QR code may
  hold today, whether a target has a key in it or names the dashboard's own host, whether the
  gallery is full, and whether a file is there.
- **`review.txt` shows no character that you would not see:** each is written as `\u{…}`. So no
  record can forge a line. Letters that look alike are not marked, and Hebrew and Arabic ones
  can change the order in which the rest of their line appears.
- **A list is complete** only when its last page says so, each page has as many names as it
  says, no name comes twice, and a second list a minute later has the same names.
- **A write without an answer** is looked at again, and sent again if nothing is there, four
  times in all. Directly before each write the tool looks at the age of the plan (2 hours) and
  of its look at the address (10 seconds), with two clocks, because a computer can sleep.
  A clock that was set back between `plan` and `write` is not noticed: the plan then seems
  younger than it is.
- **`scripts/backup-write-back.test.mjs`** runs it against a KV that answers late, loses
  answers, fails, or has a second writer, and stops it at every request.

## When a run or the backup health complains

Nothing is replaced in any of these cases, and no backup of another day is touched. **Never
delete an archive because its manifest is missing or wrong:** it can be used without one.

| What it says | What to do |
|---|---|
| `The manifest already stored for this night does not go with its archive: nothing was replaced`, or in the health `The two files of the backup do not belong together, …` | The two files were stored by different runs. A Bifrost before v1.62.0 can have left them so. Check the archive with the drill and `--route-count` |
| `The archive already stored for this night does not verify: nothing was replaced` | The line before it in the log says why: it is damaged. Without such a line it names no count, or another night, or less than a run writes: check it with the drill and `--route-count`. Else use the day before |
| `The archive of this night was stored before it was due: nothing was replaced` | Somebody else, or a run by hand on an older Bifrost, stored it. Rely on the day before |
| `The backup of this night is not due yet: nothing was stored` | Start the run after the time the backup is due (20:00 UTC, or your own hour), or at most 5 minutes before |
| `Daily backup for … is incomplete` | That run was cut short. If its archive is there, the drill can check it with `--route-count`. Or it is an old day of which your lifecycle rule has removed one file: then nothing is wrong |
| `Daily backup for … is unusable` | One of the first three cases, for an earlier day. Or an old day of which your lifecycle rule has removed the archive first. Or a backup from before v1.37.2 with a record of more than 1 MiB |
| `The latest backup holds … records, and that of … …` | It holds less than half of an earlier one. Look whether links were lost, before the older backups are removed |
| `There is an unexpected folder for …, a day to come` | A file in it with the name of a backup file would block the backup of that night. Remove that file only when its day is later than tomorrow (UTC), or it was not stored at the time your backup runs: else it can be the backup itself. Under a bucket lock: lift the lock, delete only that file, and set the lock again. Then change the key it was written with |

An earlier day stays in the list until seven later backups are stored. That is no new fault
each time.

**After you moved the hour of the backup** to an earlier one, look once whether the first night
at the new hour was stored. No backup is due on the day of the move if the new hour had passed,
so a first night that never ran can go unreported. And when an older Bifrost ran in between,
or you moved the hour in the week before you upgraded to v1.62.0, one day can be named as
missing although no backup was due. The Slack alert, if you use it, does not know the old hour: it
can name the day of the move as missing until seven later backups are stored. Let one night be stored under the new hour before you move
it again: else the health can call the last backup too old.

**What this cannot notice.** Since v1.62.0 a run writes the number of records it left out for
a large number (`skippedLargeNumber`) into both files. If one of the two names it, both must
name everything a run writes, the checksum too, and all of it must be equal. If neither names
it, the two files count as those of an older version, and only what both name is compared. So
files that leave the number out, stored by an older Bifrost or by somebody who can write to
the bucket, are held to the milder rule, whatever their date. And nobody who can write to the
bucket is kept from storing two files that fit each other. The lock does not change that: it
protects what is there. An archive of an older Bifrost does not say when it was due, so it is
called early only when it is from before its day, and never late.

## One link, or a few, by hand

Find its line in the drill's `kv-records.ndjson` (`links.example.com:/promo`, or
`qr:links.example.com:<id>`) and create it again on the dashboard or through the API. That needs
no token of Cloudflare, and leaves a row in the audit log. The write rules of today apply.

## What it does not bring back

- **Files.** No storage bucket is in the backup. A restored link to a file that is gone answers
  404, and a picture that went with a deleted link is still gone.
- **What came after that night,** and a record that the archive left out.
- **Links that are there and changed:** they stay as they are.
- **The database:** `wrangler d1 time-travel restore bifrost-analytics --timestamp=<time>`.
  It takes back all tables together, the audit log too.
- **Settings at Cloudflare, and secrets** ([secrets.md](secrets.md)).

After a restore some things take their time. Visitors can see the old state for a minute or
more, and a file from Cloudflare's cache for as long as its link's `cacheControl` says. A
restored link with the gallery mark is listed by the half-hourly comparison, which development
does not have. The tool writes past Bifrost, so there is no row in the audit log: note yourself
what you did.
