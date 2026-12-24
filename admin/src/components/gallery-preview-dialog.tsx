import { Loader2, type LucideIcon, Monitor, Moon, Smartphone, Sun } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useGalleryPreview } from '@/hooks/use-gallery';
import { type GalleryColourMode, galleryPreviewDocument } from '@/lib/gallery-preview';

/** One choice of the preview: width or colour mode. */
function Option({
  label,
  Icon,
  active,
  onClick,
}: {
  label: string;
  Icon: LucideIcon;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant={active ? 'default' : 'outline'}
      aria-pressed={active}
      onClick={onClick}
    >
      <Icon className="size-4" /> {label}
    </Button>
  );
}

/**
 * The page a domain would serve, as the Worker drew it, in a frame
 * without scripts or access to the dashboard. Its links open in a new tab.
 */
export function GalleryPreviewDialog({
  domain,
  onClose,
}: {
  domain: string | null;
  onClose: () => void;
}) {
  const { data, error, isFetching } = useGalleryPreview(domain);
  const [phone, setPhone] = useState(false);
  const [mode, setMode] = useState<GalleryColourMode>('light');
  return (
    <Dialog open={domain !== null} onOpenChange={open => !open && onClose()}>
      <DialogContent className="flex h-[92vh] w-[96vw] max-w-[1200px] flex-col sm:max-w-[1200px]">
        <DialogHeader>
          <DialogTitle className="font-inter">Preview of {domain}</DialogTitle>
          <DialogDescription className="font-inter">
            {data?.sample
              ? 'No link is marked for this gallery yet, so the page shows samples. Visitors do not see them.'
              : 'The page visitors get while the gallery is switched on.'}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Option label="Desktop" Icon={Monitor} active={!phone} onClick={() => setPhone(false)} />
          <Option label="Phone" Icon={Smartphone} active={phone} onClick={() => setPhone(true)} />
          <span className="w-4" />
          <Option
            label="Light"
            Icon={Sun}
            active={mode === 'light'}
            onClick={() => setMode('light')}
          />
          <Option
            label="Dark"
            Icon={Moon}
            active={mode === 'dark'}
            onClick={() => setMode('dark')}
          />
        </div>
        {data && !isFetching ? (
          <iframe
            title={`Gallery page of ${data.domain}`}
            srcDoc={galleryPreviewDocument(data.html, mode)}
            sandbox="allow-popups allow-popups-to-escape-sandbox"
            className="mx-auto min-h-0 flex-1 rounded-md border bg-white"
            style={{ width: phone ? 390 : '100%', maxWidth: '100%' }}
          />
        ) : error ? (
          <p role="alert" className="font-inter text-small text-destructive">
            The page could not be loaded: {error.message}
          </p>
        ) : (
          <output aria-label="Loading the page" className="flex justify-center py-10">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </output>
        )}
      </DialogContent>
    </Dialog>
  );
}
