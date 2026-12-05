import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { isDate, isMonth } from '../lib/dates';
import { clientIdSchema, err, parse } from '../lib/http';
import { allocateFifo, partyBalances } from '../lib/ledger';
import { buildTrashPayload, fmtTrashAmount, trashStatement } from '../lib/trash';

const r = new Hono<AppEnv>();

const partyKindSchema = z.enum(['student', 'customer', 'other']);
const chargeCategorySchema = z.enum(['tuition', 'admission', 'grading', 'product', 'other']);

const createPartySchema = z.object({
  id: clientIdSchema.optional(),
  kind: z.enum(['customer', 'other']),
  name: z.string().trim().min(1),
  phone: z.string().trim().nullable().optional(),
});

const updatePartySchema = z.object({
  name: z.string().trim().min(1).optional(),
  phone: z.string().trim().nullable().optional(),
});

const createChargeSchema = z
  .object({
    id: clientIdSchema.optional(),
    party_id: z.number().int().positive(),
    date: z.string().refine(isDate, 'Invalid date'),
    amount: z.number().int().nonnegative(),
    category: chargeCategorySchema,
    month: z.string().refine(isMonth, 'Invalid month').nullable().optional(),
    note: z.string().trim().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.category === 'tuition' && !val.month) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['month'],
        message: 'Month is required for tuition charges',
      });
    }
  });

const updateChargeSchema = z.object({
  amount: z.number().int().nonnegative().optional(),
  date: z.string().refine(isDate, 'Invalid date').optional(),
  note: z.string().trim().nullable().optional(),
  waived: z.boolean().optional(),
});

interface PartyRow {
  id: number;
  kind: 'student' | 'customer' | 'other';
  student_id: number | null;
  name: string;
  phone: string | null;
  last_activity: string | null;
}

interface ChargeRow {
  id: number;
  party_id: number;
  date: string;
  amount: number;
  category: 'tuition' | 'admission' | 'grading' | 'product' | 'other';
  month: string | null;
  sale_id: number | null;
  waived: number;
  note: string | null;
}

interface TxnRow {
  id: number;
  date: string;
  direction: 'in' | 'out';
  amount: number;
  category: string;
  method: 'cash' | 'bkash' | 'nagad' | 'bank';
  party_id: number | null;
  sale_id: number | null;
  note: string | null;
}

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeNullable(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatCharge(row: ChargeRow) {
  return {
    id: row.id,
    party_id: row.party_id,
    date: row.date,
    amount: row.amount,
    category: row.category,
    month: row.month,
    sale_id: row.sale_id,
    waived: Boolean(row.waived),
    note: row.note,
  };
}

const PARTY_WITH_ACTIVITY_SQL = `
SELECT
  p.id,
  p.kind,
  p.student_id,
  p.name,
  p.phone,
  NULLIF(MAX(COALESCE(c.max_date, ''), COALESCE(t.max_date, '')), '') AS last_activity
FROM party p
LEFT JOIN (
  SELECT party_id, MAX(date) AS max_date
  FROM charge
  GROUP BY party_id
) c ON c.party_id = p.id
LEFT JOIN (
  SELECT party_id, MAX(date) AS max_date
  FROM txn
  WHERE party_id IS NOT NULL
  GROUP BY party_id
) t ON t.party_id = p.id
`;

async function loadParty(db: D1Database, id: number) {
  const row = await db
    .prepare(`${PARTY_WITH_ACTIVITY_SQL} WHERE p.id = ?`)
    .bind(id)
    .first<PartyRow>();
  if (!row) return null;
  const balances = await partyBalances(db, [id]);
  return {
    id: row.id,
    kind: row.kind,
    student_id: row.student_id,
    name: row.name,
    phone: row.phone,
    balance: balances.get(row.id) ?? 0,
    last_activity: row.last_activity,
  };
}

r.get('/parties', async (c) => {
  const rawKind = (c.req.query('kind') ?? '').trim();
  const q = (c.req.query('q') ?? '').trim();

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (rawKind !== '') {
    const kind = parse(partyKindSchema, rawKind);
    conditions.push('p.kind = ?');
    params.push(kind);
  }
  if (q !== '') {
    const like = `%${q}%`;
    conditions.push('(p.name LIKE ? OR COALESCE(p.phone, \'\') LIKE ?)');
    params.push(like, like);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { results } = await c.env.DB
    .prepare(`${PARTY_WITH_ACTIVITY_SQL} ${where}`)
    .bind(...params)
    .all<PartyRow>();

  const balances = await partyBalances(
    c.env.DB,
    results.map((row) => row.id),
  );

  const items = results
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      student_id: row.student_id,
      name: row.name,
      phone: row.phone,
      balance: balances.get(row.id) ?? 0,
      last_activity: row.last_activity,
    }))
    .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name) || a.id - b.id);

  let receivable = 0;
  let advance = 0;
  for (const item of items) {
    if (item.balance > 0) receivable += item.balance;
    else if (item.balance < 0) advance += Math.abs(item.balance);
  }

  return c.json({ items, totals: { receivable, advance } });
});

