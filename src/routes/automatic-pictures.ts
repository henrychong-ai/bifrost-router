/**
 * The pictures the dashboard makes of files: how one is stored, how it goes, and which
 * could not be removed. They show a file's content at a public address, so one is
 * stored only of a file that is there now, under a name made of that file and of the
 * image itself, and it goes when the file does. They are found by their name
 * (`shared/src/automatic-picture.ts`), so no list of them is kept.
 *
 * No link is ever written here. A link that names a picture that is gone, or one of an
 * earlier file, shows its domain's image, and nothing stands in the way of its next edit.
 */

import {
  AUTOMATIC_PICTURE_DOMAINS,
  AUTOMATIC_PICTURE_FOLDER,
  automaticCardKind,
  automaticPicturePrefix,
  getContentTypeFromKey,
  isAutomaticPictureKey,
  isPictureNamed,
  isPreviewImageBucket,
  ownEntry,
  PREVIEW_IMAGE_MAX_BYTES,
  STORE_OBJECT_CHANGED,
} from '@bifrost/shared';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { insertAuditLog, recordAuditLog } from '../db/analytics';
import {
  getRouteByNormalizedPath,
  type KVRouteConfigWithDomain,
  scanRoutesByKey,
} from '../kv/routes';
import {
  type AppEnv,
  type Bindings,
  BUCKET_BINDINGS,
  getR2CustomDomainUrls,
  type KVRouteConfig,
  R2_BUCKET_CUSTOM_DOMAINS,
} from '../types';
import { readStoredJson } from '../utils/boundary';
import { purgeR2CacheForObject } from '../utils/cache';
import { errorName } from '../utils/error-name';
import { validateR2Key } from '../utils/path-validation';
import { withinTime } from '../utils/time-limit';
import { getActorInfo } from './request-context';

/**
 * Refuse any other write to a name that is kept for pictures, new settings included:
 * the picture there was shown to somebody as the content of its file, which no other
 * way of writing can promise.
 */
export function refusePictureName(bucket: string, key: string): void {
  if (!isPreviewImageBucket(bucket) || !key.startsWith(AUTOMATIC_PICTURE_FOLDER)) return;
  throw new HTTPException(400, {
    message: `Names under ${AUTOMATIC_PICTURE_FOLDER} are kept for the pictures the dashboard makes of files. Nothing was changed.`,
  });
}

/** A stored file as it was before it was deleted, replaced or moved away. */
export interface GoneFile {
  bucket: string;
  key: string;
  etag: string;
}

/** The answer when the file of a picture is not, or no longer, the one that was drawn. */
export const pictureFileChanged = (c: Context<AppEnv>): Response =>
  c.json(
    {
      success: false,
      error: STORE_OBJECT_CHANGED,
      message:
        'The file of this picture was changed, moved or deleted meanwhile, so the picture was not kept.',
    },
    409,
  );

/** The file at `source`, if `key` is the name of a picture of it as it is now. */
async function pictureSource(binding: R2Bucket, source: string, key: string) {
  const file = await binding.head(source);
  return file && key.startsWith(await automaticPicturePrefix(file.etag)) ? file : null;
}

/** Whether a file is what its name says: a JPEG, by its type and first bytes, and that very image. */
async function isTheNamedJpeg(file: File, key: string): Promise<boolean> {
  if (file.type !== 'image/jpeg' || file.size > PREVIEW_IMAGE_MAX_BYTES) return false;
  const image = await file.arrayBuffer();
  const start = new Uint8Array(image, 0, Math.min(3, image.byteLength));
  const isJpeg = start[0] === 0xff && start[1] === 0xd8 && start[2] === 0xff;
  return isJpeg && isPictureNamed(key, image);
}

/**
 * Whether an upload to `key` may be stored, asked before anything is written. A picture
 * of a file (`pictureOf`, its key in the same bucket) has a name of its own, made of
 * the file's ETag and of the image, and is stored only while a PDF or film with that
 * very ETag is there. So a form that was left open cannot publish a page of a file
 * deleted or replaced since, and no image can be stored under the name of another.
 * `plain`: the upload says nothing else. Null for an ordinary upload; it then has no
 * such name.
 */
