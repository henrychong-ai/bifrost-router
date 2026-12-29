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
  metadata, and give it: `--route-count 120`. No valid manifest is needed then.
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

## When you need something from a backup

- **One link or QR code:** find its line in `kv-records.ndjson` (`links.example.com:/promo`,
  or `qr:links.example.com:<id>`) and create it again on the dashboard or through the API.
  The write rules of today apply.
- **The whole store:** there is no tested way, as said above. Keep the backup, download
  the current state first, and plan the write for your own case. Try it on a development
  namespace.
- **The database:** `wrangler d1 time-travel restore bifrost-analytics --timestamp=<time>`.
  It takes back all tables together, the audit log too.
