import { z } from 'zod';
import { isDate } from '../../../../shared/dates';
import { ApiError } from '../errors.js';
import {
  clientIdSchema,
  currentBeltsFor,
  idParamSchema,
  nowSqlUtc,
  parseZod,
} from './_common.js';

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);

const createBeltSchema = z.object({
  id: clientIdSchema.optional(),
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
  id: clientIdSchema.optional(),
  charge_id: clientIdSchema.optional(),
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

async function activeBeltCounts(db) {
  const activeStudents = await db.student.where('status').equals('active').toArray();
  const activeIds = activeStudents.map((s) => s.id);
  const currentBelts = await currentBeltsFor(db, activeIds);
  const counts = new Map();
  for (const belt of currentBelts.values()) {
    counts.set(belt.id, (counts.get(belt.id) ?? 0) + 1);
  }
  return counts;
}

function serializeBelt(belt, count) {
  return {
    id: belt.id,
    name_en: belt.name_en,
    name_bn: belt.name_bn,
    color_hex: belt.color_hex,
    sort_order: belt.sort_order,
    grading_fee: belt.grading_fee,
    student_count: count ?? 0,
  };
}

async function listBelts({ db }) {
  const [belts, counts] = await Promise.all([db.belt.toArray(), activeBeltCounts(db)]);
  belts.sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  return { items: belts.map((b) => serializeBelt(b, counts.get(b.id))) };
}

async function createBelt({ body: rawBody, db, ctx }) {
  const body = parseZod(createBeltSchema, rawBody);

  return db.transaction(
    'rw',
    [db.belt, db.student, db.belt_promotion, db.outbox],
    async () => {
      if (body.id !== undefined) {
        const existing = await db.belt.get(body.id);
        if (existing) {
          const counts = await activeBeltCounts(db);
          return { belt: serializeBelt(existing, counts.get(existing.id)) };
        }
      }

      const allBelts = await db.belt.toArray();
      let maxOrder = 0;
      for (const b of allBelts) {
        if (b.sort_order > maxOrder) maxOrder = b.sort_order;
      }
      const sortOrder = maxOrder + 1;
      const id = body.id ?? ctx.newId();

      const row = {
        id,
        name_en: body.name_en,
        name_bn: body.name_bn,
        color_hex: body.color_hex,
        sort_order: sortOrder,
        grading_fee: body.grading_fee,
        _op: ctx.opId,
      };
      await db.belt.add(row);

      await ctx.enqueue('POST', '/belts', { ...body, id });
      return { belt: serializeBelt(row, 0) };
    },
  );
}

async function reorderBelts({ body: rawBody, db, ctx }) {
  const body = parseZod(reorderBeltsSchema, rawBody);

  return db.transaction('rw', [db.belt, db.outbox], async () => {
    for (let idx = 0; idx < body.ids.length; idx++) {
      await db.belt.update(body.ids[idx], { sort_order: idx + 1 });
    }
    await ctx.enqueue('PUT', '/belts/order', body);
    return { ok: true };
  });
}

async function updateBelt({ params, body: rawBody, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);
  const body = parseZod(updateBeltSchema, rawBody);

  return db.transaction(
    'rw',
    [db.belt, db.student, db.belt_promotion, db.outbox],
    async () => {
      const existing = await db.belt.get(id);
      if (!existing) {
        throw new ApiError(404, 'not_found');
      }

      const updated = {
        ...existing,
        name_en: body.name_en ?? existing.name_en,
        name_bn: body.name_bn ?? existing.name_bn,
        color_hex: body.color_hex ?? existing.color_hex,
        sort_order: body.sort_order ?? existing.sort_order,
        grading_fee: body.grading_fee ?? existing.grading_fee,
      };
      await db.belt.put(updated);
      await ctx.enqueue('PUT', `/belts/${id}`, body);

      const counts = await activeBeltCounts(db);
      return { belt: serializeBelt(updated, counts.get(id)) };
    },
  );
}

async function deleteBelt({ params, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);

  return db.transaction('rw', [db.belt, db.belt_promotion, db.outbox], async () => {
    const existing = await db.belt.get(id);
    if (!existing) {
      throw new ApiError(404, 'not_found');
    }
    const used = await db.belt_promotion.where('belt_id').equals(id).first();
    if (used) {
      throw new ApiError(409, 'in_use');
    }
    await db.belt.delete(id);
    await ctx.enqueue('DELETE', `/belts/${id}`, null);
    return { ok: true };
  });
}

async function promoteStudent({ params, body: rawBody, db, ctx }) {
  const studentId = parseZod(idParamSchema, params.id);
  const body = parseZod(promoteSchema, rawBody);

  return db.transaction(
    'rw',
    [db.student, db.party, db.belt, db.belt_promotion, db.charge, db.outbox],
    async () => {
      if (body.id !== undefined) {
        const existing = await db.belt_promotion.get(body.id);
        if (existing) {
          const existingBelt = await db.belt.get(existing.belt_id);
          return {
            promotion: {
              id: existing.id,
              belt_id: existing.belt_id,
              name_en: existingBelt?.name_en ?? '',
              name_bn: existingBelt?.name_bn ?? '',
              color_hex: existingBelt?.color_hex ?? '#ffffff',
              date: existing.date,
              note: existing.note ?? null,
            },
          };
        }
      }

      const [student, party, belt] = await Promise.all([
        db.student.get(studentId),
        db.party.where('student_id').equals(studentId).first(),
        db.belt.get(body.belt_id),
      ]);
      if (!student || !party || !belt) {
        throw new ApiError(404, 'not_found');
      }

      const promotionId = body.id ?? ctx.newId();
      const chargeId = body.charge_id ?? ctx.newId();
      const note = body.note ?? null;

      await db.belt_promotion.add({
        id: promotionId,
        student_id: studentId,
        belt_id: belt.id,
        date: body.date,
        note,
        _op: ctx.opId,
      });

      const feeAmount = body.fee_amount ?? belt.grading_fee;
      if (body.charge_fee && feeAmount > 0) {
        await db.charge.add({
          id: chargeId,
          party_id: party.id,
          date: body.date,
          amount: feeAmount,
          category: 'grading',
          month: null,
          sale_id: null,
          waived: 0,
          note,
          created_at: nowSqlUtc(),
          _op: ctx.opId,
        });
      }

      await ctx.enqueue('POST', `/students/${studentId}/promote`, {
        ...body,
        id: promotionId,
        charge_id: chargeId,
      });

      return {
        promotion: {
          id: promotionId,
          belt_id: belt.id,
          name_en: belt.name_en,
          name_bn: belt.name_bn,
          color_hex: belt.color_hex,
          date: body.date,
          note,
        },
      };
    },
  );
}

async function deletePromotion({ params, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);

  return db.transaction('rw', [db.belt_promotion, db.outbox], async () => {
    const existing = await db.belt_promotion.get(id);
    if (!existing) {
      throw new ApiError(404, 'not_found');
    }
    await db.belt_promotion.delete(id);
    await ctx.enqueue('DELETE', `/promotions/${id}`, null);
    return { ok: true };
  });
}

export default [
  ['GET', '/belts', listBelts],
  ['POST', '/belts', createBelt],
  ['PUT', '/belts/order', reorderBelts],
  ['PUT', '/belts/:id', updateBelt],
  ['DELETE', '/belts/:id', deleteBelt],
  ['POST', '/students/:id/promote', promoteStudent],
  ['DELETE', '/promotions/:id', deletePromotion],
];