r.post('/parties', async (c) => {
  const body = parse(createPartySchema, await c.req.json().catch(() => null));
  if (body.id !== undefined) {
    const existing = await loadParty(c.env.DB, body.id);
    if (existing) {
      return c.json({ party: existing });
    }
  }

  const id = body.id ?? newId();
  const phone = normalizeNullable(body.phone);
  await c.env.DB
    .prepare('INSERT INTO party (id, kind, student_id, name, phone) VALUES (?, ?, NULL, ?, ?)')
    .bind(id, body.kind, body.name, phone)
    .run();

  const party = await loadParty(c.env.DB, id);
  return c.json({ party });
});

r.put('/parties/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const body = parse(updatePartySchema, await c.req.json().catch(() => null));
  const existing = await c.env.DB
    .prepare('SELECT id, name, phone FROM party WHERE id = ?')
    .bind(id)
    .first<{ id: number; name: string; phone: string | null }>();
  if (!existing) return err(c, 404, 'not_found');

  const name = body.name ?? existing.name;
  const phone = body.phone !== undefined ? normalizeNullable(body.phone) : existing.phone;

  await c.env.DB
    .prepare('UPDATE party SET name = ?, phone = ? WHERE id = ?')
    .bind(name, phone, id)
    .run();

  const party = await loadParty(c.env.DB, id);
  return c.json({ party });
});

