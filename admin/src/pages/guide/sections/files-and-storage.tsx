import {
  PREVIEW_IMAGE_MAX_KB,
  PREVIEW_SOURCE_MAX_BYTES,
  STORAGE_LIST_MATERIALISE_CAP,
} from '@bifrost/shared';
import { GuideSection, MediaSlot, Tip, Warn } from '../guide-primitives';
import { GUIDE_SECTIONS } from '../guide-registry';

const meta = GUIDE_SECTIONS.find(s => s.id === 'files-and-storage')!;
const listCap = STORAGE_LIST_MATERIALISE_CAP.toLocaleString('en-GB');
const sourceMaxMb = PREVIEW_SOURCE_MAX_BYTES / 1_000_000;

export function FilesAndStorageSection() {
  return (
    <GuideSection
      meta={meta}
      description="A full file manager for every R2 bucket — uploads, comments, metadata, and instant serving."
    >
      <MediaSlot slotId="files-and-storage" />
      <p>
        The Storage page is a file browser over the R2 buckets you can access (your live bucket list
        is in the access panel above). Navigate folders, and use the row menu for{' '}
        <strong>Download</strong>, <strong>Copy URL</strong>, <strong>Rename</strong>,{' '}
        <strong>Move</strong> (across buckets), <strong>Replace</strong>,{' '}
        <strong>Edit metadata</strong> (content type, caching, plus a free-text comment), and{' '}
        <strong>Delete</strong>. Click a file to see its details, an inline preview, and the routes
        that serve it — with a jump straight to those routes.
      </p>
      <p>
        <strong>Very large folders:</strong> one listing reads up to {listCap} entries of a folder.
        When a folder holds more, the item count shows a <strong>+</strong> and a notice says{' '}
        <strong>More beyond the first {listCap}</strong>: paging stops there. Choose{' '}
        <strong>Narrow prefix</strong> and type more of the file name after the folder (for example{' '}
        <code>reports/2026</code>) to reach the rest.
      </p>
      <p>
        <strong>Uploading:</strong> the upload dialog normalises file keys as you type (shown as a
        live "Saved as" preview) and can <strong>create a serving route in the same step</strong> —
        upload a PDF and walk away with a branded short link to it. Replacing an existing file
        automatically purges the CDN cache so the new version shows immediately; there is also a
        manual <strong>Purge Cache</strong> action if a stale copy ever lingers. If the purge warns
        that the route lookup failed, the file's own URLs were purged but a short link to it may
        still show the old version for a while: purge again. When Cloudflare refuses the key for
        this, the page says so at the top, and changed files show late until your administrator sets
        it again.
      </p>
      <p>
        <strong>Offline:</strong> a change you ask for while your computer has no connection is not
        sent, now or later, and the dashboard says so. Connect, then do it again. This is the same
        on every page. A dashboard that runs on your own computer still works.
      </p>
      <p>
        <strong>Link preview images:</strong> a route that serves one file can carry a link preview
        (the card chat apps show when the link is shared), set in the route dialog. Its image is a
        JPEG or PNG of at most {PREVIEW_IMAGE_MAX_KB} KB in a bucket with its own web address:
        upload one here and name it in the route, or make one in the route dialog.{' '}
        <strong>Create image from file</strong> draws a 1200 x 630 JPEG in your browser from a
        moment of the route's own film (MP4 or WebM) or the first page of its PDF, on the domain's
        background colour (white unless configured) without cropping or stretching. A film is
        played, not downloaded: your browser fetches only the part it needs. For a film, type a
        moment in seconds and choose <strong>Use this moment</strong> to draw another frame. MP4 and
        WebM films have been checked in Chrome's engine and MP4 films in Safari's; WebM films are
        not checked in Safari, and no film is checked in Firefox, so if a WebM film does not play,
        draw its frame in Chrome or Edge. <strong>Use a local image</strong> does the same with an
        image from your computer. Choose a bucket and <strong>Upload image</strong>: it is stored
        under <code>previews/</code> with a name that carries a fingerprint of its bytes, so it
        never replaces another image, and the image fields are filled in. The route changes only
        when you save it; saving waits for an upload still in progress. Files of up to {sourceMaxMb}{' '}
        MB can be opened. A film that will not play gets a message: try another moment, or use a
        still from another app as a local image (a local video file cannot be used). A PDF needs a
        current browser (Chrome or Edge 147, Firefox 144 or Safari 26.2 or later); one that needs a
        password, is damaged or has no pages gets a message instead. Fonts a PDF does not carry are
        drawn with your computer's own fonts. The maker needs the dashboard to be opened over HTTPS
        (or on localhost): opened over plain HTTP from another name, it says so instead of offering
        its buttons. On a route whose file is an image, a shared link shows the image itself, so no
        card is sent: both buttons are shown disabled, with that reason under them. While the
        dashboard is still checking the route's file, the buttons wait a moment.
      </p>
      <p>
        <strong>If a file changes while you work on it,</strong> Replace, Save Metadata, and Delete
        do nothing and say so. The file's dialog then shows the current version and keeps what you
        typed or chose: check it and try again. Replacing a file keeps its cache and download
        settings. A note that somebody changed meanwhile is not replaced either: you see it beside
        yours. If a rename or move did not finish, its message says what is where and stays until
        you close it: do what it says before you try again.
      </p>
      <p>
        <strong>A picture of the file on the card:</strong> where your administrator has turned this
        on for a domain, the route dialog also draws the first page of a PDF, or a moment of a film,
        for a link you make or point at another file. Under the card you can{' '}
        <strong>Leave the picture out</strong>; on a link that has none, choose{' '}
        <strong>Add a picture of the file</strong>. Nothing is stored until you save and answer the
        question that shows you the picture: it then becomes public, and everyone in a chat with the
        link sees it; what an app has fetched cannot be called back. Look for names, figures and
        signatures on a first page before you agree. When the file is replaced, deleted or moved to
        another bucket, its picture is removed and the card shows the domain's image again: open the
        link to add a new one. If a picture could not be removed, the Dashboard and Storage pages
        say so until it is gone.
      </p>
      <Tip>
        Files in public buckets are served from a CDN — after replacing one, the auto-purge handles
        freshness. If a colleague still sees the old version, it is almost always their browser
        cache, not Bifrost.
      </Tip>
      <Warn>
        Deleting, renaming, or moving a file does not change the routes that point at it — those
        routes will start returning errors. Before each of the three, the dialog names the first
        five routes that lose the file: point them at another file first. Routes that end in{' '}
        <code>{'/*'}</code> are not among them, though one may serve the file.
      </Warn>
    </GuideSection>
  );
}
