import type { GallerySettings } from '@bifrost/shared';
import { Eye, Loader2 } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { GalleryPreviewDialog } from '@/components/gallery-preview-dialog';
import { ReadFailure } from '@/components/read-failure';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { type SupportedDomain, useRoutesFilters } from '@/context';
import { useGalleries, useUpdateGallerySettings } from '@/hooks/use-gallery';
import { useReadError } from '@/hooks/use-read-error';
import type { Gallery } from '@/lib/api-client';
import { isUncertainAnswer } from '@/lib/api-error';

type Setting = keyof GallerySettings;

/** What a visitor to the domain's root gets now, in a word and a sentence. */
function galleryState(gallery: Gallery): { label: string; live: boolean; text: string } {
  const { domain, settings, rootLinkEnabled, links, omitted, pending } = gallery;
  if (!settings.enabled) {
    return { label: 'Off', live: false, text: `Visitors to ${domain} do not get this page.` };
  }
  if (rootLinkEnabled) {
    return {
      label: 'Hidden',
      live: false,
      text: `The link at / answers ${domain}, so visitors do not get this page. Disable or delete that link to show it.`,
    };
  }
  if (links.length === 0) {
    return {
      label: 'Empty',
      live: false,
      text:
        omitted + pending > 0
          ? 'The links for this page cannot be shown right now, so visitors are sent to the website.'
          : 'No link is on this page yet, so visitors are sent to the website.',
    };
  }
  return { label: 'Live', live: true, text: `Anyone can open this page at https://${domain}/.` };
}

/** What switching a setting on does, for the question asked first. */
const TURN_ON: Partial<Record<Setting, (domain: string) => { title: string; text: string }>> = {
  enabled: domain => ({
    title: `Show the gallery at ${domain}?`,
    text: 'Anyone who opens the domain will see the page with every link marked for it.',
  }),
  indexable: domain => ({
    title: `Let search engines list ${domain}?`,
    text: 'Search engines may then show the page and its links. A page taken out later can stay in their results for some time.',
  }),
};

