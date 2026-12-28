import { z } from 'zod';

/**
 * The backup health answer (`GET /api/backups/health`), defined once
 * (v1.38.0): the Worker builds it (`src/backup/health.ts`) and the dashboard
 * validates it (`admin/src/lib/api-client.ts`) with these same schemas, so
 * the two can no longer drift apart.
 */

/**
 * Status of a single backup file
 */
export const BackupFileStatusSchema = z.object({
  /** R2 object key */
  key: z.string(),
  /** File size in bytes */
  size: z.number(),
  /** Whether the file exists */
  exists: z.boolean(),
  /**
   * `present`, `missing`, or `unknown` when R2 failed to answer for it
   * (v1.40.0; absent from an older Worker). An unknown file is not missing,
   * but it leaves `filesComplete` false.
   */
  state: z.enum(['present', 'missing', 'unknown']).optional(),
});

export type BackupFileStatus = z.infer<typeof BackupFileStatusSchema>;

/**
 * Health status levels
 */
export const HealthStatusSchema = z.enum(['healthy', 'warning', 'critical']);

export type HealthStatus = z.infer<typeof HealthStatusSchema>;

/**
 * Backup age status
 */
export const BackupAgeStatusSchema = z.enum(['ok', 'warning', 'critical']);

export type BackupAgeStatus = z.infer<typeof BackupAgeStatusSchema>;

/**
 * Issue severity
 */
export const IssueSeveritySchema = z.enum(['warning', 'critical']);

export type IssueSeverity = z.infer<typeof IssueSeveritySchema>;

/**
 * Health check issue
 */
export const HealthIssueSchema = z.object({
  /** Issue severity */
  severity: IssueSeveritySchema,
  /** Human-readable issue description */
  message: z.string(),
});

export type HealthIssue = z.infer<typeof HealthIssueSchema>;

/**
 * Manifest summary for health response
 */
export const ManifestSummarySchema = z.object({
  /** Manifest schema version */
  version: z.string(),
  /** KV backup summary */
  kv: z.object({
    /** Total routes backed up */
    totalRoutes: z.number(),
    /** Domains included in backup */
    domains: z.array(z.string()),
  }),
});

export type ManifestSummary = z.infer<typeof ManifestSummarySchema>;

/** The latest archive as verified. */
export const ArchiveInfoSchema = z.object({
  /** Records the archive holds (its own `routeCount`, or the manifest's for a legacy archive) */
  records: z.number(),
  /** Inflated NDJSON size in bytes */
  inflatedBytes: z.number(),
});

export type ArchiveInfo = z.infer<typeof ArchiveInfoSchema>;

/**
 * What the latest run left out of its archive (v1.40.0), read from the
 * archive's own metadata (`source: 'archive'`), or from the manifest for an
 * archive written before v1.40.0 (`source: 'manifest'`).
 */
export const SkippedRecordsSchema = z.object({
  source: z.enum(['archive', 'manifest']),
  /** Values that are not JSON (a warning) */
  notJson: z.number(),
  /** Single records over MAX_RECORD_LINE_BYTES (critical) */
  overLineLimit: z.number(),
  /** Records with a number too large to keep (a warning; v1.62.0, absent before) */
  largeNumber: z.number().optional(),
  /**
   * Up to 50 of their keys, from the manifest of the same run only. Key
   * names, never a value.
   */
  overLineLimitKeys: z.array(z.string()).optional(),
});

export type SkippedRecords = z.infer<typeof SkippedRecordsSchema>;

/**
 * Last backup information
 */
export const LastBackupInfoSchema = z.object({
  /** Backup date in YYYYMMDD format */
  date: z.string(),
  /** Backup timestamp in ISO format */
  timestamp: z.string(),
  /** Hours since backup was created */
  ageHours: z.number(),
  /** Manifest summary (null if manifest couldn't be parsed) */
  manifest: ManifestSummarySchema.nullable(),
  /** Status of individual backup files */
  files: z.array(BackupFileStatusSchema),
  /**
   * The archive as read back and verified; null when it was not verified or
   * verification failed. Always sent (the dashboard's earlier copy also
   * accepted it absent; there is one definition now).
   */
  archive: ArchiveInfoSchema.nullable(),
  /** What the run skipped (v1.40.0; absent from an older Worker) */
  skipped: SkippedRecordsSchema.nullable().optional(),
});

export type LastBackupInfo = z.infer<typeof LastBackupInfoSchema>;

/**
 * Health check results
 */
export const HealthChecksSchema = z.object({
  /** Whether any backup exists */
  backupExists: z.boolean(),
  /** Backup age status */
  backupAge: BackupAgeStatusSchema,
  /** Whether manifest is valid JSON */
  manifestValid: z.boolean(),
  /** Whether all expected files exist */
  filesComplete: z.boolean(),
  /** Whether route count is within expected range */
  routeCountOk: z.boolean(),
  /**
   * Whether the archive's content was read back and verified (v1.40.0;
   * absent from an older Worker). False when R2 could not deliver it, which
   * health reports as a warning, or when verification failed (critical).
   */
  contentVerified: z.boolean().optional(),
});

export type HealthChecks = z.infer<typeof HealthChecksSchema>;

/**
 * A run of days, both ends included, without a usable daily backup:
 * `missing` (none stored, and a later one was), `late` (due, and none stored
 * since), `incomplete` (no manifest, which is written last: the run was cut
 * short) or `unusable` (v1.62.0: its two files do not belong together, one is damaged or
 * missing, or the archive was stored before it was due).
 */
export const MissedBackupsSchema = z.object({
  /** First day, YYYYMMDD */
  from: z.string(),
  /** Last day, YYYYMMDD */
  to: z.string(),
  days: z.number(),
  state: z.enum(['missing', 'late', 'incomplete', 'unusable']),
});

export type MissedBackups = z.infer<typeof MissedBackupsSchema>;

/**
 * Complete backup health response
 */
export const BackupHealthResponseSchema = z.object({
  /** Overall health status */
  status: HealthStatusSchema,
  /** Timestamp of this health check */
  timestamp: z.string(),
  /** Information about the latest backup (null if none found) */
  lastBackup: LastBackupInfoSchema.nullable(),
  /** List of issues found */
  issues: z.array(HealthIssueSchema),
  /** Individual check results */
  checks: HealthChecksSchema,
  /**
   * The days without a usable backup, oldest first, each an issue too. Absent
   * where no daily backup is scheduled, when no backup was found, and from an
   * older Worker.
   */
  missedBackups: z.array(MissedBackupsSchema).optional(),
  /**
   * The day whose backup is being written right now (YYYYMMDD). `lastBackup` is
   * then the one before it. Absent otherwise.
   */
  backupInProgress: z.string().optional(),
  /**
   * False where no daily backup is scheduled (development); absent otherwise.
   * An empty bucket or an old backup is not a fault there.
   */
  dailyBackupScheduled: z.boolean().optional(),
});

export type BackupHealthResponse = z.infer<typeof BackupHealthResponseSchema>;
