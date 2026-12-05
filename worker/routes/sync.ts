import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { parse } from '../lib/http';

const SYNCED_TABLES = [
  'student',
  'party',
  'belt',
  'belt_promotion',
  'fee_pause',
  'charge',
  'txn',
  'category',
  'product',
  'stock_move',
  'sale',
  'sale_item',
  'attendance',
  'setting',
  'student_document',
  'shop_order',
  'shop_order_item',
  'product_image',
] as const;

type SyncedTable = (typeof SYNCED_TABLES)[number];
const SYNCED_TABLE_SET = new Set<string>(SYNCED_TABLES);

const CHUNK_SIZE = 90;
const ATTENDANCE_CHUNK_SIZE = 45; // 2 bind parameters per attendance key
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

const pullQuerySchema = z.object({
  since: z.preprocess(
    (v) => (v === '' || v === undefined ? 0 : v),
    z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  ),
});

async function fetchRowsByKeys(
  db: D1Database,
  tbl: SyncedTable,
  rowIds: string[],
): Promise<unknown[]> {
  const rows: unknown[] = [];

  if (tbl === 'attendance') {
    const pairs: Array<[number, string]> = [];
    for (const key of rowIds) {
      const sep = key.indexOf('|');
      if (sep <= 0) continue;
      pairs.push([Number(key.slice(0, sep)), key.slice(sep + 1)]);
    }
    for (let i = 0; i < pairs.length; i += ATTENDANCE_CHUNK_SIZE) {
      const chunk = pairs.slice(i, i + ATTENDANCE_CHUNK_SIZE);
      const conds = chunk.map(() => '(student_id = ? AND date = ?)').join(' OR ');
      const params: Array<number | string> = [];
      for (const [studentId, date] of chunk) {
        params.push(studentId, date);
      }
      const { results } = await db
        .prepare(`SELECT * FROM attendance WHERE ${conds}`)
        .bind(...params)
        .all();
      rows.push(...results);
    }
    return rows;
  }

  if (tbl === 'setting') {
    for (let i = 0; i < rowIds.length; i += CHUNK_SIZE) {
      const chunk = rowIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await db
        .prepare(`SELECT * FROM setting WHERE key IN (${placeholders})`)
        .bind(...chunk)
        .all();
      rows.push(...results);
    }
    return rows;
  }

  for (let i = 0; i < rowIds.length; i += CHUNK_SIZE) {
    const chunk = rowIds.slice(i, i + CHUNK_SIZE).map((id) => Number(id));
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(`SELECT * FROM "${tbl}" WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all();
    rows.push(...results);
  }
  return rows;
}

const r = new Hono<AppEnv>();

r.get('/sync/pull', async (c) => {
  const { since } = parse(pullQuerySchema, { since: c.req.query('since') });
  const db = c.env.DB;

  // Opportunistic prune at most once per request; indexed on change_log(at).
  const cutoff = Date.now() - NINETY_DAYS_MS;
  await db.prepare('DELETE FROM change_log WHERE at < ?').bind(cutoff).run();

  const stats = await db
    .prepare('SELECT MIN(seq) AS min_seq, COALESCE(MAX(seq), 0) AS max_seq FROM change_log')
    .first<{ min_seq: number | null; max_seq: number }>();

  const minSeq = stats?.min_seq ?? null;
  const isFull = since === 0 || minSeq === null || since < minSeq - 1;

  if (isFull) {
    const batchResults = await db.batch([
      db.prepare('SELECT COALESCE(MAX(seq), 0) AS max_seq FROM change_log'),
      ...SYNCED_TABLES.map((tbl) => db.prepare(`SELECT * FROM "${tbl}"`)),
    ]);

    const maxRow = batchResults[0].results[0] as { max_seq: number } | undefined;
    const cursor = Number(maxRow?.max_seq ?? 0);
    const tables: Record<string, unknown[]> = {};
    for (let i = 0; i < SYNCED_TABLES.length; i++) {
      tables[SYNCED_TABLES[i]] = batchResults[i + 1].results;
    }

    return c.json({
      cursor,
      full: true,
      tables,
      deletes: [],
    });
  }

  const cursor = Number(stats?.max_seq ?? 0);
  const { results: changes } = await db
    .prepare(
      `SELECT tbl, row_id, op
       FROM (
         SELECT tbl, row_id, op,
                ROW_NUMBER() OVER (PARTITION BY tbl, row_id ORDER BY seq DESC) AS rn
         FROM change_log
         WHERE seq > ? AND seq <= ?
       )
       WHERE rn = 1`,
    )
    .bind(since, cursor)
    .all<{ tbl: string; row_id: string; op: 'upsert' | 'delete' }>();

  const upsertsByTable = new Map<SyncedTable, string[]>();
  const deletes: Array<{ tbl: string; row_id: string }> = [];

  for (const row of changes) {
    if (!SYNCED_TABLE_SET.has(row.tbl)) continue;
    if (row.op === 'delete') {
      deletes.push({ tbl: row.tbl, row_id: row.row_id });
    } else {
      const tbl = row.tbl as SyncedTable;
      const list = upsertsByTable.get(tbl);
      if (list) list.push(row.row_id);
      else upsertsByTable.set(tbl, [row.row_id]);
    }
  }

  const tables: Record<string, unknown[]> = {};
  for (const [tbl, rowIds] of upsertsByTable.entries()) {
    if (rowIds.length === 0) continue;
    const rows = await fetchRowsByKeys(db, tbl, rowIds);
    if (rows.length > 0) {
      tables[tbl] = rows;
    }
  }

  return c.json({
    cursor,
    full: false,
    tables,
    deletes,
  });
});

export default r;