export async function pictureUpload(
  binding: R2Bucket,
  bucket: string,
  key: string,
  { pictureOf, file, plain }: { pictureOf: unknown; file: File; plain: boolean },
): Promise<GoneFile | 'changed' | null> {
  if (pictureOf === undefined) {
    refusePictureName(bucket, key);
    return null;
  }
  if (AUTOMATIC_PICTURE_DOMAINS.length === 0) {
    throw new HTTPException(400, {
      message:
        'Pictures of files are off: no domain is named in AUTOMATIC_PICTURE_DOMAINS. Nothing was changed.',
    });
  }
  const source = typeof pictureOf === 'string' ? validateR2Key(pictureOf) : null;
  if (
    !source?.valid ||
    !plain ||
    !isAutomaticPictureKey(key) ||
    !isPreviewImageBucket(bucket) ||
    !(await isTheNamedJpeg(file, key))
  ) {
    throw new HTTPException(400, {
      message:
        'pictureOf is only for the picture the dashboard makes of a file, under the name of that file and image. Nothing was changed.',
    });
  }
  const drawn = await pictureSource(binding, source.sanitizedKey, key);
  const type =
    drawn && (drawn.httpMetadata?.contentType || getContentTypeFromKey(source.sanitizedKey));
  if (!drawn || automaticCardKind(type || '') === null) return 'changed';
  return { bucket, key: source.sanitizedKey, etag: drawn.etag };
}

/** How long to wait before each further try of a removal; the request is long answered. */
export const REMOVAL_RETRIES_MS: readonly number[] = [500, 2000, 6000];
/**
 * When the work on the pictures ends, whatever is still open: `waitUntil` has 30 seconds
 * after the answer, and what failed must be recorded inside them.
 */
const PICTURES_LIMIT_MS = 18_000;
/**
 * How long after a write without an answer its file is looked for, once. What storage
 * carries out later than that is not noticed (TODO.md).
 */
export const IN_DOUBT_PAUSE_MS = 5000;
/** When the last try to write an audit row begins no more. */
const RECORDS_LIMIT_MS = 26_000;

/** `step`, tried again after each of the pauses while there is time; the last failure is thrown. */
async function persistently<T>(step: () => Promise<T>, until: number): Promise<T> {
  for (const pause of REMOVAL_RETRIES_MS) {
    try {
      return await withinTime(until - Date.now(), step);
    } catch (error) {
      if (Date.now() + pause >= until) throw error;
      await scheduler.wait(pause);
    }
  }
  return withinTime(until - Date.now(), step);
}

/** Writes what the Worker did by itself with a picture, or could not do. */
type Report = (key: string, details: Record<string, unknown>) => Promise<void>;

/**
 * The audit rows of what the Worker removes by itself after this request, with its actor
 * and `automatic: true`. Everything of the request is read now: it is over by the time a
 * row is written. `goneFile`: the key of the file the pictures are of, where it is not
 * there any more; one that is left is then what the dashboard warns of
 * ({@link picturesLeft}). A row that cannot be written is tried again while there is
 * time, because that warning is read from it; in the end that is in the log.
 */
function reporter(c: Context<AppEnv>, bucket: string, goneFile?: string): Report {
  const until = Date.now() + RECORDS_LIMIT_MS;
  const actor = getActorInfo(c);
  const ipAddress = c.req.header('CF-Connecting-IP') || null;
  return async (key, details) => {
    const row = {
      domain: 'storage',
      action: 'r2_delete' as const,
      actorLogin: actor.login,
      actorName: actor.name,
      path: `${bucket}/${key}`,
      details: JSON.stringify({
        automatic: true,
        bucket,
        key,
        ...(goneFile !== undefined && { fileGone: true, file: goneFile }),
        ...details,
      }),
      ipAddress,
    };
    try {
      await persistently(() => insertAuditLog(c.env.DB, row), until);
    } catch {
      await recordAuditLog(c.env.DB, row);
    }
  };
}

