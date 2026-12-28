# Check a backup, and try it on your own computer

A backup that nobody has opened is a hope. These two commands show that one can be
read and that its links work. They run on your computer, contact no server and change
nothing in your deployment.

⚠️ **There is no command that writes a backup back into the live store, and no tested
procedure for it.** Such a write has to deal with a listing that is incomplete, with
links that change meanwhile, and with an undo, and none of that is built here. What you
can do is at the end of this page.

## What a backup holds

Every night (20:00 UTC) the Worker stores two files in the bucket `bifrost-backups`,
under `daily/YYYYMMDD/`: `kv-routes.ndjson.gz` with the routes and QR codes, one record a
line, and `manifest.json`, which describes it.

- **It can leave a record out:** one that is not JSON, or is longer than 1 MiB as a line.
  The manifest counts them, and the backup health says so.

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
from before. Less than a week is too little.

**The backup health stays right.** It checks the newest backup. Then it goes back, over
at most seven, to the first earlier one that has its manifest, and names the days
missing on the way. A day that the rule removed lies further back and is not reported.
If no backup runs for longer than the rule keeps them, none is left: the health is
critical, as it was from 26 hours after the last one on. Once a new backup has run, it
is the only one, and the days without one are no longer named.

## 1. Download both files of one day

⚠️ **Not into your checkout.** The files hold Wi-Fi passwords and the targets of all
links, and a folder in the checkout is soon committed. Take a folder outside it that
only you can read, and delete it when you are done.

On the Storage page choose the bucket `bifrost-backups` and open the folder of the day.
Or with Wrangler, from the checkout:

```bash
BACKUP=~/bifrost-backup-20261005
mkdir -m 700 "$BACKUP"
pnpm exec wrangler r2 object get bifrost-backups/daily/20261005/kv-routes.ndjson.gz --remote --file "$BACKUP/kv-routes.ndjson.gz"
pnpm exec wrangler r2 object get bifrost-backups/daily/20261005/manifest.json --remote --file "$BACKUP/manifest.json"
```

Keep the names of the files. A read with Wrangler leaves no row in the audit log.
`.gitignore` names the archive, the unpacked records and folders like `backup-…/`, for
the day somebody forgets.

## 2. Check it

In your checkout, after `pnpm install` and `pnpm -C shared build`:

```bash
pnpm run backup:drill "$BACKUP"
```

It runs the same scan as the health check (one whole gzip file, its checksum, no
repeated key, the exact number of records) and unpacks the records into a new private
folder. It prints one line, for example:

```json
{"date":"20261005","records":120,"countSource":"manifest","manifest":{"records":120,"skipped":{"notJson":0,"overLineLimit":0},"isStale":false},"destination":"/tmp/bifrost-restore-AbC123"}
```

- `records` is counted in the archive. **What is under `manifest` is what that file says:**
  its own count, and in `skipped` the records that the backup had to leave out that night.
- `isStale` is true when the two counts differ. The manifest is then of another run, and
  the rest of it is unverified. **An equal count does not prove that both files are of one
  run:** the archive keeps the id of its run beside it in Cloudflare only (`runId` in its
  custom metadata), and the manifest has it as `kv.runId`. Compare the two if it matters.
- **`Backup record count does not match`** can mean that only the manifest is out of
  date. The archive has its own count: open the file in Cloudflare's dashboard, look for
  `routeCount` in its custom metadata, and give it: `--route-count 120`.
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
of the Worker to the network.

**It does not prove** that every record serves, that the file behind a file route still
exists, or that a site behind a proxy route answers.

## When you need something from a backup

- **One link or QR code:** find its line in `kv-records.ndjson` (`links.example.com:/promo`,
  or `qr:links.example.com:<id>`) and create it again on the dashboard or through the API.
  The write rules of today apply.
- **The whole store:** there is no tested way, as said above. Keep the backup, download
  the current state first, and plan the write for your own case. Try it on a development
  namespace.
- **The database:** `wrangler d1 time-travel restore bifrost-analytics --timestamp=<time>`.
  It takes back all tables together, the audit log too.
