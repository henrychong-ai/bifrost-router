// @vitest-environment happy-dom

/**
 * Where the Link preview section offers the image maker (v1.49.0), with the
 * maker stubbed: each stub instance shows its own number, so a new instance
 * (work for the old one discarded) is seen directly. A domain with another
 * background is a new instance, and an image route gets the maker disabled,
 * because an image file is never answered with a card; its reason, beside
 * the actions, takes the place of the section's own note.
 */

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as PreviewImage from '@/lib/preview-image';

const instances = vi.hoisted(() => ({ count: 0 }));

vi.mock('@/components/preview-image-maker', async () => {
  const { useState } = await import('react');
  return {
    PreviewImageMaker: (props: { host: string; fileIsImage?: boolean; checking?: boolean }) => {
      const [instance] = useState(() => (instances.count += 1));
      return (
        <div
          data-testid="maker"
          data-instance={instance}
          data-host={props.host}
          data-file-is-image={String(props.fileIsImage ?? false)}
          data-checking={String(props.checking ?? false)}
        />
      );
    },
  };
});

// Two domains with different backgrounds, one sharing the template's white
vi.mock('@/lib/preview-image', async importOriginal => {
  const actual = await importOriginal<typeof PreviewImage>();
  return {
    ...actual,
    previewBackgroundFor: (host: string) =>
      host === 'secondary.example.net' ? '#0B1F3A' : '#FFFFFF',
  };
});

import { TooltipProvider } from '@/components/ui/tooltip';
import { usePreviewBuckets } from '@/lib/preview-buckets.fixture';
import { LinkPreviewFields, type LinkPreviewFieldValues } from './link-preview-fields';

usePreviewBuckets();

let root: Root | undefined;
let container: HTMLDivElement | undefined;

const empty: LinkPreviewFieldValues = {
  previewMode: '',
  previewTitle: '',
  previewDescription: '',
  previewImageBucket: '',
  previewImageKey: '',
  previewVideoWidth: '',
  previewVideoHeight: '',
};
const noErrors = { title: null, image: null, videoWidth: null, videoHeight: null };

async function render(host: string, { fileIsImage = false, checking = false } = {}) {
  if (!container) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  }
  await act(async () => {
    root?.render(
      <TooltipProvider>
        <LinkPreviewFields
          values={empty}
          onChange={vi.fn<(patch: Partial<LinkPreviewFieldValues>) => void>()}
          errors={noErrors}
          fileIsImage={fileIsImage}
          maker={{
            file: { bucket: 'files', key: 'docs/report.pdf' },
            routePath: '/report',
            host,
            checking,
          }}
        />
      </TooltipProvider>,
    );
  });
}

const maker = () => document.querySelector('[data-testid="maker"]');

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container?.remove();
  root = undefined;
  container = undefined;
});

describe('the image maker in the Link preview section (v1.49.0)', () => {
  it('a domain with another background is a new maker: work drawn on the old one is dropped', async () => {
    await render('example.com');
    const first = maker()?.getAttribute('data-instance');
    expect(first).not.toBeNull();
    // Same background: the same maker, a made image kept
    await render('links.example.com');
    expect(maker()?.getAttribute('data-instance')).toBe(first);
    await render('secondary.example.net');
    expect(maker()?.getAttribute('data-instance')).not.toBe(first);
    expect(maker()?.getAttribute('data-host')).toBe('secondary.example.net');
  });

  it("is shown disabled when the route's file is an image, its reason in place of the note", async () => {
    await render('example.com', { fileIsImage: false });
    const before = maker()?.getAttribute('data-instance');
    expect(maker()?.getAttribute('data-file-is-image')).toBe('false');
    await render('example.com', { fileIsImage: true });
    expect(maker()?.getAttribute('data-file-is-image')).toBe('true');
    // A new instance: nothing made before the file was found to be an image is kept
    expect(maker()?.getAttribute('data-instance')).not.toBe(before);
    // The maker says why; the section's own note is not repeated
    expect(document.querySelector('[role="note"]')).toBeNull();
  });

  it('while the stored type is being read, the maker waits and is not told the file is an image', async () => {
    await render('example.com', { fileIsImage: true, checking: true });
    expect(maker()?.getAttribute('data-checking')).toBe('true');
    expect(maker()?.getAttribute('data-file-is-image')).toBe('false');
  });

  it('without a secure context the section keeps its own note for an image file', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    try {
      await render('example.com', { fileIsImage: true });
      expect(document.querySelector('[role="note"]')?.textContent).toContain(
        'This file is an image',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
