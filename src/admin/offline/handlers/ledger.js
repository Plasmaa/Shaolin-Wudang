import { z } from 'zod';
import { isDate, isMonth } from '../../../../shared/dates';
import { allocateFifo, computeBalance } from '../../../../shared/ledger';
import { ApiError } from '../errors.js';

const clientIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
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

function compileLike(q) {
  const escaped = q
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  return new RegExp(escaped, 'is');
}

function formatCharge(row) {
  return {
    id: row.id,
    party_id: row.party_id,
    date: row.date,
    amount: row.amount,
    category: row.category,
    month: row.month ?? null,
    sale_id: row.sale_id ?? null,
    waived: Boolean(row.waived),
    note: row.note ?? null,
  };
}

async function partyMetricsFor(db, partyIds) {
  const balances = new Map();
  const lastActivity = new Map();
  if (partyIds.length === 0) return { balances, lastActivity };

  const [charges, txns] = await Promise.all([
    db.charge.where('party_id').anyOf(partyIds).toArray(),
    db.txn.where('party_id').anyOf(partyIds).toArray(),
  ]);

  const chargesByParty = new Map();
  const txnsByParty = new Map();

  for (const c of charges) {
    const list = chargesByParty.get(c.party_id) ?? [];
    list.push(c);
    chargesByParty.set(c.party_id, list);

    const prev = lastActivity.get(c.party_id);
    if (!prev || c.date > prev) lastActivity.set(c.party_id, c.date);
  }

  for (const t of txns) {
    if (t.party_id === null || t.party_id === undefined) continue;
    const list = txnsByParty.get(t.party_id) ?? [];
    list.push(t);
    txnsByParty.set(t.party_id, list);

    const prev = lastActivity.get(t.party_id);
    if (!prev || t.date > prev) lastActivity.set(t.party_id, t.date);
  }

  for (const id of partyIds) {
    balances.set(id, computeBalance(chargesByParty.get(id) ?? [], txnsByParty.get(id) ?? []));
  }

  return { balances, lastActivity };
}

async function loadParty(db, id) {
  const row = await db.party.get(id);
  if (!row) return null;
  const { balances, lastActivity } = await partyMetricsFor(db, [id]);
  return {
    id: row.id,
    kind: row.kind,
    student_id: row.student_id ?? null,
    name: row.name,
    phone: row.phone ?? null,
    balance: balances.get(row.id) ?? 0,
    last_activity: lastActivity.get(row.id) ?? null,
  };
}

async function listParties({ query, db }) {
  const rawKind = (query.kind ?? '').trim();
  const q = (query.q ?? '').trim();

  let kind = null;
  if (rawKind !== '') {
    kind = parse(partyKindSchema, rawKind);
  }

  let rows = kind
    ? await db.party.where('kind').equals(kind).toArray()
    : await db.party.toArray();

  if (q !== '') {
    const re = compileLike(q);
    rows = rows.filter((p) => re.test(p.name) || re.test(p.phone ?? ''));
  }

  const { balances, lastActivity } = await partyMetricsFor(
    db,
    rows.map((r) => r.id),
  );

  const items = rows
    .map((row) => ({
      id: row.id,
      kind: row.kind,
      student_id: row.student_id ?? null,
      name: row.name,
      phone: row.phone ?? null,
      balance: balances.get(row.id) ?? 0,
      last_activity: lastActivity.get(row.id) ?? null,
    }))
    .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name) || a.id - b.id);

  let receivable = 0;
  let advance = 0;
  for (const item of items) {
    if (item.balance > 0) receivable += item.balance;
    else if (item.balance < 0) advance += Math.abs(item.balance);
  }

  return { items, totals: { receivable, advance } };
}

async function createParty({ body, db, ctx }) {
  const parsed = parse(createPartySchema, body);

  return db.transaction('rw', [db.party, db.charge, db.txn, db.outbox], async () => {
    if (parsed.id !== undefined) {
      const existing = await loadParty(db, parsed.id);
      if (existing) {
        return { party: existing };
      }
    }

    const id = parsed.id ?? ctx.newId();
    const phone = normalizeNullable(parsed.phone);
    await db.party.put({
      id,
      kind: parsed.kind,
      student_id: null,
      name: parsed.name,
      phone,
      _op: ctx.opId,
    });

    await ctx.enqueue('POST', '/parties', {
      id,
      kind: parsed.kind,
      name: parsed.name,
      phone,
    });

    return {
      party: {
        id,
        kind: parsed.kind,
        student_id: null,
        name: parsed.name,
        phone,
        balance: 0,
        last_activity: null,
      },
    };
  });
}

