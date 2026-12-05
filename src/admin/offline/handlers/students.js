import { z } from 'zod';
import { isDate } from '../../../../shared/dates';
import { ApiError } from '../errors.js';
import {
  balancesFor,
  byNameNoCase,
  clientIdSchema,
  currentBeltsFor,
  idParamSchema,
  isPausedInMonth,
  nowSqlUtc,
  parseZod,
  toStudentShape,
} from './_common.js';

const emptyToNull = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
const emptyOrNullToUndefined = (v) =>
  v === '' || v === null || v === undefined ? undefined : v;

const listQuerySchema = z.object({
  status: z.preprocess(
    (v) => (v === '' || v === undefined ? 'active' : v),
    z.enum(['active', 'left', 'all']),
  ),
  q: z.preprocess((v) => (typeof v === 'string' ? v.trim() : ''), z.string()),
  belt_id: z.preprocess(
    emptyOrNullToUndefined,
    z.coerce.number().int().positive().optional(),
  ),
});

const optionalText = z.preprocess(emptyToNull, z.string().trim().nullable().optional());
const optionalDate = z.preprocess(
  emptyToNull,
  z.string().refine(isDate, 'Invalid date').nullable().optional(),
);
const optionalGender = z.preprocess(
  emptyToNull,
  z.enum(['male', 'female', 'other']).nullable().optional(),
);

const createStudentSchema = z.object({
  id: clientIdSchema.optional(),
  party_id: clientIdSchema.optional(),
  admission_charge_id: clientIdSchema.optional(),
  promotion_id: clientIdSchema.optional(),
  name: z.string().trim().min(1),
  admission_date: z.string().refine(isDate, 'Invalid date'),
  sn: z.preprocess(emptyOrNullToUndefined, z.coerce.number().int().positive().optional()),
  reg_no: optionalText,
  gender: optionalGender,
  dob: optionalDate,
  phone: optionalText,
  guardian_name: optionalText,
  guardian_phone: optionalText,
  address: optionalText,
  monthly_fee: z.preprocess(
    emptyOrNullToUndefined,
    z.coerce.number().int().min(0).optional(),
  ),
  notes: optionalText,
  admission_fee: z.preprocess(
    emptyOrNullToUndefined,
    z.coerce.number().int().min(0).optional(),
  ),
  belt_id: z.preprocess(
    (v) => (v === '' ? null : v),
    z.coerce.number().int().positive().nullable().optional(),
  ),
});

const updateStudentSchema = z.object({
  sn: z.coerce.number().int().positive().optional(),
  reg_no: optionalText,
  name: z.string().trim().min(1).optional(),
  gender: optionalGender,
  dob: optionalDate,
  phone: optionalText,
  guardian_name: optionalText,
  guardian_phone: optionalText,
  address: optionalText,
  admission_date: z.string().refine(isDate, 'Invalid date').optional(),
  monthly_fee: z.coerce.number().int().min(0).optional(),
  status: z.enum(['active', 'left']).optional(),
  notes: optionalText,
});

async function hydrateStudents(db, rows, month) {
  if (rows.length === 0) return [];
  const studentIds = rows.map((r) => r.id);
  const [parties, beltsMap, pauses, balances] = await Promise.all([
    db.party.where('student_id').anyOf(studentIds).toArray(),
    currentBeltsFor(db, studentIds),
    db.fee_pause.where('student_id').anyOf(studentIds).toArray(),
    Promise.resolve(null), // computed after partyIds collected
  ]);
  void balances;

  const partyByStudent = new Map(parties.map((p) => [p.student_id, p]));
  const partyIds = parties.map((p) => p.id);
  const balanceMap = await balancesFor(db, partyIds);

  const pausesByStudent = new Map();
  for (const fp of pauses) {
    let list = pausesByStudent.get(fp.student_id);
    if (!list) {
      list = [];
      pausesByStudent.set(fp.student_id, list);
    }
    list.push(fp);
  }

  return rows
    .filter((r) => partyByStudent.has(r.id))
    .map((r) => {
      const party = partyByStudent.get(r.id);
      return toStudentShape(r, {
        partyId: party.id,
        belt: beltsMap.get(r.id) ?? null,
        paused: isPausedInMonth(pausesByStudent.get(r.id) ?? [], month),
        balance: balanceMap.get(party.id) ?? 0,
      });
    });
}

async function getStudentById(db, id, month) {
  const row = await db.student.get(id);
  if (!row) return null;
  const items = await hydrateStudents(db, [row], month);
  return items[0] ?? null;
}

