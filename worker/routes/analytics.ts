import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { isDate, monthsBetween, prevMonth, todayDhaka } from '../lib/dates';
import { parse } from '../lib/http';
import { partyBalances } from '../lib/ledger';

const dateString = z.string().refine(isDate, 'Invalid YYYY-MM-DD date');

const rangeSchema = z
  .object({
    from: dateString.optional(),
    to: dateString.optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'from must be on or before to',
    path: ['from'],
  });

const attendanceQuerySchema = z
  .object({
    from: dateString.optional(),
    to: dateString.optional(),
    group: z.enum(['day', 'month']).default('day'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: 'from must be on or before to',
    path: ['from'],
  });

function elevenMonthsBefore(month: string): string {
  let cur = month;
  for (let i = 0; i < 11; i++) {
    cur = prevMonth(cur);
  }
  return `${cur}-01`;
}

function resolveRange(rawFrom?: string, rawTo?: string): { from: string; to: string } {
  const parsed = parse(rangeSchema, {
    from: rawFrom || undefined,
    to: rawTo || undefined,
  });
  const to = parsed.to ?? todayDhaka();
  const from = parsed.from ?? elevenMonthsBefore(to.slice(0, 7));
  if (from > to) {
    // Re-validate combined resolved range via parse() for consistent 400 error shape
    parse(rangeSchema, { from, to });
  }
  return { from, to };
}

function daysBetween(from: string, to: string): string[] {
  if (!isDate(from) || !isDate(to) || from > to) return [];
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  let cur = Date.UTC(fy, fm - 1, fd);
  const end = Date.UTC(ty, tm - 1, td);
  const oneDayMs = 86_400_000;
  const out: string[] = [];
  while (cur <= end) {
    out.push(new Date(cur).toISOString().slice(0, 10));
    cur += oneDayMs;
  }
  return out;
}

function attendancePercent(present: number, absent: number): number {
  const total = present + absent;
  return total === 0 ? 0 : Math.round((present / total) * 100);
}

const r = new Hono<AppEnv>();

r.get('/analytics/summary', async (c) => {
  const db = c.env.DB;
  const today = todayDhaka();
  const currentMonth = today.slice(0, 7);

  const [activeRow, pausedRow, todayRow, monthRow, lowStockRow, balances] =
    await Promise.all([
      db
        .prepare("SELECT COUNT(*) AS cnt FROM student WHERE status = 'active'")
        .first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT COUNT(DISTINCT s.id) AS cnt
           FROM student s
           JOIN fee_pause fp ON fp.student_id = s.id
           WHERE s.status = 'active'
             AND fp.from_month <= ?
             AND (fp.to_month IS NULL OR ? <= fp.to_month)`,
        )
        .bind(currentMonth, currentMonth)
        .first<{ cnt: number }>(),
      db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'P' THEN 1 ELSE 0 END), 0) AS present,
             COALESCE(SUM(CASE WHEN status = 'A' THEN 1 ELSE 0 END), 0) AS absent
           FROM attendance
           WHERE date = ?`,
        )
        .bind(today)
        .first<{ present: number; absent: number }>(),
      db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END), 0) AS income,
             COALESCE(SUM(CASE WHEN direction = 'out' AND category != 'given' THEN amount ELSE 0 END), 0) AS expense
           FROM txn
           WHERE substr(date, 1, 7) = ?`,
        )
        .bind(currentMonth)
        .first<{ income: number; expense: number }>(),
      db
        .prepare(
          'SELECT COUNT(*) AS cnt FROM product WHERE active = 1 AND stock_qty <= low_stock_at',
        )
        .first<{ cnt: number }>(),
      partyBalances(db),
    ]);

  const present = Number(todayRow?.present ?? 0);
  const absent = Number(todayRow?.absent ?? 0);
  // Same denominator as the attendance screen ("present / all active students").
  const total = Math.max(Number(activeRow?.cnt ?? 0), present + absent);
  const income = Number(monthRow?.income ?? 0);
  const expense = Number(monthRow?.expense ?? 0);

  let outstanding = 0;
  for (const bal of balances.values()) {
    if (bal > 0) outstanding += bal;
  }

  return c.json({
    active_students: Number(activeRow?.cnt ?? 0),
    paused_students: Number(pausedRow?.cnt ?? 0),
    today: {
      present,
      absent,
      total,
      percent: total === 0 ? 0 : Math.round((present / total) * 100),
    },
    month: {
      income,
      expense,
      profit: income - expense,
    },
    outstanding,
    low_stock: Number(lowStockRow?.cnt ?? 0),
  });
});

r.get('/analytics/attendance', async (c) => {
  const db = c.env.DB;
  const q = c.req.query();
  const parsed = parse(attendanceQuerySchema, {
    from: q.from || undefined,
    to: q.to || undefined,
    group: q.group || undefined,
  });
  const to = parsed.to ?? todayDhaka();
  const from = parsed.from ?? elevenMonthsBefore(to.slice(0, 7));
  if (from > to) {
    parse(rangeSchema, { from, to });
  }
  const group = parsed.group;

  const seriesSql =
    group === 'month'
      ? `SELECT
           substr(date, 1, 7) AS period,
           COALESCE(SUM(CASE WHEN status = 'P' THEN 1 ELSE 0 END), 0) AS present,
           COALESCE(SUM(CASE WHEN status = 'A' THEN 1 ELSE 0 END), 0) AS absent
         FROM attendance
         WHERE date >= ? AND date <= ?
         GROUP BY substr(date, 1, 7)
         ORDER BY period ASC`
      : `SELECT
           date AS period,
           COALESCE(SUM(CASE WHEN status = 'P' THEN 1 ELSE 0 END), 0) AS present,
           COALESCE(SUM(CASE WHEN status = 'A' THEN 1 ELSE 0 END), 0) AS absent
         FROM attendance
         WHERE date >= ? AND date <= ?
         GROUP BY date
         ORDER BY date ASC`;

  const [seriesRes, rankingRes] = await Promise.all([
    db
      .prepare(seriesSql)
      .bind(from, to)
      .all<{ period: string; present: number; absent: number }>(),
    db
      .prepare(
        `SELECT
           s.id AS student_id,
           s.name AS name,
           s.photo_key AS photo_key,
           COALESCE(SUM(CASE WHEN a.status = 'P' THEN 1 ELSE 0 END), 0) AS present,
           COALESCE(SUM(CASE WHEN a.status = 'A' THEN 1 ELSE 0 END), 0) AS absent
         FROM student s
         LEFT JOIN attendance a
           ON a.student_id = s.id AND a.date >= ? AND a.date <= ?
         WHERE s.status = 'active'
         GROUP BY s.id`,
      )
      .bind(from, to)
      .all<{
        student_id: number;
        name: string;
        photo_key: string | null;
        present: number;
        absent: number;
      }>(),
  ]);

  const seriesMap = new Map<string, { present: number; absent: number }>();
  for (const row of seriesRes.results) {
    seriesMap.set(row.period, {
      present: Number(row.present),
      absent: Number(row.absent),
    });
  }

  const periods =
    group === 'month'
      ? monthsBetween(from.slice(0, 7), to.slice(0, 7))
      : daysBetween(from, to);

  const series = periods.map((period) => {
    const counts = seriesMap.get(period) ?? { present: 0, absent: 0 };
    return {
      period,
      present: counts.present,
      absent: counts.absent,
      percent: attendancePercent(counts.present, counts.absent),
    };
  });

  const ranking = rankingRes.results
    .map((row) => {
      const present = Number(row.present);
      const absent = Number(row.absent);
      return {
        student_id: row.student_id,
        name: row.name,
        photo_url: row.photo_key ? `/api/photos/${row.photo_key}` : null,
        present,
        absent,
        percent: attendancePercent(present, absent),
      };
    })
    .sort(
      (a, b) =>
        b.percent - a.percent || b.present - a.present || a.name.localeCompare(b.name),
    );

  return c.json({ series, ranking });
});

r.get('/analytics/students', async (c) => {
  const db = c.env.DB;
  const q = c.req.query();
  const { from, to } = resolveRange(q.from, q.to);
  const currentMonth = todayDhaka().slice(0, 7);

  const [admissionsRes, beltsRes, statusRow, pausedRow] = await Promise.all([
    db
      .prepare(
        `SELECT substr(admission_date, 1, 7) AS month, COUNT(*) AS count
         FROM student
         WHERE admission_date >= ? AND admission_date <= ?
         GROUP BY substr(admission_date, 1, 7)
         ORDER BY month ASC`,
      )
      .bind(from, to)
      .all<{ month: string; count: number }>(),
    db
      .prepare(
        `WITH latest_promo AS (
           SELECT
             student_id,
             belt_id,
             ROW_NUMBER() OVER (PARTITION BY student_id ORDER BY date DESC, id DESC) AS rn
           FROM belt_promotion
         ),
         active_student_belts AS (
           SELECT s.id AS student_id, lp.belt_id AS belt_id
           FROM student s
           LEFT JOIN latest_promo lp ON lp.student_id = s.id AND lp.rn = 1
           WHERE s.status = 'active'
         )
         SELECT
           b.id AS belt_id,
           b.name_en AS name_en,
           b.name_bn AS name_bn,
           b.color_hex AS color_hex,
           b.sort_order AS sort_order,
           COUNT(asb.student_id) AS count
         FROM belt b
         LEFT JOIN active_student_belts asb ON asb.belt_id = b.id
         GROUP BY b.id
         UNION ALL
         SELECT
           NULL AS belt_id,
           'No belt' AS name_en,
           'বেল্ট নেই' AS name_bn,
           '#9ca3af' AS color_hex,
           999999 AS sort_order,
           COUNT(*) AS count
         FROM active_student_belts
         WHERE belt_id IS NULL
         HAVING COUNT(*) > 0
         ORDER BY sort_order ASC`,
      )
      .all<{
        belt_id: number | null;
        name_en: string;
        name_bn: string;
        color_hex: string;
        count: number;
      }>(),
    db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END), 0) AS active,
           COALESCE(SUM(CASE WHEN status = 'left' THEN 1 ELSE 0 END), 0) AS left_count
         FROM student`,
      )
      .first<{ active: number; left_count: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT s.id) AS cnt
         FROM student s
         JOIN fee_pause fp ON fp.student_id = s.id
         WHERE s.status = 'active'
           AND fp.from_month <= ?
           AND (fp.to_month IS NULL OR ? <= fp.to_month)`,
      )
      .bind(currentMonth, currentMonth)
      .first<{ cnt: number }>(),
  ]);

  const admissionMap = new Map<string, number>();
  for (const row of admissionsRes.results) {
    admissionMap.set(row.month, Number(row.count));
  }
  const admissions = monthsBetween(from.slice(0, 7), to.slice(0, 7)).map((month) => ({
    month,
    count: admissionMap.get(month) ?? 0,
  }));

  const belts = beltsRes.results.map((row) => ({
    belt_id: row.belt_id,
    name_en: row.name_en,
    name_bn: row.name_bn,
    color_hex: row.color_hex,
    count: Number(row.count),
  }));

  return c.json({
    admissions,
    belts,
    status: {
      active: Number(statusRow?.active ?? 0),
      left: Number(statusRow?.left_count ?? 0),
      paused: Number(pausedRow?.cnt ?? 0),
    },
  });
});

r.get('/analytics/finance', async (c) => {
  const db = c.env.DB;
  const q = c.req.query();
  const { from, to } = resolveRange(q.from, q.to);

  const [monthlyRes, incomeCatRes, expenseCatRes, methodRes, balances] =
    await Promise.all([
      db
        .prepare(
          `SELECT
             substr(date, 1, 7) AS month,
             COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END), 0) AS income,
             COALESCE(SUM(CASE WHEN direction = 'out' AND category != 'given' THEN amount ELSE 0 END), 0) AS expense
           FROM txn
           WHERE date >= ? AND date <= ?
           GROUP BY substr(date, 1, 7)
           ORDER BY month ASC`,
        )
        .bind(from, to)
        .all<{ month: string; income: number; expense: number }>(),
      db
        .prepare(
          `SELECT category, COALESCE(SUM(amount), 0) AS amount
           FROM txn
           WHERE direction = 'in' AND date >= ? AND date <= ?
           GROUP BY category
           ORDER BY amount DESC, category ASC`,
        )
        .bind(from, to)
        .all<{ category: string; amount: number }>(),
      db
        .prepare(
          `SELECT category, COALESCE(SUM(amount), 0) AS amount
           FROM txn
           WHERE direction = 'out' AND category != 'given' AND date >= ? AND date <= ?
           GROUP BY category
           ORDER BY amount DESC, category ASC`,
        )
        .bind(from, to)
        .all<{ category: string; amount: number }>(),
      db
        .prepare(
          `SELECT
             method,
             COALESCE(SUM(CASE WHEN direction = 'in' THEN amount ELSE 0 END), 0) AS in_amt,
             COALESCE(SUM(CASE WHEN direction = 'out' THEN amount ELSE 0 END), 0) AS out_amt
           FROM txn
           WHERE date >= ? AND date <= ?
           GROUP BY method
           ORDER BY method ASC`,
        )
        .bind(from, to)
        .all<{ method: string; in_amt: number; out_amt: number }>(),
      partyBalances(db),
    ]);

  const monthMap = new Map<string, { income: number; expense: number }>();
  for (const row of monthlyRes.results) {
    monthMap.set(row.month, {
      income: Number(row.income),
      expense: Number(row.expense),
    });
  }

  const monthly = monthsBetween(from.slice(0, 7), to.slice(0, 7)).map((month) => {
    const vals = monthMap.get(month) ?? { income: 0, expense: 0 };
    return {
      month,
      income: vals.income,
      expense: vals.expense,
      profit: vals.income - vals.expense,
    };
  });

  const topEntries = Array.from(balances.entries())
    .filter(([, bal]) => bal > 0)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, 10);

  let top_debtors: { party_id: number; name: string; balance: number }[] = [];
  if (topEntries.length > 0) {
    const ids = topEntries.map(([id]) => id);
    const placeholders = ids.map(() => '?').join(', ');
    const { results: parties } = await db
      .prepare(`SELECT id, name FROM party WHERE id IN (${placeholders})`)
      .bind(...ids)
      .all<{ id: number; name: string }>();
    const nameMap = new Map(parties.map((p) => [p.id, p.name]));
    top_debtors = topEntries.map(([party_id, balance]) => ({
      party_id,
      name: nameMap.get(party_id) ?? '',
      balance,
    }));
  }

  return c.json({
    monthly,
    income_by_category: incomeCatRes.results.map((r) => ({
      category: r.category,
      amount: Number(r.amount),
    })),
    expense_by_category: expenseCatRes.results.map((r) => ({
      category: r.category,
      amount: Number(r.amount),
    })),
    by_method: methodRes.results.map((r) => ({
      method: r.method,
      in: Number(r.in_amt),
      out: Number(r.out_amt),
    })),
    top_debtors,
  });
});

r.get('/analytics/products', async (c) => {
  const db = c.env.DB;
  const q = c.req.query();
  const { from, to } = resolveRange(q.from, q.to);

  const { results } = await db
    .prepare(
      `SELECT
         p.id AS product_id,
         p.name_en AS name_en,
         p.name_bn AS name_bn,
         COALESCE(SUM(si.qty), 0) AS qty,
         COALESCE(SUM(si.qty * si.unit_price), 0) AS revenue,
         COALESCE(SUM(si.qty * si.unit_cost), 0) AS cost
       FROM sale_item si
       JOIN sale s ON s.id = si.sale_id
       JOIN product p ON p.id = si.product_id
       WHERE s.date >= ? AND s.date <= ?
       GROUP BY p.id
       ORDER BY revenue DESC, qty DESC, p.id ASC`,
    )
    .bind(from, to)
    .all<{
      product_id: number;
      name_en: string;
      name_bn: string | null;
      qty: number;
      revenue: number;
      cost: number;
    }>();

  return c.json({
    items: results.map((row) => {
      const revenue = Number(row.revenue);
      const cost = Number(row.cost);
      return {
        product_id: row.product_id,
        name_en: row.name_en,
        name_bn: row.name_bn,
        qty: Number(row.qty),
        revenue,
        cost,
        margin: revenue - cost,
      };
    }),
  });
});

export default r;
