import { todayDhaka } from '../../shared/dates';
import type { Env } from '../env';

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const CHUNK_SIZE = 1000;

const EXCLUDED_TABLES = new Set([
  'd1_migrations',
  'session',
  'login_attempt',
  'order_attempt',
  'change_log',
]);

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function dhakaTimeStamp(now = Date.now()): { date: string; hhmmss: string } {
  const date = todayDhaka(now);
  const hhmmss = new Date(now + DHAKA_OFFSET_MS)
    .toISOString()
    .slice(11, 19)
    .replace(/:/g, '');
  return { date, hhmmss };
}

async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

async function pickBackupKey(bucket: R2Bucket, now = Date.now()): Promise<string> {
  const { date, hhmmss } = dhakaTimeStamp(now);
  const primary = `backups/${date}.json.gz`;
  if ((await bucket.head(primary)) === null) {
    return primary;
  }
  const timed = `backups/${date}-${hhmmss}.json.gz`;
  if ((await bucket.head(timed)) === null) {
    return timed;
  }
  let seq = 1;
  while (true) {
    const candidate = `backups/${date}-${hhmmss}-${seq}.json.gz`;
    if ((await bucket.head(candidate)) === null) {
      return candidate;
    }
    seq += 1;
  }
}

export interface BackupResult {
  key: string;
  size: number;
  rows: number;
}

/**
 * Full-database backup to R2 `backups/YYYY-MM-DD.json.gz` (or `-HHmmss` if today's key exists).
 * Never deletes or overwrites old backups.
 */
export async function runBackup(env: Env): Promise<BackupResult> {
  const { results: tableMeta } = await env.DB
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE 'sqlite_%'
         AND name NOT LIKE '_cf_%'
       ORDER BY name ASC`,
    )
    .all<{ name: string }>();

  const tableNames = tableMeta
    .map((r) => r.name)
    .filter((name) => !EXCLUDED_TABLES.has(name));

  const tables: Record<string, Record<string, unknown>[]> = {};
  let totalRows = 0;

  for (const name of tableNames) {
    const quoted = quoteIdent(name);
    const rows: Record<string, unknown>[] = [];
    let offset = 0;

    while (true) {
      const { results } = await env.DB
        .prepare(`SELECT * FROM ${quoted} LIMIT ? OFFSET ?`)
        .bind(CHUNK_SIZE, offset)
        .all<Record<string, unknown>>();
      rows.push(...results);
      if (results.length < CHUNK_SIZE) break;
      offset += CHUNK_SIZE;
    }

    tables[name] = rows;
    totalRows += rows.length;
  }

  const payload = JSON.stringify({
    version: 1,
    created_at: new Date().toISOString(),
    tables,
  });

  const bytes = await gzipText(payload);
  const key = await pickBackupKey(env.PHOTOS);

  await env.PHOTOS.put(key, bytes, {
    httpMetadata: { contentType: 'application/gzip' },
    customMetadata: {
      tables: String(tableNames.length),
      rows: String(totalRows),
    },
  });

  return {
    key,
    size: bytes.byteLength,
    rows: totalRows,
  };
}
