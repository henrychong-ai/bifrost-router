import type { Bindings } from '../types';
import { errorName } from '../utils/error-name';
import { BACKUP_BUCKET_NOT_CONFIGURED, backupArchiveKey } from './constants';
import { CLOCK_ALLOWANCE_MS, dayOf, dueAt } from './days';
import {
  BACKUP_ERRORS,
  BACKUP_FAILED_GENERIC,
  BackupIntegrityError,
  fixedBackupFailure,
} from './integrity';
import { ArchiveExistsError, backupKV } from './kv';
import { writeManifest } from './manifest';
import { completeNight } from './night';
import { isStored } from './store';
import { withTimeLimits } from './time-limit';
import type { BackupManifest, BackupResult, BackupStep, KVBackupResult } from './types';

/**
 * Handle scheduled backup event
 *
 * Orchestrates the backup process:
 * 1. Backup KV routes (all domains): verify the archive in memory, then create it once
 * 2. Create the manifest file
 *
 * It does nothing before the night is due, less 5 minutes, and it only ever creates
 * (v1.62.0): the first archive stored for a night stays, and a run that finds one reads
 * and verifies it, and only makes the manifest it may lack (`completeNight`).
 *
 * D1 analytics are NOT backed up here — Cloudflare D1 Time Travel
 * provides automatic 30-day point-in-time recovery.
 *
 * Nothing here removes a backup: they are kept until somebody deletes them, or a lifecycle
 * rule of the bucket does (docs/backup-restore.md).
 *
 * @param env - Worker environment bindings
 * @param scheduledTime - When the cron was due (ms). It names the backup, so a
 *   run that starts after midnight UTC still stores the day it belongs to. Now,
 *   when left out
 * @returns Backup result with manifest or error
 */
export async function handleScheduled(
  env: Bindings,
  scheduledTime?: number,
): Promise<BackupResult> {
  const startTime = Date.now();
  const date = dayOf(scheduledTime ?? startTime);
  // The step under way: with the error's class, all that a failure logs
  let step: BackupStep = 'list';

  try {
    // Verify BACKUP_BUCKET is configured
    if (!env.BACKUP_BUCKET) {
      return {
        success: false,
        error: BACKUP_BUCKET_NOT_CONFIGURED,
        duration: Date.now() - startTime,
      };
    }

    // Before anything is read: what it would store takes the name of the real backup
    if (startTime < dueAt(date) - CLOCK_ALLOWANCE_MS) {
      throw new BackupIntegrityError(BACKUP_ERRORS.notDue);
    }

    const bucket = withTimeLimits(env.BACKUP_BUCKET);
    const archiveKey = backupArchiveKey(date);
    let kvResult: KVBackupResult | null = null;
    // Null: R2 did not say. The run goes on then, since it only ever creates
    if (!(await isStored(bucket, archiveKey))) {
      // Step 1: Backup KV routes. backupKV verifies the archive in memory, then
      // creates it once with its SHA-256 and record count. A failure throws
      // here having written nothing.
      console.log(`[Backup] Starting KV backup for ${date}`);
      try {
        kvResult = await backupKV(env.ROUTES, bucket, date, undefined, next => {
          step = next;
        });
      } catch (error) {
        // Stored by another run since that look, or by this run's own write whose answer
        // was lost. What this one failed with, a fault in KV for one, does not matter to a
        // night that has its archive, so it looks again, whatever the first look said
        if (!(error instanceof ArchiveExistsError || (await isStored(bucket, archiveKey)))) {
          throw error;
        }
      }
    }

    let manifest: BackupManifest;
    if (kvResult) {
      console.log(`[Backup] KV backup complete: ${kvResult.totalRoutes} routes`);
      // Step 2: Create the manifest that certifies the verified archive. If this
      // fails, the stored archive is still verified and carries its own counts:
      // health is CRITICAL (manifest missing) until another run of that night
      // makes the manifest from it.
      step = 'manifest';
      // By the rule for a stored night, or the next look would refuse what this run says is good
      if (kvResult.isEarly) throw new BackupIntegrityError(BACKUP_ERRORS.storedEarly);
      const { isEarly: _isEarly, ...kv } = kvResult;
      manifest = await writeManifest(bucket, date, kv, {
        ...kvResult,
        date,
        routeCount: kvResult.totalRoutes,
        records: kvResult.totalRoutes,
      });
      // The date, never the object key (v1.47.0)
      console.log(`[Backup] Manifest written for ${date}`);
    } else {
      step = 'check';
      console.log(`[Backup] ${date} already has its archive: nothing stored over it`);
      manifest = await completeNight(bucket, date, next => {
        step = next;
      });
    }

    return {
      success: true,
      manifest,
      duration: Date.now() - startTime,
    };
  } catch (error) {
    // The result carries fixed text only (v1.37.1): it becomes the cron's
    // rejection and log line in src/index.ts, and a raw error can quote a
    // stored value. Any other error (a KV or R2 API failure, say) becomes
    // BACKUP_FAILED_GENERIC and is logged here, once, by its class only
    // (v1.39.0): a message can quote a key, a stored value or the text a
    // parser failed on.
    const failure = fixedBackupFailure(error);
    if (failure === BACKUP_FAILED_GENERIC) {
      console.error(`[Backup] Platform error at step ${step}: ${errorName(error)}`);
    }
    return {
      success: false,
      error: failure,
      duration: Date.now() - startTime,
    };
  }
}
