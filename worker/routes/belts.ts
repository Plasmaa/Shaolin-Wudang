import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { isDate } from '../lib/dates';
import { err, parse } from '../lib/http';

const idParamSchema = z.coerce.number().int().positive();
const hexColorSchema = z.string().trim().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);

const createBeltSchema = z.object({
  name_en: z.string().trim().min(1),
  name_bn: z.string().trim().min(1),
  color_hex: hexColorSchema,
  grading_fee: z.coerce.number().int().min(0).default(0),
});

const updateBeltSchema = z.object({
  name_en: z.string().trim().min(1).optional(),
  name_bn: z.string().trim().min(1).optional(),
  color_hex: hexColorSchema.optional(),
  grading_fee: z.coerce.number().int().min(0).optional(),
  sort_order: z.coerce.number().int().min(0).optional(),
});

const reorderBeltsSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1),
});

const promoteSchema = z.object({
  belt_id: z.coerce.number().int().positive(),
  date: z.string().refine(isDate, 'Invalid date'),
  note: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().trim().nullable().optional(),
  ),
  charge_fee: z.boolean().optional().default(false),
  fee_amount: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? undefined : v),
    z.coerce.number().int().min(0).optional(),
  ),
});

interface BeltRow {
  id: number;
  name_en: string;
  name_bn: string;
  color_hex: string;
  sort_order: number;
  grading_fee: number;
  student_count: number;
}

const BELT_LIST_SQL = `
  SELECT b.id, b.name_en, b.name_bn, b.color_hex, b.sort_order, b.grading_fee,
         COUNT(cb.student_id) AS student_count
  FROM belt b
  LEFT JOIN (
    SELECT bp.student_id, bp.belt_id
    FROM (
      SELECT student_id, belt_id,
             ROW_NUMBER() OVER (PARTITION BY student_id ORDER BY date DESC, id DESC) AS rn
      FROM belt_promotion
    ) bp
    JOIN student s ON s.id = bp.student_id AND s.status = 'active'
    WHERE bp.rn = 1
  ) cb ON cb.belt_id = b.id
`;

const r = new Hono<AppEnv>();

r.get('/belts', async (c) => {
  const { results } = await c.env.DB
    .prepare(`${BELT_LIST_SQL} GROUP BY b.id ORDER BY b.sort_order ASC, b.id ASC`)
    .all<BeltRow>();
  return c.json({ items: results });
});

r.post('/belts', async (c) => {
  const body = parse(createBeltSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;
  const maxRow = await db
    .prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM belt')
    .first<{ next_order: number }>();
  const sortOrder = maxRow?.next_order ?? 1;

  const res = await db
    .prepare(
      `INSERT INTO belt (name_en, name_bn, color_hex, sort_order, grading_fee)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(body.name_en, body.name_bn, body.color_hex, sortOrder, body.grading_fee)
    .run();

  const belt = await db
    .prepare(`${BELT_LIST_SQL} WHERE b.id = ? GROUP BY b.id`)
    .bind(Number(res.meta.last_row_id))
    .first<BeltRow>();

  return c.json({ belt });
});

r.put('/belts/order', async (c) => {
  const body = parse(reorderBeltsSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;
  await db.batch(
    body.ids.map((id, idx) =>
      db.prepare('UPDATE belt SET sort_order = ? WHERE id = ?').bind(idx + 1, id),
    ),
  );
  return c.json({ ok: true });
});

r.put('/belts/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const body = parse(updateBeltSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const existing = await db
    .prepare('SELECT id, name_en, name_bn, color_hex, sort_order, grading_fee FROM belt WHERE id = ?')
    .bind(id)
    .first<{
      id: number;
      name_en: string;
      name_bn: string;
      color_hex: string;
      sort_order: number;
      grading_fee: number;
    }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  await db
    .prepare(
      `UPDATE belt
       SET name_en = ?, name_bn = ?, color_hex = ?, sort_order = ?, grading_fee = ?
       WHERE id = ?`,
    )
    .bind(
      body.name_en ?? existing.name_en,
      body.name_bn ?? existing.name_bn,
      body.color_hex ?? existing.color_hex,
      body.sort_order ?? existing.sort_order,
      body.grading_fee ?? existing.grading_fee,
      id,
    )
    .run();

  const belt = await db
    .prepare(`${BELT_LIST_SQL} WHERE b.id = ? GROUP BY b.id`)
    .bind(id)
    .first<BeltRow>();
  return c.json({ belt });
});

r.delete('/belts/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const db = c.env.DB;

  const existing = await db
    .prepare('SELECT id FROM belt WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const used = await db
    .prepare('SELECT 1 AS used FROM belt_promotion WHERE belt_id = ? LIMIT 1')
    .bind(id)
    .first<{ used: number }>();
  if (used) {
    return err(c, 409, 'in_use');
  }

  await db.prepare('DELETE FROM belt WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

r.post('/students/:id/promote', async (c) => {
  const studentId = parse(idParamSchema, c.req.param('id'));
  const body = parse(promoteSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const [studentRow, belt] = await Promise.all([
    db
      .prepare(
        `SELECT s.id, p.id AS party_id
         FROM student s
         JOIN party p ON p.student_id = s.id
         WHERE s.id = ?`,
      )
      .bind(studentId)
      .first<{ id: number; party_id: number }>(),
    db
      .prepare('SELECT id, name_en, name_bn, color_hex, grading_fee FROM belt WHERE id = ?')
      .bind(body.belt_id)
      .first<{
        id: number;
        name_en: string;
        name_bn: string;
        color_hex: string;
        grading_fee: number;
      }>(),
  ]);

  if (!studentRow || !belt) {
    return err(c, 404, 'not_found');
  }

  const note = body.note ?? null;
  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        'INSERT INTO belt_promotion (student_id, belt_id, date, note) VALUES (?, ?, ?, ?)',
      )
      .bind(studentId, belt.id, body.date, note),
  ];

  const feeAmount = body.fee_amount ?? belt.grading_fee;
  if (body.charge_fee && feeAmount > 0) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO charge (party_id, date, amount, category, month, note)
           VALUES (?, ?, ?, 'grading', NULL, ?)`,
        )
        .bind(studentRow.party_id, body.date, feeAmount, note),
    );
  }

  const results = await db.batch(stmts);
  const promotionId = Number(results[0].meta.last_row_id);

  return c.json({
    promotion: {
      id: promotionId,
      belt_id: belt.id,
      name_en: belt.name_en,
      name_bn: belt.name_bn,
      color_hex: belt.color_hex,
      date: body.date,
      note,
    },
  });
});

r.delete('/promotions/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const res = await c.env.DB
    .prepare('DELETE FROM belt_promotion WHERE id = ?')
    .bind(id)
    .run();
  if ((res.meta.changes ?? 0) === 0) {
    return err(c, 404, 'not_found');
  }
  return c.json({ ok: true });
});

export default r;