async function updateParty({ params, body, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const parsed = parse(updatePartySchema, body);

  return db.transaction('rw', [db.party, db.charge, db.txn, db.outbox], async () => {
    const existing = await db.party.get(id);
    if (!existing) throw new ApiError(404, 'not_found');

    const name = parsed.name ?? existing.name;
    const phone = parsed.phone !== undefined ? normalizeNullable(parsed.phone) : (existing.phone ?? null);

    await db.party.update(id, { name, phone });
    await ctx.enqueue('PUT', `/parties/${id}`, parsed);

    const party = await loadParty(db, id);
    return { party };
  });
}

async function deleteParty({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction('rw', [db.party, db.charge, db.txn, db.sale, db.outbox], async () => {
    const existing = await db.party.get(id);
    if (!existing) throw new ApiError(404, 'not_found');

    if (existing.kind === 'student' || existing.student_id !== null) {
      throw new ApiError(409, 'is_student');
    }

    const [chargeCount, txnCount, saleCount] = await Promise.all([
      db.charge.where('party_id').equals(id).count(),
      db.txn.where('party_id').equals(id).count(),
      db.sale.where('party_id').equals(id).count(),
    ]);
    if (chargeCount > 0 || txnCount > 0 || saleCount > 0) {
      throw new ApiError(409, 'has_records');
    }

    await db.party.delete(id);
    await ctx.enqueue('DELETE', `/parties/${id}`, null);
    return { ok: true };
  });
}

async function getPartyStatement({ params, db }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const party = await loadParty(db, id);
  if (!party) throw new ApiError(404, 'not_found');

  const [charges, txns] = await Promise.all([
    db.charge.where('party_id').equals(id).toArray(),
    db.txn.where('party_id').equals(id).toArray(),
  ]);

  charges.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  txns.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

  const totalCredit = txns.reduce(
    (sum, t) => sum + (t.direction === 'in' ? t.amount : -t.amount),
    0,
  );
  const fifoMap = allocateFifo(charges, totalCredit);

  const combined = [
    ...charges.map((row) => ({ kind: 'charge', sortType: 0, date: row.date, id: row.id, row })),
    ...txns.map((row) => ({ kind: 'txn', sortType: 1, date: row.date, id: row.id, row })),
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
        type: 'charge',
        id: ch.id,
        date: ch.date,
        amount: ch.amount,
        effect: 'debit',
        category: ch.category,
        method: null,
        month: ch.month ?? null,
        note: ch.note ?? null,
        waived,
        sale_id: ch.sale_id ?? null,
        ...(paidStatus !== undefined ? { paid_status: paidStatus } : {}),
        running_balance: runningBalance,
      };
    }

    const t = item.row;
    const effect = t.direction === 'in' ? 'credit' : 'debit';
    runningBalance += t.direction === 'in' ? -t.amount : t.amount;
    return {
      type: 'txn',
      id: t.id,
      date: t.date,
      amount: t.amount,
      effect,
      category: t.category,
      method: t.method,
      month: null,
      note: t.note ?? null,
      waived: false,
      sale_id: t.sale_id ?? null,
      running_balance: runningBalance,
    };
  });

  return { party, entries };
}

async function createCharge({ body, db, ctx }) {
  const parsed = parse(createChargeSchema, body);

  return db.transaction('rw', [db.charge, db.party, db.outbox], async () => {
    if (parsed.id !== undefined) {
      const existing = await db.charge.get(parsed.id);
      if (existing) {
        return { charge: formatCharge(existing) };
      }
    }

    const party = await db.party.get(parsed.party_id);
    if (!party) throw new ApiError(404, 'not_found');

    const month = parsed.month ?? null;
    const note = normalizeNullable(parsed.note);

    if (parsed.category === 'tuition' && month) {
      const existingCharges = await db.charge.where('party_id').equals(parsed.party_id).toArray();
      const dup = existingCharges.find((c) => c.category === 'tuition' && c.month === month);
      if (dup) throw new ApiError(409, 'duplicate_tuition_month');
    }

    const id = parsed.id ?? ctx.newId();
    const row = {
      id,
      party_id: parsed.party_id,
      date: parsed.date,
      amount: parsed.amount,
      category: parsed.category,
      month,
      sale_id: null,
      waived: 0,
      note,
      _op: ctx.opId,
    };
    await db.charge.put(row);

    await ctx.enqueue('POST', '/charges', {
      id,
      party_id: parsed.party_id,
      date: parsed.date,
      amount: parsed.amount,
      category: parsed.category,
      month,
      note,
    });

    return { charge: formatCharge(row) };
  });
}

async function updateCharge({ params, body, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const parsed = parse(updateChargeSchema, body);

  return db.transaction('rw', [db.charge, db.outbox], async () => {
    const existing = await db.charge.get(id);
    if (!existing) throw new ApiError(404, 'not_found');

    const amount = parsed.amount ?? existing.amount;
    const date = parsed.date ?? existing.date;
    const note = parsed.note !== undefined ? normalizeNullable(parsed.note) : (existing.note ?? null);
    const waived = parsed.waived !== undefined ? (parsed.waived ? 1 : 0) : existing.waived;

    await db.charge.update(id, { amount, date, note, waived });
    await ctx.enqueue('PUT', `/charges/${id}`, parsed);

    return {
      charge: formatCharge({
        ...existing,
        amount,
        date,
        note,
        waived,
      }),
    };
  });
}

async function deleteCharge({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction('rw', [db.charge, db.outbox], async () => {
    const existing = await db.charge.get(id);
    if (!existing) throw new ApiError(404, 'not_found');
    if (existing.sale_id !== null && existing.sale_id !== undefined) {
      throw new ApiError(409, 'linked_to_sale');
    }

    await db.charge.delete(id);
    await ctx.enqueue('DELETE', `/charges/${id}`, null);
    return { ok: true };
  });
}

export default [
  ['GET', '/parties', listParties],
  ['POST', '/parties', createParty],
  ['PUT', '/parties/:id', updateParty],
  ['DELETE', '/parties/:id', deleteParty],
  ['GET', '/parties/:id/statement', getPartyStatement],
  ['POST', '/charges', createCharge],
  ['PUT', '/charges/:id', updateCharge],
  ['DELETE', '/charges/:id', deleteCharge],
];
