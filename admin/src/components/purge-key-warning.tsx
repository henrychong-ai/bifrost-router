import { usePurgeCheck } from '@/hooks/use-storage';

/**
 * Says when no automatic cache purge can work. They run after the answer to a write, so
 * nothing else on the page would show it. Only a certain refusal is said, never an outage
 * of Cloudflare, and only while the last request was answered: an older answer may no
 * longer hold.
 */
export function PurgeKeyWarning() {
  const { data, isError } = usePurgeCheck();
  if (isError) return null;
  if (data?.status !== 'refused' && data?.status !== 'missing') return null;
  const zones = data.zones?.join(', ');
  return (
    <output
      data-testid="purge-key-warning"
      className="block rounded-md border border-amber-300 bg-amber-50 px-4 py-3 font-inter text-small text-amber-800"
    >
      <strong className="font-semibold">A changed file may not show at once.</strong>{' '}
      {data.status === 'missing' ? (
        <>
          The Worker has no key to clear Cloudflare&apos;s cache. Set its secret
          CLOUDFLARE_API_TOKEN.
        </>
      ) : (
        <>
          Cloudflare refuses to clear its cache{zones && ` for ${zones}`}. Set the Worker&apos;s
          secret CLOUDFLARE_API_TOKEN again, to a token with the permission Cache Purge for each of
          these zones, and check their zone ids.
        </>
      )}{' '}
      Until then visitors can get the old file from the cache until it expires.
    </output>
  );
}
