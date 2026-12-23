import { useQuery } from '@tanstack/react-query';
import { api, type BackupHealthResponse } from '@/lib/api-client';
import { retryReads } from '@/lib/query-retry';

// =============================================================================
// Query Keys
// =============================================================================

export const backupKeys = {
  all: ['backup'] as const,
  health: () => ['backup', 'health'] as const,
};

// =============================================================================
// Queries
// =============================================================================

/**
 * Fetch backup health status
 *
 * Automatically refreshes every 5 minutes and considers data stale after 1 minute.
 */
export function useBackupHealth() {
  return useQuery({
    queryKey: backupKeys.health(),
    queryFn: () => api.backup.health(),
    refetchInterval: 5 * 60 * 1000, // Refresh every 5 minutes
    staleTime: 60 * 1000, // Consider stale after 1 minute
    retry: retryReads(1), // Only retry once on failure
  });
}

export type {
  BackupFileStatus,
  HealthChecks,
  HealthIssue,
  LastBackupInfo,
  ManifestSummary,
} from '@/lib/api-client';
// Re-export types for convenience
export type { BackupHealthResponse };
