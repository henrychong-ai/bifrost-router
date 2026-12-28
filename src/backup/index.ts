/**
 * Bifrost Backup System
 *
 * Automated daily backups of KV routes to R2.
 * Triggered by Cloudflare Workers cron at 8 PM UTC.
 *
 * Backup structure:
 *   daily/YYYYMMDD/
 *     manifest.json      - Backup metadata and file listing
 *     kv-routes.ndjson.gz - All KV routes (compressed NDJSON)
 *
 * Retention: until somebody deletes them, or a lifecycle rule of the bucket does
 * (docs/backup-restore.md).
 *
 * D1 analytics are covered by Cloudflare D1 Time Travel (30-day PITR).
 */

export { gzipCompress } from './compress';
export { checkBackupHealth } from './health';
export type {
  ArchiveInfo,
  BackupAgeStatus,
  BackupFileStatus,
  BackupHealthResponse,
  HealthCheckConfig,
  HealthChecks,
  HealthIssue,
  HealthStatus,
  LastBackupInfo,
  ManifestSummary,
} from './health-schemas';
export { DEFAULT_HEALTH_CONFIG } from './health-schemas';
export { backupKV } from './kv';
export { writeManifest } from './manifest';
export { notifyBackupOutcome } from './notifications';
export { handleScheduled } from './scheduled';
export type { BackupManifest, BackupResult, KVBackupResult } from './types';
