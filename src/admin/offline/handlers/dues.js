import { z } from 'zod';
import { isMonth, prevMonth } from '../../../../shared/dates';
import { allocateFifo, computeBalance } from '../../../../shared/ledger';
import { ApiError } from '../errors.js';

const clientIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const monthSchema = z.string().refine(isMonth, 'Invalid month');

const generateSchema = z.object({
  month: monthSchema,
});

const pauseSchema = z.object({
  id: clientIdSchema.optional(),
  from_month: monthSchema,
  reason: z.string().trim().nullable().optional(),
});

const resumeSchema = z.object({
  resume_month: monthSchema,
});

function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parse(schema, data) {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ApiError(400, 'validation', result.error.flatten());
  }
  return result.data;
}

function normalizeNullable(val) {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatPause(row) {
  return {
    id: row.id,
    student_id: row.student_id,
    from_month: row.from_month,
    to_month: row.to_month ?? null,
    reason: row.reason ?? null,
  };
}

function pauseCoversMonth(fp, month) {
  return fp.from_month <= month && (fp.to_month === null || fp.to_month === undefined || month <= fp.to_month);
}

function paidPortionForCharge(charges, credit, targetChargeId) {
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

async function getDues({ query, db, ctx }) {
  const rawMonth = (query.month ?? '').trim();
  const month = rawMonth !== '' ? parse(monthSchema, rawMonth) : ctx.currentMonth();

  const [students, studentParties, pauses, monthCharges] = await Promise.all([
    db.student.toArray(),
    db.party.where('kind').equals('student').toArray(),
    db.fee_pause.toArray(),
    db.charge.where('month').equals(month).toArray(),
  ]);

  const partyByStudentId = new Map();
  for (const p of studentParties) {
    if (p.student_id !== null && p.student_id !== undefined) {
      partyByStudentId.set(p.student_id, p);
    }
  }

  const pausedStudentIds = new Set();
  for (const fp of pauses) {
    if (pauseCoversMonth(fp, month)) {
      pausedStudentIds.add(fp.student_id);
    }
  }

  const tuitionByPartyId = new Map();
  for (const ch of monthCharges) {
    if (ch.category === 'tuition') {
      tuitionByPartyId.set(ch.party_id, ch);
    }
  }

  const eligibleRows = [];
  for (const s of students) {
    const party = partyByStudentId.get(s.id);
    if (!party) continue;
    const charge = tuitionByPartyId.get(party.id) ?? null;
    if (s.status === 'active' || charge !== null) {
      eligibleRows.push({ student: s, party, charge });
    }
  }

  // Match SQL: ORDER BY s.name ASC, s.sn ASC (binary collation)
  eligibleRows.sort((a, b) => {
    if (a.student.name < b.student.name) return -1;
    if (a.student.name > b.student.name) return 1;
    return a.student.sn - b.student.sn;
  });

  const partyIds = eligibleRows.map((r) => r.party.id);
  const [allCharges, allTxns] = partyIds.length > 0
    ? await Promise.all([
        db.charge.where('party_id').anyOf(partyIds).toArray(),
        db.txn.where('party_id').anyOf(partyIds).toArray(),
      ])
    : [[], []];

  const chargesByParty = new Map();
  for (const ch of allCharges) {
    const list = chargesByParty.get(ch.party_id) ?? [];
    list.push(ch);
    chargesByParty.set(ch.party_id, list);
  }

  const txnsByParty = new Map();
  for (const t of allTxns) {
    if (t.party_id === null || t.party_id === undefined) continue;
    const list = txnsByParty.get(t.party_id) ?? [];
    list.push(t);
    txnsByParty.set(t.party_id, list);
  }

  let expected = 0;
  let collected = 0;

  const items = eligibleRows.map(({ student: s, party, charge }) => {
    const paused = pausedStudentIds.has(s.id);
    const waived = charge !== null ? Boolean(charge.waived) : false;
    const partyCharges = chargesByParty.get(party.id) ?? [];
    const partyTxns = txnsByParty.get(party.id) ?? [];
    const balance = computeBalance(partyCharges, partyTxns);

    let status;
    if (charge !== null) {
      if (waived) {
        status = 'waived';
      } else {
        const credit = partyTxns.reduce(
          (sum, t) => sum + (t.direction === 'in' ? t.amount : -t.amount),
          0,
        );
        const fifoMap = allocateFifo(partyCharges, credit);
        status = fifoMap.get(charge.id) ?? 'unpaid';
        expected += charge.amount;
        collected += paidPortionForCharge(partyCharges, credit, charge.id);
      }
    } else if (paused) {
      status = 'paused';
    } else {
      status = 'not_generated';
    }

    return {
      student_id: s.id,
      party_id: party.id,
      name: s.name,
      sn: s.sn,
      photo_url: s.photo_key ? `/api/photos/${s.photo_key}` : null,
      phone: s.phone ?? null,
      guardian_phone: s.guardian_phone ?? null,
      monthly_fee: s.monthly_fee,
      charge_id: charge ? charge.id : null,
      amount: charge ? charge.amount : null,
      waived,
      paused,
      status,
      balance,
    };
  });

  return {
    month,
    items,
    totals: {
      expected,
      collected,
      outstanding: expected - collected,
    },
  };
}

async function generateDues({ body, db, ctx }) {
  const parsed = parse(generateSchema, body);
  const month = parsed.month;
  const chargeDate = `${month}-01`;

  return db.transaction('rw', [db.student, db.party, db.fee_pause, db.charge, db.outbox], async () => {
    const [students, studentParties, pauses, monthCharges] = await Promise.all([
      db.student.where('status').equals('active').toArray(),
      db.party.where('kind').equals('student').toArray(),
      db.fee_pause.toArray(),
      db.charge.where('month').equals(month).toArray(),
    ]);

    const partyByStudentId = new Map();
    for (const p of studentParties) {
      if (p.student_id !== null && p.student_id !== undefined) {
        partyByStudentId.set(p.student_id, p);
      }
    }

    const pausedStudentIds = new Set();
    for (const fp of pauses) {
      if (pauseCoversMonth(fp, month)) {
        pausedStudentIds.add(fp.student_id);
      }
    }

    const existingTuitionParties = new Set();
    for (const ch of monthCharges) {
      if (ch.category === 'tuition') {
        existingTuitionParties.add(ch.party_id);
      }
    }

    const toInsert = [];
    for (const s of students) {
      if (s.monthly_fee <= 0) continue;
      if (s.admission_date.slice(0, 7) > month) continue;
      if (pausedStudentIds.has(s.id)) continue;
      const party = partyByStudentId.get(s.id);
      if (!party) continue;
      if (existingTuitionParties.has(party.id)) continue;

      existingTuitionParties.add(party.id);
      toInsert.push({
        id: ctx.newId(),
        party_id: party.id,
        date: chargeDate,
        amount: s.monthly_fee,
        category: 'tuition',
        month,
        sale_id: null,
        waived: 0,
        note: null,
        _op: ctx.opId,
      });
    }

    if (toInsert.length > 0) {
      await db.charge.bulkPut(toInsert);
    }

    // Send our charge ids so the server creates the same rows (later offline edits then match).
    const ids = Object.fromEntries(toInsert.map((c) => [String(c.party_id), c.id]));
    await ctx.enqueue('POST', '/dues/generate', { month, ids });
    return { created: toInsert.length };
  });
}

async function pauseStudent({ params, body, db, ctx }) {
  const studentId = parseId(params.id);
  if (!studentId) throw new ApiError(404, 'not_found');

  const parsed = parse(pauseSchema, body);

  return db.transaction('rw', [db.student, db.fee_pause, db.outbox], async () => {
    if (parsed.id !== undefined) {
      const existing = await db.fee_pause.get(parsed.id);
      if (existing) {
        return { pause: formatPause(existing) };
      }
    }

    const student = await db.student.get(studentId);
    if (!student) throw new ApiError(404, 'not_found');

    const pauses = await db.fee_pause.where('student_id').equals(studentId).toArray();
    const openPause = pauses.find((fp) => fp.to_month === null || fp.to_month === undefined);
    if (openPause) throw new ApiError(409, 'already_paused');

    const id = parsed.id ?? ctx.newId();
    const reason = normalizeNullable(parsed.reason);
    const row = {
      id,
      student_id: studentId,
      from_month: parsed.from_month,
      to_month: null,
      reason,
      _op: ctx.opId,
    };
    await db.fee_pause.put(row);

    await ctx.enqueue('POST', `/students/${studentId}/pause`, {
      id,
      from_month: parsed.from_month,
      reason,
    });

    return { pause: formatPause(row) };
  });
}

async function resumeStudent({ params, body, db, ctx }) {
  const studentId = parseId(params.id);
  if (!studentId) throw new ApiError(404, 'not_found');

  const parsed = parse(resumeSchema, body);

  return db.transaction('rw', [db.student, db.fee_pause, db.outbox], async () => {
    const student = await db.student.get(studentId);
    if (!student) throw new ApiError(404, 'not_found');

    const pauses = await db.fee_pause.where('student_id').equals(studentId).toArray();
    const openPause = pauses.find((fp) => fp.to_month === null || fp.to_month === undefined);
    if (!openPause) throw new ApiError(404, 'not_found');

    const toMonth = prevMonth(parsed.resume_month);
    if (toMonth < openPause.from_month) {
      await db.fee_pause.delete(openPause.id);
      await ctx.enqueue('POST', `/students/${studentId}/resume`, {
        resume_month: parsed.resume_month,
      });
      return { pause: formatPause(openPause) };
    }

    await db.fee_pause.update(openPause.id, { to_month: toMonth });
    await ctx.enqueue('POST', `/students/${studentId}/resume`, {
      resume_month: parsed.resume_month,
    });
    return {
      pause: {
        ...formatPause(openPause),
        to_month: toMonth,
      },
    };
  });
}

async function deletePause({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction('rw', [db.fee_pause, db.outbox], async () => {
    const existing = await db.fee_pause.get(id);
    if (!existing) throw new ApiError(404, 'not_found');

    await db.fee_pause.delete(id);
    await ctx.enqueue('DELETE', `/pauses/${id}`, null);
    return { ok: true };
  });
}

export default [
  ['GET', '/dues', getDues],
  ['POST', '/dues/generate', generateDues],
  ['POST', '/students/:id/pause', pauseStudent],
  ['POST', '/students/:id/resume', resumeStudent],
  ['DELETE', '/pauses/:id', deletePause],
];
