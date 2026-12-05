import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { isDate } from '../lib/dates';
import { clientIdSchema, err, parse } from '../lib/http';
import { buildTrashPayload, fmtTrashAmount, trashStatement } from '../lib/trash';

const r = new Hono<AppEnv>();

const directionSchema = z.enum(['in', 'out']);
const methodSchema = z.enum(['cash', 'bkash', 'nagad', 'bank']);
const dateSchema = z.string().refine(isDate, 'Invalid date');

const createTxnSchema = z.object({
  id: clientIdSchema.optional(),
  date: dateSchema,
  direction: directionSchema,
  amount: z.number().int().positive(),
  category: z.string().trim().min(1),
  method: methodSchema.default('cash'),
  party_id: z.number().int().positive().nullable().optional(),
  note: z.string().trim().nullable().optional(),
});

const updateTxnSchema = z.object({
  date: dateSchema.optional(),
  direction: directionSchema.optional(),
  amount: z.number().int().positive().optional(),
  category: z.string().trim().min(1).optional(),
  method: methodSchema.optional(),
  party_id: z.number().int().positive().nullable().optional(),
  note: z.string().trim().nullable().optional(),
});

interface TxnJoinedRow {
  id: number;
  date: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  method: 'cash' | 'bkash' | 'nagad' | 'bank';
  party_id: number | null;
  party_name: string | null;
  sale_id: number | null;
  note: string | null;
}

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeNote(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function loadTxn(db: D1Database, id: number): Promise<TxnJoinedRow | null> {
  return db
    .prepare(
      `SELECT t.id, t.date, t.direction, t.amount, t.category, t.method,
              t.party_id, p.name AS party_name, t.sale_id, t.note
       FROM txn t
       LEFT JOIN party p ON p.id = t.party_id
       WHERE t.id = ?`,
    )
    .bind(id)
    .first<TxnJoinedRow>();
}

r.get('/txns', async (c) => {
  const rawFrom = (c.req.query('from') ?? '').trim();
  const rawTo = (c.req.query('to') ?? '').trim();
  const rawDirection = (c.req.query('direction') ?? '').trim();
  const rawCategory = (c.req.query('category') ?? '').trim();
  const rawMethod = (c.req.query('method') ?? '').trim();
  const rawPartyId = (c.req.query('party_id') ?? '').trim();

  const conditions: string[] = [];
  const params: unknown[] = [];

  let fromDate: string | null = null;
  if (rawFrom !== '') {
    fromDate = parse(dateSchema, rawFrom);
    conditions.push('t.date >= ?');
    params.push(fromDate);
  }
  if (rawTo !== '') {
    const toDate = parse(dateSchema, rawTo);
    conditions.push('t.date <= ?');
    params.push(toDate);
  }
  if (rawDirection !== '') {
    const direction = parse(directionSchema, rawDirection);
    conditions.push('t.direction = ?');
    params.push(direction);
  }
  if (rawCategory !== '') {
    conditions.push('t.category = ?');
    params.push(rawCategory);
  }
  if (rawMethod !== '') {
    const method = parse(methodSchema, rawMethod);
    conditions.push('t.method = ?');
    params.push(method);
  }
  if (rawPartyId !== '') {
    const partyId = parse(z.coerce.number().int().positive(), rawPartyId);
    conditions.push('t.party_id = ?');
    params.push(partyId);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const itemsPromise = c.env.DB
    .prepare(
      `SELECT t.id, t.date, t.direction, t.amount, t.category, t.method,
              t.party_id, p.name AS party_name, t.sale_id, t.note
       FROM txn t
       LEFT JOIN party p ON p.id = t.party_id
       ${where}
       ORDER BY t.date DESC, t.id DESC`,
    )
    .bind(...params)
    .all<TxnJoinedRow>();

  const openingPromise = fromDate
    ? c.env.DB
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS opening
           FROM txn
           WHERE date < ?`,
        )
        .bind(fromDate)
        .first<{ opening: number }>()
    : Promise.resolve({ opening: 0 });

  const [{ results: items }, openingRow] = await Promise.all([itemsPromise, openingPromise]);

  let totalIn = 0;
  let totalOut = 0;
  for (const t of items) {
    if (t.direction === 'in') totalIn += t.amount;
    else totalOut += t.amount;
  }

  return c.json({
    items,
    totals: {
      in: totalIn,
      out: totalOut,
      net: totalIn - totalOut,
    },
    opening_balance: Number(openingRow?.opening) || 0,
  });
});

r.post('/txns', async (c) => {
  const body = parse(createTxnSchema, await c.req.json().catch(() => null));
  if (body.id !== undefined) {
    const existing = await loadTxn(c.env.DB, body.id);
    if (existing) {
      return c.json({ txn: existing });
    }
  }

  const partyId = body.party_id ?? null;

  if (partyId !== null) {
    const party = await c.env.DB
      .prepare('SELECT id FROM party WHERE id = ?')
      .bind(partyId)
      .first<{ id: number }>();
    if (!party) return err(c, 404, 'not_found');
  }

  const id = body.id ?? newId();
  const note = normalizeNote(body.note);
  await c.env.DB
    .prepare(
      `INSERT INTO txn (id, date, direction, amount, category, method, party_id, sale_id, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(id, body.date, body.direction, body.amount, body.category, body.method, partyId, note)
    .run();

  const txn = await loadTxn(c.env.DB, id);
  return c.json({ txn });
});

r.put('/txns/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const body = parse(updateTxnSchema, await c.req.json().catch(() => null));
  const existing = await c.env.DB
    .prepare(
      'SELECT id, date, direction, amount, category, method, party_id, note FROM txn WHERE id = ?',
    )
    .bind(id)
    .first<{
      id: number;
      date: string;
      direction: 'in' | 'out';
      amount: number;
      category: string;
      method: 'cash' | 'bkash' | 'nagad' | 'bank';
      party_id: number | null;
      note: string | null;
    }>();
  if (!existing) return err(c, 404, 'not_found');

  const nextPartyId = body.party_id !== undefined ? body.party_id : existing.party_id;
  if (nextPartyId !== null) {
    const party = await c.env.DB
      .prepare('SELECT id FROM party WHERE id = ?')
      .bind(nextPartyId)
      .first<{ id: number }>();
    if (!party) return err(c, 404, 'not_found');
  }

  const date = body.date ?? existing.date;
  const direction = body.direction ?? existing.direction;
  const amount = body.amount ?? existing.amount;
  const category = body.category ?? existing.category;
  const method = body.method ?? existing.method;
  const note = body.note !== undefined ? normalizeNote(body.note) : existing.note;

  await c.env.DB
    .prepare(
      `UPDATE txn
       SET date = ?, direction = ?, amount = ?, category = ?, method = ?, party_id = ?, note = ?
       WHERE id = ?`,
    )
    .bind(date, direction, amount, category, method, nextPartyId, note, id)
    .run();

  const txn = await loadTxn(c.env.DB, id);
  return c.json({ txn });
});

r.delete('/txns/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM txn WHERE id = ?')
    .bind(id)
    .first<
      Record<string, unknown> & {
        id: number;
        date: string;
        direction: 'in' | 'out';
        amount: number;
        party_id: number | null;
        sale_id: number | null;
      }
    >();
  if (!existing) return err(c, 404, 'not_found');
  if (existing.sale_id !== null) return err(c, 409, 'linked_to_sale');

  const party =
    existing.party_id !== null
      ? await c.env.DB
          .prepare('SELECT name FROM party WHERE id = ?')
          .bind(existing.party_id)
          .first<{ name: string }>()
      : null;

  const prefix = existing.direction === 'in' ? 'Payment' : 'Expense';
  const label = `${prefix} ৳${fmtTrashAmount(existing.amount)}${party ? ` - ${party.name}` : ''} (${existing.date})`;

  await c.env.DB.batch([
    trashStatement(c.env.DB, {
      kind: 'txn',
      label,
      payload: buildTrashPayload({ txn: [existing] }),
    }),
    c.env.DB.prepare('DELETE FROM txn WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

export default r;