function SettingRow({
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  help: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="space-y-0.5">
        <Label htmlFor={id} className="font-inter font-medium text-charcoal-700">
          {label}
        </Label>
        <p id={`${id}-help`} className="font-inter text-tiny text-muted-foreground">
          {help}
        </p>
      </div>
      <Switch
        id={id}
        aria-describedby={`${id}-help`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </div>
  );
}

function GalleryCard({ gallery, onPreview }: { gallery: Gallery; onPreview: () => void }) {
  const { setFilters } = useRoutesFilters();
  const update = useUpdateGallerySettings();
  const [asking, setAsking] = useState<Setting | null>(null);
  const { domain, settings, links, omitted, pending } = gallery;
  const state = galleryState(gallery);
  const question = asking ? TURN_ON[asking]?.(domain) : undefined;

  const save = (setting: Setting, value: boolean) =>
    update.mutate(
      { domain, changes: { [setting]: value } },
      {
        onSuccess: () => toast.success(`Saved for ${domain}`),
        onError: error =>
          toast.error(
            isUncertainAnswer(error)
              ? 'Could not confirm the change: it may have gone through. The switches are reloading.'
              : `Nothing was changed: ${error.message}`,
          ),
      },
    );
  // On is asked first, off is done at once
  const change = (setting: Setting) => (value: boolean) =>
    value && TURN_ON[setting] ? setAsking(setting) : save(setting, value);
  const locked = update.isPending;

  return (
    <section aria-label={domain}>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 font-mono text-base text-blue-950">
              {domain}
              <Badge
                variant="outline"
                className={
                  state.live
                    ? 'border-green-200 bg-green-100 font-inter text-green-800'
                    : 'font-inter'
                }
              >
                {state.label}
              </Badge>
            </CardTitle>
            <p className="font-inter text-small text-charcoal-600">{state.text}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={onPreview}
            aria-label={`Preview ${domain}`}
          >
            <Eye className="size-4" /> Preview
          </Button>
        </CardHeader>
        <CardContent className="grid gap-6 md:grid-cols-2">
          <div className="space-y-4">
            <SettingRow
              label="Show the page"
              help={`The gallery answers ${domain}.`}
              checked={settings.enabled}
              disabled={locked}
              onChange={change('enabled')}
            />
            <SettingRow
              label="Allow search engines"
              help="Off: the page asks search engines not to list it."
              checked={settings.indexable}
              disabled={locked}
              onChange={change('indexable')}
            />
          </div>
          <div>
            <h3 className="font-inter text-small font-medium text-charcoal-700">
              Links of this page ({links.length + omitted + pending})
            </h3>
            {links.length === 0 ? (
              <p className="mt-2 font-inter text-small text-muted-foreground">
                {omitted + pending > 0 ? (
                  'None can be shown right now.'
                ) : (
                  <>
                    None. Open a link on the <Link to="/routes">Routes</Link> page and switch on
                    "Show in the link gallery". A marked link is left out while it is disabled, or
                    when its target is private or carries a credential.
                  </>
                )}
              </p>
            ) : (
              <ol className="mt-2 max-h-56 space-y-1 overflow-y-auto">
                {links.map(link => (
                  <li key={link.path} className="font-inter text-small">
                    <Link
                      to="/routes"
                      onClick={() =>
                        setFilters({ domain: domain as SupportedDomain, search: link.path })
                      }
                      className="text-blue-700 underline-offset-2 hover:underline"
                    >
                      {link.title}
                    </Link>{' '}
                    <span className="font-mono text-tiny text-muted-foreground">{link.path}</span>
                    {link.featured && (
                      <span className="text-tiny text-muted-foreground"> · Start here</span>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {pending > 0 && (
              <p className="mt-2 font-inter text-small text-muted-foreground">
                {pending} {pending === 1 ? 'link is' : 'links are'} being updated and not shown for
                now. This settles by itself, normally within the hour.
              </p>
            )}
            {omitted > 0 && (
              <p role="alert" className="mt-2 font-inter text-small text-destructive">
                The page is full: {omitted} more marked {omitted === 1 ? 'link is' : 'links are'}{' '}
                not shown.
              </p>
            )}
          </div>
        </CardContent>
        <AlertDialog open={question !== undefined} onOpenChange={open => !open && setAsking(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{question?.title}</AlertDialogTitle>
              <AlertDialogDescription>{question?.text}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => asking && save(asking, true)}>
                Switch on
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </Card>
    </section>
  );
}

/** Link Gallery: each domain's public page, its switches and its preview. */
export function GalleryPage() {
  const read = useGalleries();
  const { data: galleries, isFetching, isPending, refetch } = read;
  const error = useReadError(read, 'galleries');
  const [previewed, setPreviewed] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <h1 className="font-inter text-huge font-bold text-blue-950">Link Gallery</h1>
        <div className="gradient-accent-bar h-1 flex-1 rounded-full opacity-30" />
      </div>
      <p className="max-w-3xl font-inter text-small text-charcoal-600">
        A gallery is one public page at the root of a link domain. It lists only the links you have
        marked for it.
      </p>
      {error && (
        <ReadFailure
          what="The link galleries"
          error={error}
          onRetry={() => void refetch()}
          retrying={isFetching}
        />
      )}
      {isPending && !error && (
        <output aria-label="Loading galleries" className="flex justify-center py-10">
          <Loader2 className="size-5 animate-spin text-muted-foreground" />
        </output>
      )}
      {galleries?.length === 0 && (
        <p className="max-w-3xl rounded-md border px-4 py-3 font-inter text-small text-charcoal-600">
          No domain can have a gallery yet. Whoever deploys this router names the domains in{' '}
          <code className="font-mono">GALLERY_SITES</code> (
          <code className="font-mono">shared/src/gallery-config.ts</code>), each with its name,
          colours and website.
        </p>
      )}
      {galleries?.map(gallery => (
        <GalleryCard
          key={gallery.domain}
          gallery={gallery}
          onPreview={() => setPreviewed(gallery.domain)}
        />
      ))}
      <GalleryPreviewDialog domain={previewed} onClose={() => setPreviewed(null)} />
    </div>
  );
}
