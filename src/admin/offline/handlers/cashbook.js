import { z } from 'zod';
import { isDate } from '../../../../shared/dates';
import { ApiError } from '../errors.js';

const clientIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const directionSchema = z.enum(['in', 'out']);
const methodSchema = z.enum(['cash', 'bkash', 'nagad', 'bank']);
const dateSchema = z.string().refine(isDate, 'Invalid date');
const partyIdParamSchema = z.coerce.number().int().positive();

const createTxnSchema = z.object({
  id: clientIdSchema.optional(),
  date: dateSchema,
  direction: directionSchema,
  amount: z.number().int().positive(),
  category: z.string().trim().min(1),
  method: methodSchema.default('cash'),
  party_id: z.number().int().positive().nullable().optional(),
  note: z.string().trim().nullable().optional(),
});

const updateTxnSchema = z.object({
  date: dateSchema.optional(),
  direction: directionSchema.optional(),
  amount: z.number().int().positive().optional(),
  category: z.string().trim().min(1).optional(),
  method: methodSchema.optional(),
  party_id: z.number().int().positive().nullable().optional(),
  note: z.string().trim().nullable().optional(),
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

function normalizeNote(val) {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatTxn(row, partyName) {
  return {
    id: row.id,
    date: row.date,
    direction: row.direction,
    amount: row.amount,
    category: row.category,
    method: row.method,
    party_id: row.party_id ?? null,
    party_name: partyName ?? null,
    sale_id: row.sale_id ?? null,
    note: row.note ?? null,
  };
}

async function loadTxn(db, id) {
  const row = await db.txn.get(id);
  if (!row) return null;
  let partyName = null;
  if (row.party_id !== null && row.party_id !== undefined) {
    const party = await db.party.get(row.party_id);
    partyName = party ? party.name : null;
  }
  return formatTxn(row, partyName);
}

async function listTxns({ query, db }) {
  const rawFrom = (query.from ?? '').trim();
  const rawTo = (query.to ?? '').trim();
  const rawDirection = (query.direction ?? '').trim();
  const rawCategory = (query.category ?? '').trim();
  const rawMethod = (query.method ?? '').trim();
  const rawPartyId = (query.party_id ?? '').trim();

  const fromDate = rawFrom !== '' ? parse(dateSchema, rawFrom) : null;
  const toDate = rawTo !== '' ? parse(dateSchema, rawTo) : null;
  const direction = rawDirection !== '' ? parse(directionSchema, rawDirection) : null;
  const category = rawCategory !== '' ? rawCategory : null;
  const method = rawMethod !== '' ? parse(methodSchema, rawMethod) : null;
  const partyId = rawPartyId !== '' ? parse(partyIdParamSchema, rawPartyId) : null;

  const [allTxns, allParties] = await Promise.all([db.txn.toArray(), db.party.toArray()]);

  const partyNameById = new Map();
  for (const p of allParties) {
    partyNameById.set(p.id, p.name);
  }

  let openingBalance = 0;
  const filtered = [];

  for (const t of allTxns) {
    if (fromDate && t.date < fromDate) {
      openingBalance += t.direction === 'in' ? t.amount : -t.amount;
    }

    if (fromDate && t.date < fromDate) continue;
    if (toDate && t.date > toDate) continue;
    if (direction && t.direction !== direction) continue;
    if (category && t.category !== category) continue;
    if (method && t.method !== method) continue;
    if (partyId !== null && t.party_id !== partyId) continue;

    filtered.push(t);
  }

  filtered.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  let totalIn = 0;
  let totalOut = 0;
  const items = filtered.map((t) => {
    if (t.direction === 'in') totalIn += t.amount;
    else totalOut += t.amount;
    const partyName = t.party_id != null ? (partyNameById.get(t.party_id) ?? null) : null;
    return formatTxn(t, partyName);
  });

  return {
    items,
    totals: {
      in: totalIn,
      out: totalOut,
      net: totalIn - totalOut,
    },
    opening_balance: openingBalance,
  };
}

async function createTxn({ body, db, ctx }) {
  const parsed = parse(createTxnSchema, body);

  return db.transaction('rw', [db.txn, db.party, db.outbox], async () => {
    if (parsed.id !== undefined) {
      const existing = await loadTxn(db, parsed.id);
      if (existing) {
        return { txn: existing };
      }
    }

    const partyId = parsed.party_id ?? null;
    let partyName = null;
    if (partyId !== null) {
      const party = await db.party.get(partyId);
      if (!party) throw new ApiError(404, 'not_found');
      partyName = party.name;
    }

    const id = parsed.id ?? ctx.newId();
    const note = normalizeNote(parsed.note);
    const row = {
      id,
      date: parsed.date,
      direction: parsed.direction,
      amount: parsed.amount,
      category: parsed.category,
      method: parsed.method,
      party_id: partyId,
      sale_id: null,
      note,
      _op: ctx.opId,
    };
    await db.txn.put(row);

    await ctx.enqueue('POST', '/txns', {
      id,
      date: parsed.date,
      direction: parsed.direction,
      amount: parsed.amount,
      category: parsed.category,
      method: parsed.method,
      party_id: partyId,
      note,
    });

    return { txn: formatTxn(row, partyName) };
  });
}

async function updateTxn({ params, body, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const parsed = parse(updateTxnSchema, body);

  return db.transaction('rw', [db.txn, db.party, db.outbox], async () => {
    const existing = await db.txn.get(id);
    if (!existing) throw new ApiError(404, 'not_found');

    const nextPartyId = parsed.party_id !== undefined ? parsed.party_id : (existing.party_id ?? null);
    let partyName = null;
    if (nextPartyId !== null) {
      const party = await db.party.get(nextPartyId);
      if (!party) throw new ApiError(404, 'not_found');
      partyName = party.name;
    }

    const date = parsed.date ?? existing.date;
    const direction = parsed.direction ?? existing.direction;
    const amount = parsed.amount ?? existing.amount;
    const category = parsed.category ?? existing.category;
    const method = parsed.method ?? existing.method;
    const note = parsed.note !== undefined ? normalizeNote(parsed.note) : (existing.note ?? null);

    await db.txn.update(id, {
      date,
      direction,
      amount,
      category,
      method,
      party_id: nextPartyId,
      note,
    });

    await ctx.enqueue('PUT', `/txns/${id}`, parsed);

    return {
      txn: formatTxn(
        {
          ...existing,
          date,
          direction,
          amount,
          category,
          method,
          party_id: nextPartyId,
          note,
        },
        partyName,
      ),
    };
  });
}

async function deleteTxn({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction('rw', [db.txn, db.outbox], async () => {
    const existing = await db.txn.get(id);
    if (!existing) throw new ApiError(404, 'not_found');
    if (existing.sale_id !== null && existing.sale_id !== undefined) {
      throw new ApiError(409, 'linked_to_sale');
    }

    await db.txn.delete(id);
    await ctx.enqueue('DELETE', `/txns/${id}`, null);
    return { ok: true };
  });
}

export default [
  ['GET', '/txns', listTxns],
  ['POST', '/txns', createTxn],
  ['PUT', '/txns/:id', updateTxn],
  ['DELETE', '/txns/:id', deleteTxn],
];
