import { ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { type FilterState, FilterToolbar } from '@/components/filters';
import { TargetLink } from '@/components/target-link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useRedirectsFilters } from '@/context';
import { useClicks, useDebounce } from '@/hooks';
import {
  analyticsFiltersToSearchParams,
  parseAnalyticsFilterSearchParams,
} from '@/lib/analytics-filter-url';
import { waitingText } from '@/lib/unanswered';

function formatDate(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleString();
}

export function RedirectsPage() {
  const [offset, setOffset] = useState(0);
  const limit = 50;

  // Filter state from context (persists during navigation)
  const { filters: storedFilters, setFilters } = useRedirectsFilters();
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL wins on arrival, so a deep link lands on the filters it names.
  const filters = useMemo(
    () => parseAnalyticsFilterSearchParams(searchParams, storedFilters),
    [searchParams, storedFilters],
  );

  // Debounce search input
  const debouncedSearch = useDebounce(filters.search || '', 300);

  // Build query params for API
  const queryParams = useMemo(
    () => ({
      limit,
      offset,
      domain: filters.domain || undefined,
      days: filters.days || 1,
      country: filters.country || undefined,
      slug: debouncedSearch || undefined,
    }),
    [limit, offset, filters.domain, filters.days, filters.country, debouncedSearch],
  );

  const { data, isPending, isPaused, error } = useClicks(queryParams);

  // Handle filter changes - reset pagination when filters change
  const handleFilterChange = (newFilters: FilterState) => {
    setOffset(0);
    setFilters(newFilters);
    // Keep the URL in step so the view stays shareable and survives a reload.
    setSearchParams(analyticsFiltersToSearchParams(newFilters), { replace: true });
  };

  // Handle reset - reset pagination (FilterToolbar handles filter reset via onFiltersChange)
  const handleResetPagination = () => {
    setOffset(0);
  };

  // Check if any filters are active
  const hasActiveFilters = !!(
    filters.search ||
    filters.domain ||
    filters.country ||
    (filters.days && filters.days !== 1)
  );

  if (error) {
    return (
      <div className="space-y-6">
        <h1 className="text-huge font-inter font-bold text-blue-950">Redirects</h1>
        <Card className="border-destructive">
          <CardContent className="pt-6">
            <p className="text-destructive font-inter">Failed to load redirects: {error.message}</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const hasPrev = offset > 0;
  const hasNext = data?.meta.hasMore ?? false;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <h1 className="text-huge font-inter font-bold text-blue-950">Redirects</h1>
        <div className="h-1 flex-1 rounded-full gradient-accent-bar opacity-30" />
      </div>

      <FilterToolbar
        filters={filters}
        onFiltersChange={handleFilterChange}
        onReset={handleResetPagination}
        showReset={hasActiveFilters}
        searchPlaceholder="Search by slug..."
      />

      <Card className="border-border/50">
        <CardHeader>
          <CardTitle className="font-inter font-semibold text-blue-950">Redirect Log</CardTitle>
          <CardDescription className="font-inter">
            {isPending
              ? waitingText(isPaused)
              : `Showing ${data?.items.length || 0} of ${data?.meta.total || 0} redirects`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isPending ? (
            <div className="space-y-2">
              {Array.from({ length: 10 }, (_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="border-charcoal-100 bg-muted/30">
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Time
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Domain
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Slug
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Target
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Query
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Referrer
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        City
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Country
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Continent
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Colo
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Timezone
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        Protocol
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        User Agent
                      </TableHead>
                      <TableHead className="whitespace-nowrap font-inter font-semibold text-charcoal-700">
                        IP Address
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data?.items.map(click => (
                      <TableRow key={click.id} className="hover:bg-gold-50/50 transition-colors">
                        <TableCell className="text-small font-inter whitespace-nowrap">
                          {formatDate(click.createdAt)}
                        </TableCell>
                        <TableCell className="font-mono text-small whitespace-nowrap text-charcoal-600">
                          {click.domain}
                        </TableCell>
                        <TableCell className="font-mono text-small whitespace-nowrap font-medium text-blue-600">
                          {click.slug}
                        </TableCell>
                        <TableCell className="max-w-[200px]">
                          <TargetLink
                            target={click.targetUrl}
                            className="flex items-center gap-1 text-small"
                            linkClassName="text-blue-600 underline hover:text-blue-800 transition-colors"
                          >
                            <span className="truncate">{click.targetUrl}</span>
                            <ExternalLink className="h-3 w-3 flex-shrink-0" />
                          </TargetLink>
                        </TableCell>
                        <TableCell
                          className="font-mono text-small max-w-[150px] truncate text-charcoal-500"
                          title={click.queryString || ''}
                        >
                          {click.queryString || '-'}
                        </TableCell>
                        <TableCell className="max-w-[200px] truncate text-small font-inter text-charcoal-600">
                          {click.referrer || '-'}
                        </TableCell>
                        <TableCell className="text-small font-inter whitespace-nowrap">
                          {click.city || '-'}
                        </TableCell>
                        <TableCell className="text-small font-inter whitespace-nowrap font-medium">
                          {click.country || '-'}
                        </TableCell>
                        <TableCell className="text-small font-inter whitespace-nowrap text-charcoal-500">
                          {click.continent || '-'}
                        </TableCell>
                        <TableCell className="font-mono text-small whitespace-nowrap text-charcoal-500">
                          {click.colo || '-'}
                        </TableCell>
                        <TableCell className="text-small font-inter whitespace-nowrap text-charcoal-500">
                          {click.timezone || '-'}
                        </TableCell>
                        <TableCell className="font-mono text-small whitespace-nowrap text-charcoal-500">
                          {click.httpProtocol || '-'}
                        </TableCell>
                        <TableCell
                          className="max-w-[300px] truncate text-small font-inter text-charcoal-400"
                          title={click.userAgent || ''}
                        >
                          {click.userAgent || '-'}
                        </TableCell>
                        <TableCell className="font-mono text-small whitespace-nowrap text-charcoal-400">
                          {click.ipAddress || '-'}
                        </TableCell>
                      </TableRow>
                    ))}
                    {(!data?.items || data.items.length === 0) && (
                      <TableRow>
                        <TableCell
                          colSpan={14}
                          className="text-center text-muted-foreground font-inter"
                        >
                          No redirects recorded
                        </TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              {data && data.meta.total > limit && (
                <div className="flex items-center justify-between pt-4 border-t border-border/30 mt-4">
                  <div className="text-small text-muted-foreground font-inter">
                    Showing {offset + 1} - {Math.min(offset + limit, data.meta.total)} of{' '}
                    {data.meta.total}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setOffset(Math.max(0, offset - limit))}
                      disabled={!hasPrev}
                      className="font-inter hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-colors"
                    >
                      <ChevronLeft className="h-4 w-4" />
                      Previous
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setOffset(offset + limit)}
                      disabled={!hasNext}
                      className="font-inter hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-colors"
                    >
                      Next
                      <ChevronRight className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