/** Where pictures are removed. */
interface Place {
  binding: R2Bucket;
  bucket: string;
  report: Report;
  /**
   * A picture goes even where a link serves it as its own file, so the address of that
   * link is purged too. Otherwise no link serves one that goes.
   */
  served?: boolean;
  /** Stored by this very request: nobody can have asked for its address yet. */
  unseen?: boolean;
}

/** Whether a picture is in use, asked anew before each try; it then stays. */
type AskWhetherUsed = () => Promise<(picture: string) => boolean | Promise<boolean>>;

/**
 * Remove pictures, side by side: deleted, with a row each, and their public addresses
 * purged. What failed is tried again, asking first whether the picture is used by now.
 * One whose purge fails is deleted, but a copy of it may still be served; so may one
 * whose addresses cannot be purged at all here (no API token, or a domain without a zone
 * id), which is not tried again. Whether none is left; what is, is in the audit log.
 */
async function removePictures(
  c: Context<AppEnv>,
  { binding, bucket, report, served = false, unseen = false }: Place,
  pictures: readonly string[],
  until: number,
  whetherUsed?: AskWhetherUsed,
): Promise<boolean> {
  const deleted = new Set<string>();
  const settled = new Set<string>();
  const unpurged = new Set<string>();
  // Not waited for before the purge, which matters more; written before this ends
  const rows: Promise<void>[] = [];
  const remove = async (picture: string, isUsed?: ReturnType<AskWhetherUsed>) => {
    if (!deleted.has(picture)) {
      if (isUsed && (await (await isUsed)(picture))) {
        settled.add(picture);
        return;
      }
      // By name, without a version, and on purpose: the name holds the hash of the image,
      // so whatever lies there now is that very image
      await binding.delete(picture);
      deleted.add(picture);
      rows.push(report(picture, {}));
    }
    if (unseen) {
      settled.add(picture);
      return;
    }
    const { purged, failed, urls, routeDiscoveryComplete } = await purgeR2CacheForObject(
      c.env.ROUTES,
      bucket,
      picture,
      c.env.CLOUDFLARE_API_TOKEN,
      served ? undefined : [],
    );
    if (failed > 0 || !routeDiscoveryComplete) throw new Error('The address was not purged');
    // A domain without a zone id is not even among the addresses
    const domains = ownEntry(R2_BUCKET_CUSTOM_DOMAINS, bucket)?.length ?? 0;
    const known = getR2CustomDomainUrls(bucket, picture).length;
    if (purged < urls.length || known < domains) unpurged.add(picture);
    settled.add(picture);
  };
  try {
    await persistently(async () => {
      const open = pictures.filter(picture => !settled.has(picture));
      const isUsed = open.every(picture => deleted.has(picture)) ? undefined : whetherUsed?.();
      const tries = await Promise.allSettled(open.map(picture => remove(picture, isUsed)));
      const failure = tries.find(each => each.status === 'rejected');
      if (failure) throw failure.reason;
    }, until);
  } catch (error) {
    await Promise.all(
      pictures
        .filter(picture => !settled.has(picture))
        .map(picture =>
          reportFailure(
            bucket,
            picture,
            report,
            error,
            deleted.has(picture) ? 'cached-copy' : undefined,
          ),
        ),
    );
  } finally {
    const cause = new Error('The address cannot be purged here');
    await Promise.all([
      ...rows,
      ...[...unpurged].map(picture => reportFailure(bucket, picture, report, cause, 'cached-copy')),
    ]);
  }
  return pictures.every(picture => settled.has(picture)) && unpurged.size === 0;
}

/**
 * A picture may still be public: in the audit log with its name, in the log without.
 * `left`: it is deleted, and only a copy of it at the edge may be left. Otherwise the
 * row says `unconfirmed`, as for any storage write without a known outcome, so that it
 * is never taken for a delete that was done.
 */
async function reportFailure(
  bucket: string,
  key: string,
  report: Report,
  error: unknown,
  left?: 'cached-copy',
) {
  console.error(
    JSON.stringify({
      level: 'error',
      message: 'A picture of a file that had to go may still be there',
      bucket,
      errorName: errorName(error),
    }),
  );
  await report(key, left ? { left } : { unconfirmed: true });
}

