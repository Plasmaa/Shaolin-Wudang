import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { currentMonthDhaka, isMonth, prevMonth } from '../lib/dates';
import { generateTuition } from '../lib/dues';
import { clientIdSchema, err, parse } from '../lib/http';
import { allocateFifo, type FifoChargeInput, partyBalances } from '../lib/ledger';
import { buildTrashPayload, trashStatement } from '../lib/trash';

const r = new Hono<AppEnv>();

const monthSchema = z.string().refine(isMonth, 'Invalid month');

const generateSchema = z.object({
  month: monthSchema,
  // Optional client charge ids per party (offline generation), so later offline edits match.
  ids: z.record(z.string().regex(/^\d+$/), clientIdSchema).optional(),
});

const pauseSchema = z.object({
  id: clientIdSchema.optional(),
  from_month: monthSchema,
  reason: z.string().trim().nullable().optional(),
});

const resumeSchema = z.object({
  resume_month: monthSchema,
});

interface DueStudentRow {
  student_id: number;
  party_id: number;
  name: string;
  sn: number;
  photo_key: string | null;
  phone: string | null;
  guardian_phone: string | null;
  monthly_fee: number;
  charge_id: number | null;
  charge_amount: number | null;
  charge_waived: number | null;
  paused: number;
}

interface PauseRow {
  id: number;
  student_id: number;
  from_month: string;
  to_month: string | null;
  reason: string | null;
}

