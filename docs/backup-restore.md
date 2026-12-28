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
under `daily/YYYYMMDD/`: `kv-routes.ndjson.gz` with every route and QR code, one record
a line, and `manifest.json`, which describes it.

- **Not in it:** the files of your storage buckets, and the database (visits, audit
  log, feedback). Cloudflare can take the database back to any minute of the last 30
  days, or 7 on the free plan (D1 Time Travel).
- **It is confidential.** It holds the target of each link, the Wi-Fi passwords and
  contact cards of QR codes, and what you have deleted since. Whoever downloads one through
  Bifrost is named in the audit log (`r2_download`).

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

**The backup health stays right.** It looks at the newest backup and goes back only to
the next sound one, so a day that the rule removed is not reported as missing. If no
backup runs for longer than the rule keeps them, none is left, and the health is
critical. It does not name those days any more once a new backup has run.

## 1. Download both files of one day

On the Storage page choose the bucket `bifrost-backups` and open the folder of the day.
Or with Wrangler:

```bash
mkdir backup-20261005 && cd backup-20261005
wrangler r2 object get bifrost-backups/daily/20261005/kv-routes.ndjson.gz --file kv-routes.ndjson.gz --remote
wrangler r2 object get bifrost-backups/daily/20261005/manifest.json --file manifest.json --remote
```

Keep the names of the files. A read with Wrangler leaves no row in the audit log.

## 2. Check it

In your checkout, after `pnpm install` and `pnpm -C shared build`:

```bash
pnpm run backup:drill /path/to/backup-20261005
```

It runs the same scan as the health check (one whole gzip file, its checksum, no
repeated key, the exact number of records) and unpacks the records into a new private
folder. It prints one line, for example:

```json
{"date":"20261005","records":120,"countSource":"manifest","manifestCount":120,"skipped":{"notJson":0,"overLineLimit":0},"destination":"/tmp/bifrost-restore-AbC123"}
```

- `skipped` counts the records that the backup had to leave out that night.
- **`Backup record count does not match`** can mean that only the manifest is out of
  date. The archive has its own count: open the file in Cloudflare's dashboard, look for
  `routeCount` in its custom metadata, and give it: `--route-count 120`.
- Any other failure means that this backup cannot be used. Take another day.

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
