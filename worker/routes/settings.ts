import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { clientIdSchema, err, parse } from '../lib/http';
import { buildTrashPayload, trashStatement } from '../lib/trash';

const nonNegIntString = z.union([
  z.string().regex(/^\d+$/, 'Must be a non-negative integer'),
  z.number().int().min(0).transform(String),
]);

const deliveryChargeString = z.union([
  z
    .string()
    .regex(/^\d+$/, 'Must be a non-negative integer')
    .refine((s) => Number(s) <= 10000, 'Must be at most 10000'),
  z.number().int().min(0).max(10000).transform(String),
]);

const updateSettingsSchema = z
  .object({
    school_name: z.string().trim().min(1).optional(),
    school_address: z.string().trim().max(200).optional(),
    school_phone: z.string().trim().max(40).optional(),
    default_monthly_fee: nonNegIntString.optional(),
    admission_fee: nonNegIntString.optional(),
    delivery_charge_inside_dhaka: deliveryChargeString.optional(),
    delivery_charge_outside_dhaka: deliveryChargeString.optional(),
    whatsapp_country_code: z
      .union([
        z.string().trim().regex(/^\d{1,5}$/, 'Must be 1-5 digits'),
        z.number().int().min(1).max(99999).transform(String),
      ])
      .optional(),
    reminder_template_en: z.string().min(1).optional(),
    reminder_template_bn: z.string().min(1).optional(),
  })
  .strict();

const categoryKeyRegex = /^[a-z0-9_]{2,30}$/;

const createCategorySchema = z.object({
  id: clientIdSchema.optional(),
  direction: z.enum(['in', 'out']),
  key: z.string().regex(categoryKeyRegex, 'Key must match /^[a-z0-9_]{2,30}$/'),
  name_en: z.string().trim().min(1),
  name_bn: z.string().trim().min(1),
});

const updateCategorySchema = z.object({
  name_en: z.string().trim().min(1).optional(),
  name_bn: z.string().trim().min(1).optional(),
});

const idParamSchema = z.coerce.number().int().positive();

const directionFilterSchema = z.enum(['in', 'out']).optional();

interface CategoryRow {
  id: number;
  direction: 'in' | 'out';
  key: string;
  name_en: string;
  name_bn: string;
  system: number;
}

function serializeCategory(row: CategoryRow) {
  return {
    id: row.id,
    direction: row.direction,
    key: row.key,
    name_en: row.name_en,
    name_bn: row.name_bn,
    system: Boolean(row.system),
  };
}

async function loadSettingsMap(db: D1Database): Promise<Record<string, string>> {
  const { results } = await db
    .prepare('SELECT key, value FROM setting ORDER BY key ASC')
    .all<{ key: string; value: string }>();
  const settings: Record<string, string> = {};
  for (const row of results) {
    settings[row.key] = row.value;
  }
  return settings;
}

const r = new Hono<AppEnv>();

r.get('/settings', async (c) => {
  const settings = await loadSettingsMap(c.env.DB);
  return c.json({ settings });
});

r.put('/settings', async (c) => {
  const body = parse(updateSettingsSchema, await c.req.json().catch(() => null));
  const entries = Object.entries(body).filter(
    (pair): pair is [string, string] => pair[1] !== undefined,
  );

  if (entries.length > 0) {
    const stmts = entries.map(([key, value]) =>
      c.env.DB
        .prepare(
          'INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .bind(key, value),
    );
    await c.env.DB.batch(stmts);
  }

  const settings = await loadSettingsMap(c.env.DB);
  return c.json({ settings });
});

r.get('/categories', async (c) => {
  const direction = parse(directionFilterSchema, c.req.query('direction') || undefined);
  const query = direction
    ? c.env.DB
        .prepare(
          'SELECT id, direction, key, name_en, name_bn, system FROM category WHERE direction = ? ORDER BY id ASC',
        )
        .bind(direction)
    : c.env.DB.prepare(
        'SELECT id, direction, key, name_en, name_bn, system FROM category ORDER BY direction ASC, id ASC',
      );

  const { results } = await query.all<CategoryRow>();
  return c.json({ items: results.map(serializeCategory) });
});

r.post('/categories', async (c) => {
  const body = parse(createCategorySchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  if (body.id !== undefined) {
    const existingById = await db
      .prepare('SELECT id, direction, key, name_en, name_bn, system FROM category WHERE id = ?')
      .bind(body.id)
      .first<CategoryRow>();
    if (existingById) {
      return c.json({ category: serializeCategory(existingById) }, 200);
    }
  }

  const existing = await db
    .prepare('SELECT id FROM category WHERE key = ?')
    .bind(body.key)
    .first<{ id: number }>();
  if (existing) {
    return err(c, 409, 'key_taken');
  }

  const id = body.id ?? newId();
  let row: CategoryRow | null = null;
  try {
    await db
      .prepare(
        'INSERT INTO category (id, direction, key, name_en, name_bn, system) VALUES (?, ?, ?, ?, ?, 0)',
      )
      .bind(id, body.direction, body.key, body.name_en, body.name_bn)
      .run();
    row = await db
      .prepare('SELECT id, direction, key, name_en, name_bn, system FROM category WHERE id = ?')
      .bind(id)
      .first<CategoryRow>();
  } catch (e) {
    if (String(e).toLowerCase().includes('unique')) {
      return err(c, 409, 'key_taken');
    }
    throw e;
  }

  if (!row) {
    return err(c, 500, 'internal_error');
  }
  return c.json({ category: serializeCategory(row) });
});

r.put('/categories/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const body = parse(updateCategorySchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const existing = await db
    .prepare('SELECT id, direction, key, name_en, name_bn, system FROM category WHERE id = ?')
    .bind(id)
    .first<CategoryRow>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const nameEn = body.name_en ?? existing.name_en;
  const nameBn = body.name_bn ?? existing.name_bn;

  await db
    .prepare('UPDATE category SET name_en = ?, name_bn = ? WHERE id = ?')
    .bind(nameEn, nameBn, id)
    .run();

  return c.json({
    category: serializeCategory({
      ...existing,
      name_en: nameEn,
      name_bn: nameBn,
    }),
  });
});

r.delete('/categories/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const db = c.env.DB;

  const existing = await db
    .prepare('SELECT * FROM category WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; key: string; name_en: string; system: number }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  if (existing.system === 1) {
    return err(c, 409, 'system');
  }

  const used = await db
    .prepare('SELECT 1 AS used FROM txn WHERE category = ? LIMIT 1')
    .bind(existing.key)
    .first<{ used: number }>();
  if (used) {
    return err(c, 409, 'in_use');
  }

  await db.batch([
    trashStatement(db, {
      kind: 'category',
      label: `Category ${existing.name_en}`,
      payload: buildTrashPayload({ category: [existing] }),
    }),
    db.prepare('DELETE FROM category WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

export default r;
