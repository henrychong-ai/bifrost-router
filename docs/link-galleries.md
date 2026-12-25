# Link galleries

One public page at the root of a link domain, listing only the links somebody has marked for it. This document describes how it works; the steps to switch it on are in [README.md](../README.md), "Optional: Link galleries".

## Which domains

`GALLERY_SITES` (`shared/src/gallery-config.ts`) is **operator configuration, shipped empty**: one object that names each gallery domain and says how its page looks. Naming a domain makes a gallery possible there and switches nothing on.

A page never appears by accident on a website's own domain:

- **An entry is not used** when its domain is not in `SUPPORTED_DOMAINS`, is a bare domain (`example.com`, or one under a usual two-part ending such as `example.co.uk`; a rarer ending is not recognised), or has another supported domain below it; when its website is on the same host; or when its website, picture, font file or a footer link is not an `https://` address (`gallerySiteProblem`). `shared/src/gallery-config.test.ts` fails on such an entry and says why.
- **The Worker serves none** on the Admin API's own host, nor on a domain with a service binding behind it (`DOMAIN_SERVICE_FALLBACK`), whatever the configuration says (`src/gallery/domains.ts`). The catch-all asks the website before it asks for a gallery. `test/gallery/gallery-domains.test.ts` fails when somebody names such a domain.

What the checks cannot see is a website the router reaches in another way, such as a stored proxy route at `/`: that route wins over the gallery while it is enabled.

### The site

`EXAMPLE_GALLERY_SITE` is a neutral starting point: greys and one blue, the visitor's system typeface, no picture, nothing from another host.

| Field | Meaning |
|---|---|
| `name`, `intro` | The heading, and the line under it |
| `picture` | `{ url, alt }`, shown square and as the tab's icon, or `null` |
| `font` | `family`, a CSS list, and `file`, a WOFF2 address of your own or `null`; the file is the family `Gallery` and leads the list |
| `radius`, `light`, `dark` | Corner radius in pixels, and the colours of each mode. `test/gallery/page.test.ts` measures every configured site: text 4.5:1, icons and focus outlines 3:1. It reads six-digit hex colours |
| `website` | `{ label, url }`: where visitors go while the page has nothing to show |
| `footer` | More links for the foot of the page |

## What a link carries

Flat, optional route fields; absent means not listed, so no stored route needs changing.

| Field | Rule |
|---|---|
| `showInGallery` | Listed or not. Off keeps the texts for the next time |
| `galleryTitle` | Public, one line, up to 80 characters; required while listed |
| `galleryDescription` | Public, one line, up to 160 characters |
| `galleryGroup` | `forms`, `brochures`, `reports`, `other` (default) |
| `galleryKind` | `pdf`, `document`, `form`, `video`, `page`; read from the file type when absent |
| `galleryFeatured` | Shown first, as "Start here"; of several, the one saved last |

They are set with a route's other fields: the dashboard form, `POST` and `PUT /api/routes`, a seed, a migrate with changes, and the MCP tools `create_route` and `update_route`. A transfer to another domain drops them: they were written for another page.