/**
 * Asked once more after the picture was stored: whether its file is still that file. A
 * look that fails is no yes, and no no. If not, the picture this request stored is
 * deleted again: nothing can name it yet. `taken-back`; or `unknown` when that failed, or
 * the look did. Whatever made the file go looks for its pictures after that, so between
 * the two none is left behind.
 */
export async function pictureStands(
  c: Context<AppEnv>,
  binding: R2Bucket,
  picture: string,
  { bucket, key }: GoneFile,
): Promise<'stands' | 'taken-back' | 'unknown'> {
  const looked = await pictureSource(binding, key, picture).catch(() => undefined);
  if (looked) return 'stands';
  const place = { binding, bucket, report: reporter(c, bucket, key), unseen: true };
  const isGone = await removePictures(c, place, [picture], Date.now() + PICTURES_LIMIT_MS);
  return isGone && looked === null ? 'taken-back' : 'unknown';
}

/** The storage bucket behind a name, if the Worker has it. */
const bucketOf = (env: Bindings, name: string): R2Bucket | undefined => {
  const binding = ownEntry(BUCKET_BINDINGS, name);
  return binding && env[binding];
};

/** Whether a link names `picture` in `bucket` as its card's image. */
const namesPicture = (route: KVRouteConfig, bucket: string, picture: string): boolean =>
  route.previewImageKey === picture && route.previewImageBucket === bucket;

/** Whether a link serves `key` in `bucket` as its own file. */
const servesKey = (route: KVRouteConfig, bucket: string, key: string): boolean =>
  route.type === 'r2' && route.target === key && (route.bucket ?? 'files') === bucket;

/** The file a link leads to, or null: it is no file link, or the file is not there. */
const fileOfLink = async (env: Bindings, route: KVRouteConfig): Promise<R2Object | null> =>
  route.type === 'r2'
    ? ((await bucketOf(env, route.bucket ?? 'files')?.head(route.target)) ?? null)
    : null;

/**
 * The links that show `picture`: those that name it while it is one of their own file as
 * it is now. One that only still names it shows its domain's image, and keeps nothing.
 */
export async function linksShowingPicture<R extends KVRouteConfig>(
  env: Bindings,
  naming: readonly R[],
  picture: string,
): Promise<R[]> {
  const shows = await Promise.all(
    naming.map(async route => {
      const file = await fileOfLink(env, route);
      return file !== null && picture.startsWith(await automaticPicturePrefix(file.etag));
    }),
  );
  return naming.filter((_route, index) => shows[index]);
}

/**
 * Remove the pictures of a file that is gone. Never throws: the write that made the file
 * go is done. Each step is tried again for some seconds; what fails for good is in the
 * audit log, all of it inside the time `waitUntil` gives.
 *
 * A picture stays while a link names it whose own file has the same content: an equal
 * copy has the same ETag. A link that serves the picture itself keeps it.
 *
 * `mustGo`: the file went where files have no public address of their own. Then no
 * picture stays, whoever names it. One that could not be removed may still be public: the
 * dashboard says so ({@link picturesLeft}).
 *
 * `inDoubt`: storage reported a failure, so the file may be there still, or go a moment
 * later. After a pause it is looked for: while it is there unchanged, its pictures stay.
 * When that cannot be read they are named in the audit log, as after a failed removal.
 */
