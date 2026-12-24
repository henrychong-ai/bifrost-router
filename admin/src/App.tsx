import { QueryClientProvider } from '@tanstack/react-query';
import { type ComponentType, lazy, Suspense } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router';
import { CommandPalette } from '@/components/command-palette';
import { AppLayout } from '@/components/layout';
import { PageBoundary } from '@/components/page-boundary';
import { Skeleton } from '@/components/ui/skeleton';
import { Toaster } from '@/components/ui/sonner';
import { FilterProvider } from '@/context';
import { CommandPaletteProvider, useRouteExpiry } from '@/hooks';
import { loadPageCode } from '@/lib/page-code';
import { queryClient } from '@/lib/query-client';

function lazyPage(loader: () => Promise<ComponentType>) {
  return lazy(async () => ({ default: await loadPageCode(loader) }));
}

// Every page is a route-level chunk. The layout, providers, and command
// palette stay eager; page-only libraries and components load on navigation.
const DashboardPage = lazyPage(async () => (await import('@/pages/dashboard')).DashboardPage);
const RoutesPage = lazyPage(async () => (await import('@/pages/routes')).RoutesPage);
const StoragePage = lazyPage(async () => (await import('@/pages/storage')).StoragePage);
const QrCodesPage = lazyPage(async () => (await import('@/pages/qr-codes')).QrCodesPage);
const GalleryPage = lazyPage(async () => (await import('@/pages/gallery')).GalleryPage);
const RedirectsPage = lazyPage(async () => (await import('@/pages/redirects')).RedirectsPage);
const ViewsPage = lazyPage(async () => (await import('@/pages/views')).ViewsPage);
const DownloadsPage = lazyPage(async () => (await import('@/pages/downloads')).DownloadsPage);
const ProxyPage = lazyPage(async () => (await import('@/pages/proxy')).ProxyPage);
const AuditPage = lazyPage(async () => (await import('@/pages/audit')).AuditPage);
const FeedbackPage = lazyPage(async () => (await import('@/pages/feedback')).FeedbackPage);
const McpPage = lazyPage(async () => (await import('@/pages/mcp')).McpPage);
const GuidePage = lazyPage(async () => (await import('@/pages/guide/guide')).default);
const ChangelogPage = lazyPage(async () => (await import('@/pages/changelog')).ChangelogPage);

function PageFallback() {
  return (
    <div className="space-y-4">
      <Skeleton className="h-9 w-64" />
      <Skeleton className="h-5 w-full max-w-3xl" />
      <Skeleton className="h-40 w-full" />
      <Skeleton className="h-40 w-full" />
    </div>
  );
}

function App() {
  // The route store's expiry refetch, registered once for the app's client
  // (v1.41.2), whatever pages are mounted
  useRouteExpiry(queryClient);
  return (
    <PageBoundary>
      <QueryClientProvider client={queryClient}>
        <FilterProvider>
          <CommandPaletteProvider>
            <BrowserRouter>
              <Suspense fallback={<PageFallback />}>
                <Routes>
                  <Route element={<AppLayout />}>
                    <Route path="/" element={<DashboardPage />} />
                    <Route path="/routes" element={<RoutesPage />} />
                    <Route path="/storage" element={<StoragePage />} />
                    <Route path="/qr-codes" element={<QrCodesPage />} />
                    <Route path="/gallery" element={<GalleryPage />} />
                    <Route path="/analytics/redirects" element={<RedirectsPage />} />
                    <Route path="/analytics/views" element={<ViewsPage />} />
                    <Route path="/analytics/downloads" element={<DownloadsPage />} />
                    <Route path="/analytics/proxy" element={<ProxyPage />} />
                    <Route path="/audit" element={<AuditPage />} />
                    <Route path="/feedback" element={<FeedbackPage />} />
                    <Route path="/integrations/mcp" element={<McpPage />} />
                    <Route path="/guide" element={<GuidePage />} />
                    <Route path="/changelog" element={<ChangelogPage />} />
                  </Route>
                </Routes>
              </Suspense>
              <CommandPalette />
            </BrowserRouter>
            <Toaster />
          </CommandPaletteProvider>
        </FilterProvider>
      </QueryClientProvider>
    </PageBoundary>
  );
}

export default App;