**Never listed**, whatever the fields say (`galleryBlock`, `galleryEntry`, plus the Worker's `workerBlock`): a disabled link, a wildcard, the link at `/`, a target on the Admin API's host, a private network name (`.lan`, `.internal`, a single label: `isPrivateNetworkName` and the outbound host policy) or a private address, a target that is not a web address, a redirect whose stored target no redirect may lead to (`redirectTargetUrl`), an address with hidden characters or a `.` or `..` part (percent-encoded too), and a target with a user name, a password or a credential-named parameter, acknowledged or not.

A write that marks such a link is refused with 400 and a fixed text. The rules run when a patch names a gallery field and changes one, or changes what the link opens (`patchAppliesGalleryRules`), so an unrelated edit is never refused by them, nor a link that was read and is sent back whole. A listed link that stops being listable by another edit leaves the page.

**On a domain without a gallery** a new mark is refused. A mark that a link has already, or that a seed brings, is stored as it was sent and does nothing: the operator may have taken the domain out since, and the link must still be saved or restored. The answer says so in `galleryNote`. When the domain is named again, those links are listed again.

**A listed link stays listed when it is pointed at another public target,** under the title and description it had. Nobody is asked: whoever changes the target changes the title too, where it no longer fits. Everything is checked again on every save, when the page is made, and in the half-hourly comparison. Host names are not resolved, and a redirect to another short link that itself opens a private place is not followed, so neither is detected.

⚠️ **A file in any bucket can be listed,** because a link to it is public already. Listing it makes it easy to find.

**Hidden characters** are dropped from the title and the description (`stripHiddenCharacters`, `shared/src/text-scan.ts`). A title with nothing visible left counts as none.

**At most 100 links per domain** (`GALLERY_MAX_LINKS`) are listed, as many as the page shows. The limit is checked in the statement that lists a link, so two saves at the same moment cannot both take the last place.

- **A new mark on a full gallery is refused** with 400, for an enabled and for a disabled link.
- **A marked link that becomes listable another way**, usually by being enabled, is saved all the same: the gallery never stands in the way of a link. It is not listed; the answer carries a note, and its row says `waiting`. The comparison lists waiting links when there is room.
- **The Link Gallery page says how many links are not shown**, and the comparison logs one `gallery-full` line per domain with that number.

## The list, and why removal is immediate

Routes in KV are the record of truth, but KV can answer from an old copy. The page therefore starts from D1 `gallery_links`, on every request, with no page cache (`Cache-Control: no-store`), and then holds each entry against its stored link (below).

- **Taking a link off:** the row right before the route, once every check of the save, move or transfer has passed (`BeforeWrite` in `src/kv/routes.ts`), so a refused one leaves the page as it is. Each read and write of the list waits at most three seconds; an edit that keeps the mark, such as disabling the link, makes one of each. **If the row cannot be written, the route is written all the same**, because a removal can be urgent. The answer then carries `galleryNote`, which the dashboard and the MCP tools show; the removal is tried once more in the background, and the comparison follows. Until then the entry stays in the list, but the page no longer shows it once KV has the change.
- **Adding a link:** the route first, then the row. A marked link that cannot be listed is tried once more in the background, and the answer carries the same note when the link was not on the page before. An edited title needs neither: the page takes it from the stored link. A link written without the mark takes off a row no newer than itself, so a path used again never shows the entry of the link before it.
- **Before migration 0014** a mark is saved and does nothing; the answer says so in `galleryNote`, and the comparison lists the link once the tables are there. The gallery endpoints answer 503 and name the migration, or an empty list while no domain is named.
- **Nothing else waits for the list:** the audit row and the cache purge are registered before a write waits for it (`settleGallery`, `src/routes/route-gallery.ts`). An ordinary link on a domain without a gallery asks the list nothing.
- **Every row carries a `version`**, the time of the save it reflects. An older save never replaces a newer row, and a removed link leaves a row with its texts cleared, so a late write cannot put it back. So does every link that is saved, moved or deleted without the mark, also where there was no row: the copy read from KV may be older than a save that marked the link, whose own row may still be on its way. The comparison forgets such rows after a day (`REMOVALS_KEPT_MS`); they count towards no limit.
- **An edit built on an old copy cannot bring a link back** (`isMarkOfOldCopy`, `src/routes/route-gallery.ts`). An edit or move reads the link from KV, which can answer with the marked copy after somebody took the mark off. When its result would be on the page, the copy is held against the link's row: one older than the row is refused with 409 `ROUTE_SOURCE_CHANGED`, nothing saved. The row counts for ten minutes, longer than a copy lives. A link that was read earlier and is sent back whole, with its `updatedAt`, is refused at any age when it would bring back a link that is off the page and has been saved since. **An edit that leaves the link off the page always goes through**, such as disabling it. When a newer save had taken the link off, it is saved with `showInGallery` off, or the old copy's mark would list the link at its next edit; `galleryNote` says so, and the audit row shows the link before and after. A mark that the edit sets itself is not the old copy's, and stays. A result without the mark asks nothing. For this the row that takes a link off has the time of that very save, and a save is always later than the one it replaces (`mergeRoutePatch`). **What is left:** if the list cannot be read within three seconds the edit goes through (`gallery-age-unread` in the log), and two writes at the same moment can still cross. After a write that failed half-way, an edit that keeps the link on the page is refused for up to ten minutes.
- **A seed waits at most ten seconds for the list**, however many of its links are marked. The comparison lists the rest; `gallery-seed-unfinished` says so.
- **`compareGalleries`** (`src/gallery/compare.ts`) runs with the half-hourly cron and puts right any row that disagrees with its route: a write that failed half-way, a route changed outside the API or restored from a backup, one re-keyed by `normalize-case`. A route newer than its row counts at once. A route that is gone, or older than its row, counts only once the row is ten minutes old, far longer than KV's delay; then the row follows the route in both directions, keeping its own version. One run corrects at most 300 rows over all domains, the removals of every domain before anything else; `gallery-list-corrected` says with `waiting` how many rows it left for the next.
- ⚠️ **The development environment ships without schedules** (`crons = []`), so nothing compares there: a row a write could not put right stays until its link is saved again. The page is right all the same, by the check below, but a marked link whose row was never written does not appear.

### The check at the page

`checkedContent` (`src/gallery/content.ts`) reads the stored links of the entries it would show, at most 100, in one bulk KV read. An entry is shown only while the link stored at that path is there, readable, enabled, allowed and marked. Its texts, group and place come from the stored link, never from the list. The check only hides, never adds. The dashboard's list and preview use the same function; an entry held back counts as `pending` there.

**Its limits:** KV can answer with a copy that is a minute old, or older. A removal that the list missed can show that long, and a newly marked link can appear that much later. An edited title or description can show its old text for the same time.

## What a visitor gets at the root

In this order. `serveGallery` (`src/gallery/serve.ts`) is called by the catch-all only when no route matched and no website is behind the domain:

| Case | Answer |
|---|---|
| An enabled link at `/` | That link, as always. A wildcard `/*` never answers the root itself, so it does not win over the gallery |
| A stored link at `/` that cannot be read | 404, as always |
| The gallery is off, or its switch cannot be read within one second (a D1 outage, or the tables do not exist yet) | 404, as always. An outage logs one `gallery-settings-unread` line. The switch is read first and alone, so a gallery that is off costs one short read |
| On, but the list or the stored links cannot be read within three seconds each | Temporary redirect to the website; one `gallery-read-failed` or `gallery-check-failed` line with the domain and the error's class |
| On, with no link to show | Temporary redirect to the website |
| On, with links | The page, up to 100 links |

Only GET and HEAD. A shown page is recorded in `page_views` (GET only), its query and referrer redacted like any other view, and is `service` in the unified traffic events. Each link on the page sends its own address as the referrer to its own domain only (`referrerpolicy="same-origin"`), so a click's record says it came from the gallery. There are no outside statistics.

## The page

`renderGalleryPage` (`src/gallery/page.ts`) is the only renderer. It has no script and no form. Every stored text goes through `escapeHtml`; an address is the domain plus each path segment percent-encoded. It never shows a target: the rows do not hold one.

- **Content policy:** nothing by default; its own style by hash; the picture and the font file from the hosts you configured, when there are any; no framing, no base address, no form.
- **Search engines:** closed until the domain's own switch opens it (`noindex` in the page and in `X-Robots-Tag`).
- **Shared in a chat** it shows its domain's default card image (`PREVIEW_DEFAULT_IMAGES`), when one is set.
- **Accessibility:** one main heading, a heading and a named region per group, each link named by its title alone, a visible 3-pixel focus outline, no sideways scrolling at 320 pixels, and light or dark by the visitor's own setting.

## Switches

`gallery_settings`, one row per domain; no row means everything is off. `GET /api/gallery` shows them with the listed links; `PUT /api/gallery/settings?domain=` changes them and writes a `gallery_settings_update` audit row, also for a change that was stored but could not be read back. An unknown switch is refused.

| Switch | Effect |
|---|---|
| `enabled` | The page is served |
| `indexable` | Search engines may index it |

## The dashboard

The **Link Gallery** page (`/gallery`) shows each gallery's state, switches and links, and says how to name a domain while there is none. Switching one on is asked first. **Preview** shows the page through `GET /api/gallery/preview?domain=`, switched on or not, drawn by the same renderer; while the page has nothing to show it draws made-up links (`src/gallery/samples.ts`), says so there and points them at the website. It sits in a frame with no script and no access to the dashboard. `galleryPreviewDocument` (`admin/src/lib/gallery-preview.ts`) changes two things for the frame: the colour mode follows the buttons, and links open in a new tab. The frame inherits the dashboard's policy, whose `font-src` is `'self'`, so a font file of your own shows in the preview only after you add its host there (`admin/nginx.conf.template`); visitors get it either way.

The route form has a **Link gallery** section on a gallery domain (`admin/src/lib/route-gallery-form.ts`). While somebody types, it says why the link as it is cannot be listed, and changes nothing: the first letters of an ordinary host name read as a private one. The save decides once, from the form as it is then: a marked link that cannot be listed is saved with its mark off, and a message says so. The Worker refuses such a mark itself.

The dashboard takes the domains from the configuration it was built with, so rebuild it when `GALLERY_SITES` changes.

## Checks

`test/gallery/**` runs against the real migration file, with three domains named by `test/gallery-config.ts`.

## Going back to an older version

An older Worker ignores the tables and the gallery fields, but keeps the fields when it transfers a link, so a link can arrive on another gallery domain with its mark, and the check at the page cannot see that. If such a version has run after links were marked, look through the links on the Link Gallery page once the newer version is back.