export async function removeAutomaticPictures(
  c: Context<AppEnv>,
  gone: GoneFile,
  { mustGo = false, inDoubt = false }: { mustGo?: boolean; inDoubt?: boolean } = {},
): Promise<void> {
  const { bucket } = gone;
  const binding = isPreviewImageBucket(bucket) ? bucketOf(c.env, bucket) : undefined;
  if (!binding) return;
  const place = { binding, bucket, report: reporter(c, bucket, gone.key), served: mustGo };
  const start = Date.now();
  const until = start + PICTURES_LIMIT_MS;
  const prefix = await automaticPicturePrefix(gone.etag);
  let pictures: string[] = [];
  try {
    // One list request for each file that goes, also while no domain is named: pictures
    // of an earlier time must go with their file too
    pictures = await persistently(() => listPictures(binding, prefix), until);
    if (pictures.length > 0 && inDoubt) {
      await scheduler.wait(IN_DOUBT_PAUSE_MS);
      const now = await persistently(() => binding.head(gone.key), until);
      if (now?.etag === gone.etag) return;
    }
  } catch (error) {
    // Which ones there are, or whether the file is, could not be read. Where pictures were
    // never on, there is most likely none, and no row says otherwise
    if (pictures.length === 0 && AUTOMATIC_PICTURE_DOMAINS.length === 0) return;
    await reportFailure(bucket, prefix, place.report, error);
    return;
  }
  if (pictures.length === 0) return;
  const whetherUsed: AskWhetherUsed = async () => {
    const routes = await scanRoutesByKey(c.env.ROUTES);
    return async picture => {
      if (routes.some(route => servesKey(route, bucket, picture))) return true;
      const others = routes.filter(
        route =>
          namesPicture(route, bucket, picture) &&
          // A link to the file that is going keeps nothing: the look at the file may
          // be too early. Written since, it was made on a file that is there again
          ((route.updatedAt ?? 0) > start || !servesKey(route, bucket, gone.key)),
      );
      return (await linksShowingPicture(c.env, others, picture)).length > 0;
    };
  };
  await removePictures(c, place, pictures, until, mustGo ? undefined : whetherUsed);
}

/**
 * After a file was deleted, replaced or moved away, or may have been: its pictures go
 * too ({@link removeAutomaticPictures}), in the background and never failing the write.
 */
export function schedulePictureRemoval(...args: Parameters<typeof removeAutomaticPictures>): void {
  try {
    args[0].executionCtx.waitUntil(removeAutomaticPictures(...args));
  } catch {
    // executionCtx not available (e.g., in tests)
  }
}

