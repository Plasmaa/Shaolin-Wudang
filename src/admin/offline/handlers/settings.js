import { z } from 'zod';
import { ApiError } from '../errors.js';
import { clientIdSchema, compareAsc, idParamSchema, parseZod } from './_common.js';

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

const directionFilterSchema = z.enum(['in', 'out']).optional();

function serializeCategory(row) {
  return {
    id: row.id,
    direction: row.direction,
    key: row.key,
    name_en: row.name_en,
    name_bn: row.name_bn,
    system: Boolean(row.system),
  };
}

async function loadSettingsMap(db) {
  const rows = await db.setting.toArray();
  rows.sort((a, b) => compareAsc(a.key, b.key));
  const settings = {};
  for (const row of rows) {
    settings[row.key] = row.value;
  }
  return settings;
}

async function getSettings({ db }) {
  return { settings: await loadSettingsMap(db) };
}

async function updateSettings({ body: rawBody, db, ctx }) {
  const body = parseZod(updateSettingsSchema, rawBody);
  const entries = Object.entries(body).filter(([, v]) => v !== undefined);

  return db.transaction('rw', [db.setting, db.outbox], async () => {
    for (const [key, value] of entries) {
      await db.setting.put({ key, value, _op: ctx.opId });
    }
    await ctx.enqueue('PUT', '/settings', body);
    return { settings: await loadSettingsMap(db) };
  });
}

async function listCategories({ query, db }) {
  const direction = parseZod(directionFilterSchema, query.direction || undefined);
  let rows = await db.category.toArray();
  if (direction) {
    rows = rows.filter((c) => c.direction === direction);
    rows.sort((a, b) => a.id - b.id);
  } else {
    rows.sort((a, b) => compareAsc(a.direction, b.direction) || a.id - b.id);
  }
  return { items: rows.map(serializeCategory) };
}

async function createCategory({ body: rawBody, db, ctx }) {
  const body = parseZod(createCategorySchema, rawBody);

  return db.transaction('rw', [db.category, db.outbox], async () => {
    if (body.id !== undefined) {
      const existingById = await db.category.get(body.id);
      if (existingById) {
        return { category: serializeCategory(existingById) };
      }
    }

    const existingKey = await db.category.where('key').equals(body.key).first();
    if (existingKey) {
      throw new ApiError(409, 'key_taken');
    }

    const id = body.id ?? ctx.newId();
    const row = {
      id,
      direction: body.direction,
      key: body.key,
      name_en: body.name_en,
      name_bn: body.name_bn,
      system: 0,
      _op: ctx.opId,
    };
    await db.category.add(row);
    await ctx.enqueue('POST', '/categories', { ...body, id });
    return { category: serializeCategory(row) };
  });
}

async function updateCategory({ params, body: rawBody, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);
  const body = parseZod(updateCategorySchema, rawBody);

  return db.transaction('rw', [db.category, db.outbox], async () => {
    const existing = await db.category.get(id);
    if (!existing) {
      throw new ApiError(404, 'not_found');
    }

    const updated = {
      ...existing,
      name_en: body.name_en ?? existing.name_en,
      name_bn: body.name_bn ?? existing.name_bn,
    };
    await db.category.put(updated);
    await ctx.enqueue('PUT', `/categories/${id}`, body);
    return { category: serializeCategory(updated) };
  });
}

async function deleteCategory({ params, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);

  return db.transaction('rw', [db.category, db.txn, db.outbox], async () => {
    const existing = await db.category.get(id);
    if (!existing) {
      throw new ApiError(404, 'not_found');
    }
    if (existing.system === 1) {
      throw new ApiError(409, 'system');
    }

    const used = await db.txn.filter((t) => t.category === existing.key).first();
    if (used) {
      throw new ApiError(409, 'in_use');
    }

    await db.category.delete(id);
    await ctx.enqueue('DELETE', `/categories/${id}`, null);
    return { ok: true };
  });
}

export default [
  ['GET', '/settings', getSettings],
  ['PUT', '/settings', updateSettings],
  ['GET', '/categories', listCategories],
  ['POST', '/categories', createCategory],
  ['PUT', '/categories/:id', updateCategory],
  ['DELETE', '/categories/:id', deleteCategory],
];
