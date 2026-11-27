import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { parse } from '../lib/http';
import { partyBalances } from '../lib/ledger';

const tableSchema = z.enum([
  'students',
  'attendance',
  'charges',
  'txns',
  'products',
  'sales',
]);

type ExportCell = string | number | boolean | null | undefined;

function csvField(val: ExportCell): string {
  if (val === null || val === undefined) return '';
  const s = String(val);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers: string[], rows: ExportCell[][]): string {
  const lines = [headers.map(csvField).join(',')];
  for (const row of rows) {
    lines.push(row.map(csvField).join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const r = new Hono<AppEnv>();

r.get('/export/:table', async (c) => {
  const table = parse(tableSchema, c.req.param('table'));
  const db = c.env.DB;
  let csv = '';

  if (table === 'students') {
    const [{ results }, balances] = await Promise.all([
      db
        .prepare(
          `WITH latest_promo AS (
             SELECT
               student_id,
               belt_id,
               ROW_NUMBER() OVER (PARTITION BY student_id ORDER BY date DESC, id DESC) AS rn
             FROM belt_promotion
           )
           SELECT
             s.id,
             s.sn,
             s.reg_no,
             s.name,
             s.gender,
             s.dob,
             s.phone,
             s.guardian_name,
             s.guardian_phone,
             s.address,
             s.admission_date,
             s.monthly_fee,
             s.status,
             b.name_en AS belt_name,
             p.id AS party_id,
             s.notes,
             s.created_at
           FROM student s
           LEFT JOIN party p ON p.student_id = s.id
           LEFT JOIN latest_promo lp ON lp.student_id = s.id AND lp.rn = 1
           LEFT JOIN belt b ON b.id = lp.belt_id
           ORDER BY s.sn ASC, s.id ASC`,
        )
        .all<{
          id: number;
          sn: number;
          reg_no: string | null;
          name: string;
          gender: string | null;
          dob: string | null;
          phone: string | null;
          guardian_name: string | null;
          guardian_phone: string | null;
          address: string | null;
          admission_date: string;
          monthly_fee: number;
          status: string;
          belt_name: string | null;
          party_id: number | null;
          notes: string | null;
          created_at: string;
        }>(),
      partyBalances(db),
    ]);

    csv = toCsv(
      [
        'id',
        'sn',
        'nid_or_birth_certificate',
        'name',
        'gender',
        'dob',
        'phone',
        'guardian_name',
        'guardian_phone',
        'address',
        'admission_date',
        'monthly_fee',
        'status',
        'belt',
        'balance',
        'notes',
        'created_at',
      ],
      results.map((row) => [
        row.id,
        row.sn,
        row.reg_no,
        row.name,
        row.gender,
        row.dob,
        row.phone,
        row.guardian_name,
        row.guardian_phone,
        row.address,
        row.admission_date,
        row.monthly_fee,
        row.status,
        row.belt_name,
        row.party_id != null ? (balances.get(row.party_id) ?? 0) : 0,
        row.notes,
        row.created_at,
      ]),
    );
  } else if (table === 'attendance') {
    const { results } = await db
      .prepare(
        `SELECT a.date, a.student_id, s.sn, s.name, a.status
         FROM attendance a
         JOIN student s ON s.id = a.student_id
         ORDER BY a.date DESC, s.sn ASC`,
      )
      .all<{
        date: string;
        student_id: number;
        sn: number;
        name: string;
        status: string;
      }>();

    csv = toCsv(
      ['date', 'student_id', 'sn', 'name', 'status'],
      results.map((row) => [row.date, row.student_id, row.sn, row.name, row.status]),
    );
  } else if (table === 'charges') {
    const { results } = await db
      .prepare(
        `SELECT
           c.id,
           c.date,
           c.party_id,
           p.name AS party_name,
           c.category,
           c.month,
           c.amount,
           c.waived,
           c.sale_id,
           c.note,
           c.created_at
         FROM charge c
         JOIN party p ON p.id = c.party_id
         ORDER BY c.date DESC, c.id DESC`,
      )
      .all<{
        id: number;
        date: string;
        party_id: number;
        party_name: string;
        category: string;
        month: string | null;
        amount: number;
        waived: number;
        sale_id: number | null;
        note: string | null;
        created_at: string;
      }>();

    csv = toCsv(
      [
        'id',
        'date',
        'party_id',
        'party_name',
        'category',
        'month',
        'amount',
        'waived',
        'sale_id',
        'note',
        'created_at',
      ],
      results.map((row) => [
        row.id,
        row.date,
        row.party_id,
        row.party_name,
        row.category,
        row.month,
        row.amount,
        row.waived,
        row.sale_id,
        row.note,
        row.created_at,
      ]),
    );
  } else if (table === 'txns') {
    const { results } = await db
      .prepare(
        `SELECT
           t.id,
           t.date,
           t.direction,
           t.amount,
           t.category,
           t.method,
           t.party_id,
           p.name AS party_name,
           t.sale_id,
           t.note,
           t.created_at
         FROM txn t
         LEFT JOIN party p ON p.id = t.party_id
         ORDER BY t.date DESC, t.id DESC`,
      )
      .all<{
        id: number;
        date: string;
        direction: string;
        amount: number;
        category: string;
        method: string;
        party_id: number | null;
        party_name: string | null;
        sale_id: number | null;
        note: string | null;
        created_at: string;
      }>();

    csv = toCsv(
      [
        'id',
        'date',
        'direction',
        'amount',
        'category',
        'method',
        'party_id',
        'party_name',
        'sale_id',
        'note',
        'created_at',
      ],
      results.map((row) => [
        row.id,
        row.date,
        row.direction,
        row.amount,
        row.category,
        row.method,
        row.party_id,
        row.party_name,
        row.sale_id,
        row.note,
        row.created_at,
      ]),
    );
  } else if (table === 'products') {
    const { results } = await db
      .prepare(
        `SELECT id, name_en, name_bn, cost_price, sell_price, stock_qty, low_stock_at, active
         FROM product
         ORDER BY id ASC`,
      )
      .all<{
        id: number;
        name_en: string;
        name_bn: string | null;
        cost_price: number;
        sell_price: number;
        stock_qty: number;
        low_stock_at: number;
        active: number;
      }>();

    csv = toCsv(
      [
        'id',
        'name_en',
        'name_bn',
        'cost_price',
        'sell_price',
        'stock_qty',
        'low_stock_at',
        'active',
      ],
      results.map((row) => [
        row.id,
        row.name_en,
        row.name_bn,
        row.cost_price,
        row.sell_price,
        row.stock_qty,
        row.low_stock_at,
        row.active,
      ]),
    );
  } else {
    const { results } = await db
      .prepare(
        `SELECT
           s.id AS sale_id,
           s.date,
           s.party_id,
           pt.name AS party_name,
           si.product_id,
           p.name_en AS product_name,
           si.qty,
           si.unit_price,
           si.unit_cost,
           (si.qty * si.unit_price) AS line_total,
           s.total AS sale_total,
           s.note
         FROM sale_item si
         JOIN sale s ON s.id = si.sale_id
         JOIN product p ON p.id = si.product_id
         LEFT JOIN party pt ON pt.id = s.party_id
         ORDER BY s.date DESC, s.id DESC, si.id ASC`,
      )
      .all<{
        sale_id: number;
        date: string;
        party_id: number | null;
        party_name: string | null;
        product_id: number;
        product_name: string;
        qty: number;
        unit_price: number;
        unit_cost: number;
        line_total: number;
        sale_total: number;
        note: string | null;
      }>();

    csv = toCsv(
      [
        'sale_id',
        'date',
        'party_id',
        'party_name',
        'product_id',
        'product_name',
        'qty',
        'unit_price',
        'unit_cost',
        'line_total',
        'sale_total',
        'note',
      ],
      results.map((row) => [
        row.sale_id,
        row.date,
        row.party_id,
        row.party_name,
        row.product_id,
        row.product_name,
        row.qty,
        row.unit_price,
        row.unit_cost,
        row.line_total,
        row.sale_total,
        row.note,
      ]),
    );
  }

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${table}.csv"`,
    },
  });
});

export default r;
