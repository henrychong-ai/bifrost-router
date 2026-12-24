import { automaticPicturePrefix } from '@bifrost/shared';
import { useEffect, useState } from 'react';
import { type AutomaticPicture, makeAutomaticPicture } from '@/lib/automatic-picture';
import { PREVIEW_MAKER_TEXT, PreviewMakerError } from '@/lib/preview-image';
import type { PreviewMakerFile } from '@/lib/preview-image-source';

/** What the route form knows of the picture of its file. */
export type PictureProgress =
  /** There could be one: somebody has to ask for it. */
  | { status: 'offered' }
  /** The file's details are still being read: there may be one. */
  | { status: 'waiting' }
  | { status: 'drawing' }
  /** `url` is its address in this page. */
  | { status: 'ready'; picture: AutomaticPicture; url: string }
  | { status: 'none'; reason: string };

type Drawn = { of: string } & Extract<PictureProgress, { status: 'ready' | 'none' }>;

/**
 * Draws the picture of `file` (null: none can be made) for a link on `host`, once its
 * ETag is known (null: its details are still being read): by itself where `byItself`,
 * else once `ask` was called. `leaveOut` drops it. Work belongs to
 * its file and host: another one, or a closed form, ends it, and nothing of it is
 * stored.
 */
export function useAutomaticPicture(
  file: PreviewMakerFile | null,
  etag: string | null,
  host: string,
  byItself: boolean,
): { progress: PictureProgress | null; ask: () => void; leaveOut: () => void } {
  const { bucket = '', key = '' } = file ?? {};
  const of = file ? JSON.stringify([bucket, key, host, etag]) : '';
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  // What somebody asked for or left out holds for the file as long as the form is open,
  // whatever else changes meanwhile, its bytes and the link's domain included
  const which = JSON.stringify([bucket, key]);
  const [choices, setChoices] = useState<ReadonlyMap<string, 'asked' | 'left-out'>>(new Map());
  const choose = (choice: 'asked' | 'left-out') =>
    setChoices(made => new Map(made).set(which, choice));
  const choice = choices.get(which);
  const wanted = of !== '' && choice !== 'left-out' && (byItself || choice === 'asked');
  // What was drawn is kept until there is another file: left out and asked for again,
  // or after a look at another choice, it is there at once
  const missing = wanted && etag !== null && drawn?.of !== of;

  useEffect(() => {
    if (!missing) return undefined;
    const stop = new AbortController();
    const draw = async () => {
      try {
        const picture = await makeAutomaticPicture({ bucket, key }, host, stop.signal);
        if (stop.signal.aborted) return;
        setDrawn({ of, status: 'ready', picture, url: URL.createObjectURL(picture.image) });
      } catch (error) {
        if (stop.signal.aborted) return;
        const reason = error instanceof PreviewMakerError ? error.text : PREVIEW_MAKER_TEXT.failed;
        setDrawn({ of, status: 'none', reason });
      }
    };
    void draw();
    return () => stop.abort();
  }, [missing, of, bucket, key, host]);

  const url = drawn?.status === 'ready' ? drawn.url : null;
  useEffect(() => (url === null ? undefined : () => URL.revokeObjectURL(url)), [url]);

  let progress: PictureProgress | null = null;
  if (wanted && etag === null) progress = { status: 'waiting' };
  else if (wanted) progress = drawn && !missing ? drawn : { status: 'drawing' };
  else if (of !== '' && etag !== null) progress = { status: 'offered' };
  return {
    progress,
    ask: () => choose('asked'),
    leaveOut: () => choose('left-out'),
  };
}

/**
 * Whether the stored automatic picture `key` is one of the file with this ETag, or
 * undefined while that is not known (the file's details are still being read).
 */
export function usePictureFits(key: string | undefined, etag: string | undefined) {
  const [known, setKnown] = useState<{ etag: string; prefix: string } | null>(null);
  useEffect(() => {
    if (!key || !etag) return undefined;
    let current = true;
    automaticPicturePrefix(etag).then(
      prefix => current && setKnown({ etag, prefix }),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [key, etag]);
  return key && etag && known?.etag === etag ? key.startsWith(known.prefix) : undefined;
}