const CHUNK_SIZE = 90;

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeNullable(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function paidPortionForCharge(
  charges: FifoChargeInput[],
  credit: number,
  targetChargeId: number,
): number {
  const nonWaived = charges
    .filter((c) => !c.waived)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

  let remaining = Math.max(0, credit);
  for (const ch of nonWaived) {
    const paid = Math.min(ch.amount, remaining);
    if (ch.id === targetChargeId) return paid;
    remaining -= paid;
    if (remaining <= 0) return 0;
  }
  return 0;
}

r.get('/dues', async (c) => {
  const rawMonth = (c.req.query('month') ?? '').trim();
  const month = rawMonth !== '' ? parse(monthSchema, rawMonth) : currentMonthDhaka();

  const { results: rows } = await c.env.DB
    .prepare(
      `SELECT
         s.id AS student_id,
         p.id AS party_id,
         s.name,
         s.sn,
         s.photo_key,
         s.phone,
         s.guardian_phone,
         s.monthly_fee,
         c.id AS charge_id,
         c.amount AS charge_amount,
         c.waived AS charge_waived,
         EXISTS (
           SELECT 1
           FROM fee_pause fp
           WHERE fp.student_id = s.id
             AND fp.from_month <= ?1
             AND (fp.to_month IS NULL OR ?1 <= fp.to_month)
         ) AS paused
       FROM student s
       JOIN party p ON p.student_id = s.id
       LEFT JOIN charge c
         ON c.party_id = p.id
        AND c.category = 'tuition'
        AND c.month = ?1
       WHERE s.status = 'active' OR c.id IS NOT NULL
       ORDER BY s.name ASC, s.sn ASC`,
    )
    .bind(month)
    .all<DueStudentRow>();

  const allPartyIds = rows.map((row) => row.party_id);
  const balances = await partyBalances(c.env.DB, allPartyIds);

  const activeChargePartyIds = rows
    .filter((row) => row.charge_id !== null && !row.charge_waived)
    .map((row) => row.party_id);

  const chargesByParty = new Map<number, FifoChargeInput[]>();
  const creditByParty = new Map<number, number>();

  for (let i = 0; i < activeChargePartyIds.length; i += CHUNK_SIZE) {
    const chunk = activeChargePartyIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');

    const [chargesRes, creditsRes] = await Promise.all([
      c.env.DB
        .prepare(
          `SELECT id, party_id, date, amount, waived
           FROM charge
           WHERE waived = 0 AND party_id IN (${placeholders})
           ORDER BY date ASC, id ASC`,
        )
        .bind(...chunk)
        .all<FifoChargeInput & { party_id: number }>(),
      c.env.DB
        .prepare(
          `SELECT party_id,
                  COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS credit
           FROM txn
           WHERE party_id IN (${placeholders})
           GROUP BY party_id`,
        )
        .bind(...chunk)
        .all<{ party_id: number; credit: number }>(),
    ]);

    for (const ch of chargesRes.results) {
      const list = chargesByParty.get(ch.party_id) ?? [];
      list.push({ id: ch.id, date: ch.date, amount: ch.amount, waived: ch.waived });
      chargesByParty.set(ch.party_id, list);
    }
    for (const cr of creditsRes.results) {
      creditByParty.set(cr.party_id, Number(cr.credit) || 0);
    }
  }

  let expected = 0;
  let collected = 0;

  const items = rows.map((row) => {
    const paused = Boolean(row.paused);
    const waived = row.charge_id !== null ? Boolean(row.charge_waived) : false;

    let status: 'paid' | 'partial' | 'unpaid' | 'waived' | 'paused' | 'not_generated';
    if (row.charge_id !== null) {
      if (waived) {
        status = 'waived';
      } else {
        const partyCharges = chargesByParty.get(row.party_id) ?? [];
        const credit = creditByParty.get(row.party_id) ?? 0;
        const fifoMap = allocateFifo(partyCharges, credit);
        status = fifoMap.get(row.charge_id) ?? 'unpaid';

        const chargeAmt = row.charge_amount ?? 0;
        expected += chargeAmt;
        collected += paidPortionForCharge(partyCharges, credit, row.charge_id);
      }
    } else if (paused) {
      status = 'paused';
    } else {
      status = 'not_generated';
    }

    return {
      student_id: row.student_id,
      party_id: row.party_id,
      name: row.name,
      sn: row.sn,
      photo_url: row.photo_key ? `/api/photos/${row.photo_key}` : null,
      phone: row.phone,
      guardian_phone: row.guardian_phone,
      monthly_fee: row.monthly_fee,
      charge_id: row.charge_id,
      amount: row.charge_id !== null ? row.charge_amount : null,
      waived,
      paused,
      status,
      balance: balances.get(row.party_id) ?? 0,
    };
  });

  return c.json({
    month,
    items,
    totals: {
      expected,
      collected,
      outstanding: expected - collected,
    },
  });
});

r.post('/dues/generate', async (c) => {
  const body = parse(generateSchema, await c.req.json().catch(() => null));
  const created = await generateTuition(c.env.DB, body.month, body.ids);
  return c.json({ created });
});

r.post('/students/:id/pause', async (c) => {
  const studentId = parseId(c.req.param('id'));
  if (!studentId) return err(c, 404, 'not_found');

  const body = parse(pauseSchema, await c.req.json().catch(() => null));
  if (body.id !== undefined) {
    const existing = await c.env.DB
      .prepare('SELECT id, student_id, from_month, to_month, reason FROM fee_pause WHERE id = ?')
      .bind(body.id)
      .first<PauseRow>();
    if (existing) {
      return c.json({ pause: existing });
    }
  }

  const student = await c.env.DB
    .prepare('SELECT id FROM student WHERE id = ?')
    .bind(studentId)
    .first<{ id: number }>();
  if (!student) return err(c, 404, 'not_found');

  const openPause = await c.env.DB
    .prepare('SELECT id FROM fee_pause WHERE student_id = ? AND to_month IS NULL')
    .bind(studentId)
    .first<{ id: number }>();
  if (openPause) return err(c, 409, 'already_paused');

  const id = body.id ?? newId();
  const reason = normalizeNullable(body.reason);
  await c.env.DB
    .prepare(
      'INSERT INTO fee_pause (id, student_id, from_month, to_month, reason) VALUES (?, ?, ?, NULL, ?)',
    )
    .bind(id, studentId, body.from_month, reason)
    .run();

  const pause = await c.env.DB
    .prepare('SELECT id, student_id, from_month, to_month, reason FROM fee_pause WHERE id = ?')
    .bind(id)
    .first<PauseRow>();

  return c.json({ pause });
});

r.post('/students/:id/resume', async (c) => {
  const studentId = parseId(c.req.param('id'));
  if (!studentId) return err(c, 404, 'not_found');

  const body = parse(resumeSchema, await c.req.json().catch(() => null));
  const student = await c.env.DB
    .prepare('SELECT id FROM student WHERE id = ?')
    .bind(studentId)
    .first<{ id: number }>();
  if (!student) return err(c, 404, 'not_found');

  const openPause = await c.env.DB
    .prepare(
      `SELECT id, student_id, from_month, to_month, reason
       FROM fee_pause
       WHERE student_id = ? AND to_month IS NULL`,
    )
    .bind(studentId)
    .first<PauseRow>();
  if (!openPause) return err(c, 404, 'not_found');

  const toMonth = prevMonth(body.resume_month);
  if (toMonth < openPause.from_month) {
    await c.env.DB.prepare('DELETE FROM fee_pause WHERE id = ?').bind(openPause.id).run();
    return c.json({ pause: openPause });
  }

  await c.env.DB
    .prepare('UPDATE fee_pause SET to_month = ? WHERE id = ?')
    .bind(toMonth, openPause.id)
    .run();

  return c.json({
    pause: {
      ...openPause,
      to_month: toMonth,
    },
  });
});

r.delete('/pauses/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM fee_pause WHERE id = ?')
    .bind(id)
    .first<
      Record<string, unknown> & {
        id: number;
        student_id: number;
        from_month: string;
        to_month: string | null;
      }
    >();
  if (!existing) return err(c, 404, 'not_found');

  const student = await c.env.DB
    .prepare('SELECT name FROM student WHERE id = ?')
    .bind(existing.student_id)
    .first<{ name: string }>();

  const range = existing.to_month
    ? `${existing.from_month} to ${existing.to_month}`
    : existing.from_month;
  const label = `Fee pause ${range}${student ? ` - ${student.name}` : ''}`;

  await c.env.DB.batch([
    trashStatement(c.env.DB, {
      kind: 'pause',
      label,
      payload: buildTrashPayload({ fee_pause: [existing] }),
    }),
    c.env.DB.prepare('DELETE FROM fee_pause WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

export default r;
