import { AUTOMATIC_PICTURE_DOMAINS, ownEntry, R2_BUCKET_CUSTOM_DOMAINS } from '@bifrost/shared';
import { useReadError } from '@/hooks/use-read-error';
import { usePicturesLeft } from '@/hooks/use-storage';
import type { PictureLeft } from '@/lib/api-client';
import { isFinalAnswer } from '@/lib/query-retry';

const BOX =
  'block space-y-2 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 font-inter text-small text-amber-800';

/** Every public address of a picture: its bucket can have several domains. */
const addressesOf = ({ bucket, key }: PictureLeft): string[] =>
  (ownEntry(R2_BUCKET_CUSTOM_DOMAINS, bucket) ?? []).map(domain => `https://${domain}/${key}`);

function Pictures({ pictures }: { pictures: readonly PictureLeft[] }) {
  return (
    <ul className="list-inside list-disc space-y-1">
      {pictures.map(({ bucket, key }) => (
        <li key={`${bucket}/${key}`}>
          {/* A page of its own: the Storage page opens the file of its address once */}
          <a
            href={`/storage?${new URLSearchParams({ bucket, open: key })}`}
            target="_blank"
            rel="noopener noreferrer"
            className="font-mono break-all underline"
          >
            {bucket}/{key}
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * Says when a picture of a file that is gone may still be public. It is removed after
 * the answer to the write that took the file away, so nothing else on the page would
 * show that this failed. It stays until the picture is gone, also when pictures were
 * turned off meanwhile; that it could not be checked is said only while they are on.
 */
export function PicturesLeftWarning() {
  const query = usePicturesLeft();
  const error = useReadError(query, 'pictures-left');
  if (!query.data) {
    // An older Worker has no such list: nothing to say
    if (!error || isFinalAnswer(error) || AUTOMATIC_PICTURE_DOMAINS.length === 0) return null;
    return (
      <output className={BOX}>
        Whether a picture of a deleted file is still public could not be checked. This page asks
        again every minute.
      </output>
    );
  }
  const stored = query.data.filter(({ left }) => left === 'stored');
  const copies = query.data.filter(({ left }) => left === 'cached-copy');
  if (stored.length === 0 && copies.length === 0) return null;
  return (
    <div role="alert" data-testid="pictures-left-warning" className={BOX}>
      <p>
        <strong className="font-semibold">A picture of a file may still be public.</strong> Its file
        was deleted, replaced, or moved to another bucket, but the picture could not be removed.
      </p>
      {stored.length > 0 && (
        <>
          <p>
            Delete each: open it in Storage, close its details, and choose Delete in the menu of its
            row. If that is refused because a link shows it, choose the domain's image on that link
            first.
          </p>
          <Pictures pictures={stored} />
        </>
      )}
      {copies.length > 0 && (
        <>
          <p>
            Deleted, but a copy may be shown at its public address for up to a day. To end that at
            once, clear these addresses in Cloudflare:
          </p>
          <ul className="list-inside list-disc space-y-1 font-mono break-all">
            {copies.flatMap(addressesOf).map(address => (
              <li key={address}>{address}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