/** Every picture whose name starts with `prefix`: one for each image somebody agreed to. */
async function listPictures(binding: R2Bucket, prefix: string): Promise<string[]> {
  const pictures: string[] = [];
  let cursor: string | undefined;
  do {
    const page: R2Objects = await binding.list({ prefix, ...(cursor && { cursor }) });
    pictures.push(...page.objects.map(({ key }) => key).filter(isAutomaticPictureKey));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return pictures;
}

/** `removeUnusedPicture` in the background, after the link was written. */
export function schedulePictureCheck(...args: Parameters<typeof removeUnusedPicture>): void {
  try {
    args[0].executionCtx.waitUntil(removeUnusedPicture(...args));
  } catch {
    // executionCtx not available (e.g., in tests)
  }
}

/**
 * After a link that named a picture was written without it, or deleted (`after`: null):
 * the picture goes too, unless another link uses it. `links`: where the link was and is,
 * by domain and path. A list of all links may still show it there as it was, so each is
 * read by itself, and counts only if it was written again since.
 */
export async function removeUnusedPicture(
  c: Context<AppEnv>,
  before: KVRouteConfig,
  after: KVRouteConfig | null,
  links: ReadonlyArray<readonly [domain: string, path: string]>,
): Promise<void> {
  const { previewImageBucket: bucket = '', previewImageKey: picture } = before;
  // Only what the dashboard made by itself: an image somebody chose is theirs
  if (!isAutomaticPictureKey(picture) || (after && namesPicture(after, bucket, picture))) return;
  const binding = bucketOf(c.env, bucket);
  if (!binding) return;
  const place = { binding, bucket, report: reporter(c, bucket) };
  const since = after?.updatedAt ?? Date.now();
  const isOwn = ({ domain, path }: KVRouteConfigWithDomain) =>
    links.some(link => link[0] === domain && link[1] === path);
  const whetherUsed: AskWhetherUsed = async () => {
    const [routes, ...own] = await Promise.all([
      scanRoutesByKey(c.env.ROUTES),
      ...links.map(([domain, path]) => getRouteByNormalizedPath(c.env.ROUTES, domain, path)),
    ]);
    const again = own.flatMap(read =>
      read.status === 'ok' && (read.value.updatedAt ?? 0) > since ? [read.value] : [],
    );
    const others: KVRouteConfig[] = [...routes.filter(route => !isOwn(route)), ...again];
    return key =>
      others.some(route => namesPicture(route, bucket, key) || servesKey(route, bucket, key));
  };
  await removePictures(c, place, [picture], Date.now() + PICTURES_LIMIT_MS, whetherUsed);
}

/** A picture nobody wants any more, which may still be public. */
export interface PictureLeft {
  bucket: string;
  key: string;
  /** `stored`: it is there. `cached-copy`: it is deleted, but its address was not purged. */
  left: 'stored' | 'cached-copy';
}

/** How far back failed removals are looked for, and how many of the newest. */
const LEFT_DAYS = 90;
const LEFT_ROWS = 50;
/** How long a copy at the edge is worth a warning: longer than a bucket's usual cache time. */
const COPY_HOURS = 24;

/** A picture that may still be there, or a copy of it, as an audit row says it. */
const LeftDetailsSchema = z.object({
  bucket: z.string(),
  key: z.string().startsWith(AUTOMATIC_PICTURE_FOLDER),
  file: z.string().optional(),
  left: z.literal('cached-copy').optional(),
});

/**
 * The pictures whose removal failed for good, and which are still there now: of a file
 * that is gone (deleted, replaced, or moved to where files have no public address), or
 * one no link was to show any more. The removal runs after the answer, so this is how the
 * dashboard gets to say it. Read from the audit log, and each is looked for again: one
 * somebody deleted since, whose file is there again with the content it shows, or that a
 * link names again, is not in the list.
 */
export async function picturesLeft(env: Bindings): Promise<PictureLeft[]> {
  const now = Math.floor(Date.now() / 1000);
  const { results } = await env.DB.prepare(
    `SELECT details, created_at AS at FROM audit_logs
      WHERE action = 'r2_delete' AND created_at >= ?1
        AND CASE WHEN json_valid(details) THEN
          substr(json_extract(details, '$.key'), 1, ${AUTOMATIC_PICTURE_FOLDER.length})
            = '${AUTOMATIC_PICTURE_FOLDER}'
          AND (json_extract(details, '$.unconfirmed') = 1
            OR json_extract(details, '$.left') = 'cached-copy')
        ELSE 0 END
      ORDER BY created_at DESC LIMIT ?2`,
  )
    .bind(now - LEFT_DAYS * 86_400, LEFT_ROWS)
    .all();
  let routes: KVRouteConfig[] | undefined;
  const isNamed = async (bucket: string, picture: string) => {
    routes ??= await scanRoutesByKey(env.ROUTES);
    return routes.some(route => namesPicture(route, bucket, picture));
  };
  const found = new Map<string, PictureLeft>();
  const add = (picture: PictureLeft) =>
    found.set(JSON.stringify([picture.bucket, picture.key]), picture);
  for (const row of results) {
    const at = typeof row['at'] === 'number' ? row['at'] : 0;
    const details = typeof row['details'] === 'string' ? row['details'] : null;
    const read = readStoredJson(details, LeftDetailsSchema);
    if (read.status !== 'ok') continue;
    const { bucket, key, file, left } = read.value;
    const binding = bucketOf(env, bucket);
    const again = file === undefined ? null : await binding?.head(file);
    // The file is public again, and this is a picture of it
    if (again && key.startsWith(await automaticPicturePrefix(again.etag))) continue;
    if (left) {
      if (now - at < COPY_HOURS * 3600) add({ bucket, key, left });
      continue;
    }
    // A whole name, or how the names start when the pictures could not be listed
    const listed = await binding?.list({ prefix: key });
    for (const object of listed?.objects ?? []) {
      // Its file is still public: it is only left while no link names it
      if (file === undefined && (await isNamed(bucket, object.key))) continue;
      // Stored after the removal failed: a picture of a file that is there again
      if (Math.floor(object.uploaded.getTime() / 1000) <= at) {
        add({ bucket, key: object.key, left: 'stored' });
      }
    }
  }
  return [...found.values()];
}
