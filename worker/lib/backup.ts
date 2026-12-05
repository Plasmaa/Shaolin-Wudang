import type { Env } from '../env';

/**
 * Nightly full-database backup to R2 `backups/YYYY-MM-DD.json.gz` (Unit F implements it).
 * Never deletes old backups.
 */
export async function runBackup(_env: Env): Promise<{ key: string } | null> {
  return null;
}
