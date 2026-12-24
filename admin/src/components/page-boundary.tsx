import { Component, type ReactNode, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { PageCodeError } from '@/lib/page-code';

function subscribe(listener: () => void): () => void {
  window.addEventListener('online', listener);
  window.addEventListener('offline', listener);
  return () => {
    window.removeEventListener('online', listener);
    window.removeEventListener('offline', listener);
  };
}
const isOffline = () => navigator.onLine === false;

/** What is said: fixed texts, never the error's own. */
function textFor(error: unknown, offline: boolean, inPlace: boolean): [string, string] {
  if (error instanceof PageCodeError) {
    if (offline)
      return [
        'You are offline',
        'This page has not been loaded yet. Once you are connected, you can reload it here.',
      ];
    if (error.offline)
      return ['This page is not loaded yet', 'You were offline when you opened it. Reload it now.'];
    return [
      'This page has to be loaded again',
      'Most likely a new version of the dashboard is out. If something is still being saved, wait for that, then reload.',
    ];
  }
  const what = 'Something went wrong while it was drawn.';
  if (offline) return ['This page cannot be shown', `${what} Connect, then reload it here.`];
  return [
    'This page cannot be shown',
    `${what} Reload to try again.${inPlace ? ' If it happens again, tell us with the Feedback button.' : ''}`,
  ];
}

/**
 * Instead of the page. No reload by itself: something typed or a save under way may be
 * lost with it. None is offered offline either, where it would lose the whole
 * dashboard. The focus stays where it was; the alert is read out.
 */
function PageProblem({ error, inPlace }: { error: unknown; inPlace: boolean }) {
  const offline = useSyncExternalStore(subscribe, isOffline);
  const [title, text] = textFor(error, offline, inPlace);
  return (
    <div
      className={
        inPlace ? 'flex justify-center py-10' : 'flex min-h-screen items-center justify-center p-4'
      }
    >
      <Card className="w-full max-w-md" role="alert">
        <CardHeader>
          <h1 className="font-inter text-large font-semibold text-blue-950">{title}</h1>
          <CardDescription className="font-inter">{text}</CardDescription>
        </CardHeader>
        {!offline && (
          <CardContent>
            <Button className="font-inter" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </CardContent>
        )}
      </Card>
    </div>
  );
}

/**
 * Keeps an error from emptying the dashboard: React removes everything up to
 * the nearest boundary, and without one that is the whole page. Around the page inside
 * the layout (`inPlace`), so that the menu stays, with the path as its `key`, so that
 * another page starts afresh; and around the whole application for the rest.
 */
export class PageBoundary extends Component<
  { children: ReactNode; inPlace?: boolean },
  { failed: { error: unknown } | null }
> {
  override state: { failed: { error: unknown } | null } = { failed: null };

  static getDerivedStateFromError(error: unknown) {
    return { failed: { error } };
  }

  override render() {
    const { failed } = this.state;
    if (!failed) return this.props.children;
    return <PageProblem error={failed.error} inPlace={this.props.inPlace ?? false} />;
  }
}