async function listStudents({ query, db, ctx }) {
  const qParsed = parseZod(listQuerySchema, {
    status: query.status,
    q: query.q,
    belt_id: query.belt_id,
  });

  let rows = await db.student.toArray();
  if (qParsed.status !== 'all') {
    rows = rows.filter((s) => s.status === qParsed.status);
  }
  if (qParsed.q) {
    const ql = qParsed.q.toLowerCase();
    rows = rows.filter((s) =>
      [s.name, s.reg_no, s.phone, s.guardian_phone, String(s.sn)].some(
        (v) => v != null && String(v).toLowerCase().includes(ql),
      ),
    );
  }

  rows.sort(byNameNoCase);
  let items = await hydrateStudents(db, rows, ctx.currentMonth());
  if (qParsed.belt_id !== undefined) {
    items = items.filter((s) => s.belt?.id === qParsed.belt_id);
  }
  return { items };
}

async function getStudent({ params, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);
  const student = await getStudentById(db, id, ctx.currentMonth());
  if (!student) {
    throw new ApiError(404, 'not_found');
  }

  const [pauseRows, promoRows, belts] = await Promise.all([
    db.fee_pause.where('student_id').equals(id).toArray(),
    db.belt_promotion.where('student_id').equals(id).toArray(),
    db.belt.toArray(),
  ]);

  const pauses = pauseRows
    .slice()
    .sort((a, b) => b.from_month.localeCompare(a.from_month) || b.id - a.id)
    .map((fp) => ({
      id: fp.id,
      from_month: fp.from_month,
      to_month: fp.to_month ?? null,
      reason: fp.reason ?? null,
    }));

  const beltMap = new Map(belts.map((b) => [b.id, b]));
  const promotions = promoRows
    .slice()
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
    .map((bp) => {
      const b = beltMap.get(bp.belt_id);
      return {
        id: bp.id,
        belt_id: bp.belt_id,
        name_en: b?.name_en ?? '',
        name_bn: b?.name_bn ?? '',
        color_hex: b?.color_hex ?? '#ffffff',
        date: bp.date,
        note: bp.note ?? null,
      };
    });

  return { student, pauses, promotions };
}

async function createStudent({ body: rawBody, db, ctx }) {
  const body = parseZod(createStudentSchema, rawBody);
  const month = ctx.currentMonth();

  return db.transaction(
    'rw',
    [
      db.student,
      db.party,
      db.charge,
      db.belt_promotion,
      db.belt,
      db.fee_pause,
      db.txn,
      db.outbox,
    ],
    async () => {
      if (body.id !== undefined) {
        const existing = await getStudentById(db, body.id, month);
        if (existing) {
          return { student: existing };
        }
      }

      let sn = body.sn;
      if (sn !== undefined) {
        const taken = await db.student.where('sn').equals(sn).first();
        if (taken) {
          throw new ApiError(409, 'sn_taken');
        }
      } else {
        const all = await db.student.toArray();
        let maxSn = 0;
        for (const s of all) {
          if (s.sn > maxSn) maxSn = s.sn;
        }
        sn = maxSn + 1;
      }

      if (body.belt_id != null) {
        const belt = await db.belt.get(body.belt_id);
        if (!belt) {
          throw new ApiError(404, 'not_found');
        }
      }

      const studentId = body.id ?? ctx.newId();
      const partyId = body.party_id ?? ctx.newId();
      const admissionChargeId = body.admission_charge_id ?? ctx.newId();
      const promotionId = body.promotion_id ?? ctx.newId();
      const partyPhone = body.guardian_phone || body.phone || null;
      const createdAt = nowSqlUtc();

      await db.student.add({
        id: studentId,
        sn,
        reg_no: body.reg_no ?? null,
        name: body.name,
        gender: body.gender ?? null,
        dob: body.dob ?? null,
        phone: body.phone ?? null,
        guardian_name: body.guardian_name ?? null,
        guardian_phone: body.guardian_phone ?? null,
        address: body.address ?? null,
        photo_key: null,
        admission_date: body.admission_date,
        monthly_fee: body.monthly_fee ?? 0,
        status: 'active',
        notes: body.notes ?? null,
        created_at: createdAt,
        _op: ctx.opId,
      });

      await db.party.add({
        id: partyId,
        kind: 'student',
        student_id: studentId,
        name: body.name,
        phone: partyPhone,
        created_at: createdAt,
        _op: ctx.opId,
      });

      if (body.admission_fee && body.admission_fee > 0) {
        await db.charge.add({
          id: admissionChargeId,
          party_id: partyId,
          date: body.admission_date,
          amount: body.admission_fee,
          category: 'admission',
          month: null,
          sale_id: null,
          waived: 0,
          note: null,
          created_at: createdAt,
          _op: ctx.opId,
        });
      }

      if (body.belt_id != null) {
        await db.belt_promotion.add({
          id: promotionId,
          student_id: studentId,
          belt_id: body.belt_id,
          date: body.admission_date,
          note: null,
          _op: ctx.opId,
        });
      }

      await ctx.enqueue('POST', '/students', {
        ...body,
        id: studentId,
        party_id: partyId,
        admission_charge_id: admissionChargeId,
        promotion_id: promotionId,
      });

      const student = await getStudentById(db, studentId, month);
      return { student };
    },
  );
}

