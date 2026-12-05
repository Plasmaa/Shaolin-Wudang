import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { err, parse } from '../lib/http';
import { restoreTrash, type TrashPayload } from '../lib/trash';

const r = new Hono<AppEnv>();

const listQuerySchema = z.object({
  status: z.preprocess(
    (v) => (v === '' || v === undefined ? 'deleted' : v),
    z.enum(['deleted', 'restored', 'all']),
  ),
});

interface TrashDbRow {
  id: number;
  kind: string;
  label: string;
  payload: string;
  deleted_at: string;
  restored_at: string | null;
}

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function extractCounts(rawPayload: string): Record<string, number> {
  const counts: Record<string, number> = {};
  try {
    const parsed = JSON.parse(rawPayload) as TrashPayload;
    if (!parsed?.rows || typeof parsed.rows !== 'object') return counts;
    for (const [table, rows] of Object.entries(parsed.rows)) {
      if (Array.isArray(rows) && rows.length > 0) {
        counts[table] = rows.length;
      }
    }
  } catch {
    // Ignore malformed payload when building summary counts
  }
  return counts;
}

r.get('/trash', async (c) => {
  const { status } = parse(listQuerySchema, { status: c.req.query('status') });

  let where = '';
  if (status === 'deleted') {
    where = 'WHERE restored_at IS NULL';
  } else if (status === 'restored') {
    where = 'WHERE restored_at IS NOT NULL';
  }

  const { results } = await c.env.DB
    .prepare(
      `SELECT id, kind, label, payload, deleted_at, restored_at
       FROM trash
       ${where}
       ORDER BY deleted_at DESC, id DESC`,
    )
    .all<TrashDbRow>();

  const items = results.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: row.label,
    deleted_at: row.deleted_at,
    restored_at: row.restored_at,
    counts: extractCounts(row.payload),
  }));

  return c.json({ items });
});

r.post('/trash/:id/restore', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const result = await restoreTrash(c.env.DB, id);
  if (!result.ok) {
    return err(c, result.status, result.error, result.details);
  }
  return c.json({ ok: true });
});

export default r;