r.delete('/parties/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM party WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; kind: string; student_id: number | null; name: string }>();
  if (!existing) return err(c, 404, 'not_found');

  if (existing.kind === 'student' || existing.student_id !== null) {
    return err(c, 409, 'is_student');
  }

  const used = await c.env.DB
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM charge WHERE party_id = ?) AS has_charge,
         EXISTS(SELECT 1 FROM txn WHERE party_id = ?) AS has_txn,
         EXISTS(SELECT 1 FROM sale WHERE party_id = ?) AS has_sale`,
    )
    .bind(id, id, id)
    .first<{ has_charge: number; has_txn: number; has_sale: number }>();

  if (used && (used.has_charge || used.has_txn || used.has_sale)) {
    return err(c, 409, 'has_records');
  }

  await c.env.DB.batch([
    trashStatement(c.env.DB, {
      kind: 'party',
      label: `Khata contact ${existing.name}`,
      payload: buildTrashPayload({ party: [existing] }),
    }),
    c.env.DB.prepare('DELETE FROM party WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

r.get('/parties/:id/statement', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const party = await loadParty(c.env.DB, id);
  if (!party) return err(c, 404, 'not_found');

  const [chargesRes, txnsRes] = await Promise.all([
    c.env.DB
      .prepare(
        `SELECT id, party_id, date, amount, category, month, sale_id, waived, note
         FROM charge
         WHERE party_id = ?
         ORDER BY date ASC, id ASC`,
      )
      .bind(id)
      .all<ChargeRow>(),
    c.env.DB
      .prepare(
        `SELECT id, date, direction, amount, category, method, party_id, sale_id, note
         FROM txn
         WHERE party_id = ?
         ORDER BY date ASC, id ASC`,
      )
      .bind(id)
      .all<TxnRow>(),
  ]);

  const charges = chargesRes.results;
  const txns = txnsRes.results;

  const totalCredit = txns.reduce(
    (sum, t) => sum + (t.direction === 'in' ? t.amount : -t.amount),
    0,
  );
  const fifoMap = allocateFifo(charges, totalCredit);

  type RawEntry =
    | { kind: 'charge'; sortType: 0; date: string; id: number; row: ChargeRow }
    | { kind: 'txn'; sortType: 1; date: string; id: number; row: TxnRow };

  const combined: RawEntry[] = [
    ...charges.map((row) => ({ kind: 'charge' as const, sortType: 0 as const, date: row.date, id: row.id, row })),
    ...txns.map((row) => ({ kind: 'txn' as const, sortType: 1 as const, date: row.date, id: row.id, row })),
  ].sort((a, b) => a.date.localeCompare(b.date) || a.sortType - b.sortType || a.id - b.id);

  let runningBalance = 0;
  const entries = combined.map((item) => {
    if (item.kind === 'charge') {
      const ch = item.row;
      const waived = Boolean(ch.waived);
      if (!waived) {
        runningBalance += ch.amount;
      }
      const paidStatus = fifoMap.get(ch.id);
      return {
        type: 'charge' as const,
        id: ch.id,
        date: ch.date,
        amount: ch.amount,
        effect: 'debit' as const,
        category: ch.category,
        method: null,
        month: ch.month,
        note: ch.note,
        waived,
        sale_id: ch.sale_id,
        ...(paidStatus !== undefined ? { paid_status: paidStatus } : {}),
        running_balance: runningBalance,
      };
    }

    const t = item.row;
    const effect = t.direction === 'in' ? ('credit' as const) : ('debit' as const);
    runningBalance += t.direction === 'in' ? -t.amount : t.amount;
    return {
      type: 'txn' as const,
      id: t.id,
      date: t.date,
      amount: t.amount,
      effect,
      category: t.category,
      method: t.method,
      month: null,
      note: t.note,
      waived: false,
      sale_id: t.sale_id,
      running_balance: runningBalance,
    };
  });

  return c.json({ party, entries });
});

r.post('/charges', async (c) => {
  const body = parse(createChargeSchema, await c.req.json().catch(() => null));
  if (body.id !== undefined) {
    const existing = await c.env.DB
      .prepare(
        'SELECT id, party_id, date, amount, category, month, sale_id, waived, note FROM charge WHERE id = ?',
      )
      .bind(body.id)
      .first<ChargeRow>();
    if (existing) {
      return c.json({ charge: formatCharge(existing) });
    }
  }

  const partyExists = await c.env.DB
    .prepare('SELECT id FROM party WHERE id = ?')
    .bind(body.party_id)
    .first<{ id: number }>();
  if (!partyExists) return err(c, 404, 'not_found');

  const month = body.month ?? null;
  const note = normalizeNullable(body.note);

  if (body.category === 'tuition' && month) {
    const dup = await c.env.DB
      .prepare(
        "SELECT id FROM charge WHERE party_id = ? AND category = 'tuition' AND month = ?",
      )
      .bind(body.party_id, month)
      .first<{ id: number }>();
    if (dup) return err(c, 409, 'duplicate_tuition_month');
  }

  const insertId = body.id ?? newId();
  try {
    await c.env.DB
      .prepare(
        `INSERT INTO charge (id, party_id, date, amount, category, month, sale_id, waived, note)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 0, ?)`,
      )
      .bind(insertId, body.party_id, body.date, body.amount, body.category, month, note)
      .run();
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (msg.includes('UNIQUE') || msg.includes('uq_charge_tuition_month')) {
      return err(c, 409, 'duplicate_tuition_month');
    }
    throw e;
  }

  const row = await c.env.DB
    .prepare(
      'SELECT id, party_id, date, amount, category, month, sale_id, waived, note FROM charge WHERE id = ?',
    )
    .bind(insertId)
    .first<ChargeRow>();

  return c.json({ charge: formatCharge(row!) });
});

r.put('/charges/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const body = parse(updateChargeSchema, await c.req.json().catch(() => null));
  const existing = await c.env.DB
    .prepare(
      'SELECT id, party_id, date, amount, category, month, sale_id, waived, note FROM charge WHERE id = ?',
    )
    .bind(id)
    .first<ChargeRow>();
  if (!existing) return err(c, 404, 'not_found');

  const amount = body.amount ?? existing.amount;
  const date = body.date ?? existing.date;
  const note = body.note !== undefined ? normalizeNullable(body.note) : existing.note;
  const waived = body.waived !== undefined ? (body.waived ? 1 : 0) : existing.waived;

  await c.env.DB
    .prepare('UPDATE charge SET amount = ?, date = ?, note = ?, waived = ? WHERE id = ?')
    .bind(amount, date, note, waived, id)
    .run();

  const updated = await c.env.DB
    .prepare(
      'SELECT id, party_id, date, amount, category, month, sale_id, waived, note FROM charge WHERE id = ?',
    )
    .bind(id)
    .first<ChargeRow>();

  return c.json({ charge: formatCharge(updated!) });
});

r.delete('/charges/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM charge WHERE id = ?')
    .bind(id)
    .first<
      Record<string, unknown> & {
        id: number;
        party_id: number;
        date: string;
        amount: number;
        category: string;
        month: string | null;
        sale_id: number | null;
      }
    >();
  if (!existing) return err(c, 404, 'not_found');
  if (existing.sale_id !== null) return err(c, 409, 'linked_to_sale');

  const party = await c.env.DB
    .prepare('SELECT name FROM party WHERE id = ?')
    .bind(existing.party_id)
    .first<{ name: string }>();
  const catName = existing.category.charAt(0).toUpperCase() + existing.category.slice(1);
  const label =
    existing.category === 'tuition' && existing.month
      ? `Tuition charge ${existing.month}${party ? ` - ${party.name}` : ''}`
      : `${catName} charge ৳${fmtTrashAmount(existing.amount)}${party ? ` - ${party.name}` : ''} (${existing.date})`;

  await c.env.DB.batch([
    trashStatement(c.env.DB, {
      kind: 'charge',
      label,
      payload: buildTrashPayload({ charge: [existing] }),
    }),
    c.env.DB.prepare('DELETE FROM charge WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

export default r;