async function updateStudent({ params, body: rawBody, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);
  const body = parseZod(updateStudentSchema, rawBody);
  const month = ctx.currentMonth();

  return db.transaction(
    'rw',
    [
      db.student,
      db.party,
      db.belt,
      db.belt_promotion,
      db.fee_pause,
      db.charge,
      db.txn,
      db.outbox,
    ],
    async () => {
      const existing = await db.student.get(id);
      if (!existing) {
        throw new ApiError(404, 'not_found');
      }

      if (body.sn !== undefined && body.sn !== existing.sn) {
        const taken = await db.student
          .where('sn')
          .equals(body.sn)
          .filter((s) => s.id !== id)
          .first();
        if (taken) {
          throw new ApiError(409, 'sn_taken');
        }
      }

      const next = {
        sn: body.sn ?? existing.sn,
        reg_no: body.reg_no !== undefined ? body.reg_no : existing.reg_no,
        name: body.name ?? existing.name,
        gender: body.gender !== undefined ? body.gender : existing.gender,
        dob: body.dob !== undefined ? body.dob : existing.dob,
        phone: body.phone !== undefined ? body.phone : existing.phone,
        guardian_name:
          body.guardian_name !== undefined ? body.guardian_name : existing.guardian_name,
        guardian_phone:
          body.guardian_phone !== undefined ? body.guardian_phone : existing.guardian_phone,
        address: body.address !== undefined ? body.address : existing.address,
        admission_date: body.admission_date ?? existing.admission_date,
        monthly_fee: body.monthly_fee ?? existing.monthly_fee,
        status: body.status ?? existing.status,
        notes: body.notes !== undefined ? body.notes : existing.notes,
      };
      const partyPhone = next.guardian_phone || next.phone || null;

      await db.student.put({ ...existing, ...next });
      const party = await db.party.where('student_id').equals(id).first();
      if (party) {
        await db.party.put({ ...party, name: next.name, phone: partyPhone });
      }

      await ctx.enqueue('PUT', `/students/${id}`, body);
      const student = await getStudentById(db, id, month);
      return { student };
    },
  );
}

async function deleteStudent({ params, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);

  return db.transaction(
    'rw',
    [
      db.student,
      db.party,
      db.attendance,
      db.charge,
      db.txn,
      db.sale,
      db.belt_promotion,
      db.fee_pause,
      db.student_document,
      db.outbox,
    ],
    async () => {
      const existing = await db.student.get(id);
      if (!existing) {
        throw new ApiError(404, 'not_found');
      }

      const party = await db.party.where('student_id').equals(id).first();
      const hasAtt = (await db.attendance.where('student_id').equals(id).count()) > 0;
      let hasCharge = false;
      let hasTxn = false;
      let hasSale = false;
      if (party) {
        [hasCharge, hasTxn, hasSale] = await Promise.all([
          db.charge.where('party_id').equals(party.id).count().then((n) => n > 0),
          db.txn.where('party_id').equals(party.id).count().then((n) => n > 0),
          db.sale.where('party_id').equals(party.id).count().then((n) => n > 0),
        ]);
      }

      if (hasAtt || hasCharge || hasTxn || hasSale) {
        throw new ApiError(409, 'has_records');
      }

      await Promise.all([
        db.student.delete(id),
        db.party.where('student_id').equals(id).delete(),
        db.belt_promotion.where('student_id').equals(id).delete(),
        db.fee_pause.where('student_id').equals(id).delete(),
        db.student_document.where('student_id').equals(id).delete(),
      ]);

      await ctx.enqueue('DELETE', `/students/${id}`, null);
      return { ok: true };
    },
  );
}

export default [
  ['GET', '/students', listStudents],
  ['GET', '/students/:id', getStudent],
  ['POST', '/students', createStudent],
  ['PUT', '/students/:id', updateStudent],
  ['DELETE', '/students/:id', deleteStudent],
];
