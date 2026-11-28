/**
 * Shared helpers for local IndexedDB handlers (no default export so core.js skips this module).
 * Stable exports may be imported read-only by other handler modules.
 */
import { z } from 'zod';
import { isDate, isMonth } from '../../../../shared/dates';
import { computeBalance } from '../../../../shared/ledger';
import { ApiError } from '../errors.js';

export const clientIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const idParamSchema = z.coerce.number().int().positive();

export function parseZod(schema, data) {
  const res = schema.safeParse(data);
  if (!res.success) {
    throw new ApiError(400, 'validation', res.error.flatten());
  }
  return res.data;
}

export function assertDate(val, field = 'date') {
  if (typeof val !== 'string' || !isDate(val)) {
    throw new ApiError(400, 'validation', { fieldErrors: { [field]: [`Invalid ${field}`] } });
  }
  return val;
}

export function assertMonth(val, field = 'month') {
  if (typeof val !== 'string' || !isMonth(val)) {
    throw new ApiError(400, 'validation', { fieldErrors: { [field]: [`Invalid ${field}`] } });
  }
  return val;
}

export function photoUrl(photoKey) {
  return photoKey ? `/api/photos/${photoKey}` : null;
}

export function nowSqlUtc() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/** Case-insensitive comparison matching SQLite COLLATE NOCASE (ASCII fold). */
export function compareNoCase(a, b) {
  const la = String(a ?? '').toLowerCase();
  const lb = String(b ?? '').toLowerCase();
  if (la < lb) return -1;
  if (la > lb) return 1;
  return 0;
}

/** Sort rows by name COLLATE NOCASE ASC, id ASC. */
export function byNameNoCase(a, b) {
  return compareNoCase(a.name, b.name) || (a.id ?? a.student_id ?? 0) - (b.id ?? b.student_id ?? 0);
}

/** Case-sensitive ascending string comparison matching SQLite binary collation. */
export function compareAsc(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa < sb) return -1;
  if (sa > sb) return 1;
  return 0;
}

/**
 * Compute party balances = SUM(non-waived charges) - SUM(txn in) + SUM(txn out).
 * Returns Map<partyId, number>.
 */
export async function balancesFor(db, partyIds) {
  const result = new Map();
  let ids = partyIds;
  let charges;
  let txns;

  if (ids === undefined) {
    const [parties, allCharges, allTxns] = await Promise.all([
      db.party.toArray(),
      db.charge.toArray(),
      db.txn.toArray(),
    ]);
    ids = parties.map((p) => p.id);
    charges = allCharges;
    txns = allTxns;
  } else {
    const unique = Array.from(new Set(ids));
    if (unique.length === 0) return result;
    ids = unique;
    [charges, txns] = await Promise.all([
      db.charge.where('party_id').anyOf(unique).toArray(),
      db.txn.where('party_id').anyOf(unique).toArray(),
    ]);
  }

  const chargesByParty = new Map();
  for (const c of charges) {
    let list = chargesByParty.get(c.party_id);
    if (!list) {
      list = [];
      chargesByParty.set(c.party_id, list);
    }
    list.push(c);
  }

  const txnsByParty = new Map();
  for (const t of txns) {
    if (t.party_id == null) continue;
    let list = txnsByParty.get(t.party_id);
    if (!list) {
      list = [];
      txnsByParty.set(t.party_id, list);
    }
    list.push(t);
  }

  for (const pid of ids) {
    result.set(
      pid,
      computeBalance(chargesByParty.get(pid) ?? [], txnsByParty.get(pid) ?? []),
    );
  }
  return result;
}

/**
 * Return Map<studentId, BeltRow> for each student's current belt
 * (latest belt_promotion by date DESC, id DESC).
 */
export async function currentBeltsFor(db, studentIds) {
  const [belts, promos] = await Promise.all([
    db.belt.toArray(),
    studentIds === undefined
      ? db.belt_promotion.toArray()
      : studentIds.length === 0
        ? Promise.resolve([])
        : db.belt_promotion.where('student_id').anyOf(studentIds).toArray(),
  ]);

  const beltById = new Map(belts.map((b) => [b.id, b]));
  const latestByStudent = new Map();
  for (const p of promos) {
    const cur = latestByStudent.get(p.student_id);
    if (!cur || p.date > cur.date || (p.date === cur.date && p.id > cur.id)) {
      latestByStudent.set(p.student_id, p);
    }
  }

  const result = new Map();
  for (const [sid, p] of latestByStudent.entries()) {
    const b = beltById.get(p.belt_id);
    if (b) result.set(sid, b);
  }
  return result;
}

/** Check whether a fee_pause list marks the student paused in `month`. */
export function isPausedInMonth(pauses, month) {
  return pauses.some(
    (fp) => fp.from_month <= month && (fp.to_month == null || month <= fp.to_month),
  );
}

/** Format a student replica row + joined party/belt/paused/balance into the API Student shape. */
export function toStudentShape(row, { partyId, belt, paused, balance }) {
  return {
    id: row.id,
    sn: row.sn,
    reg_no: row.reg_no ?? null,
    name: row.name,
    gender: row.gender ?? null,
    dob: row.dob ?? null,
    phone: row.phone ?? null,
    guardian_name: row.guardian_name ?? null,
    guardian_phone: row.guardian_phone ?? null,
    address: row.address ?? null,
    photo_url: photoUrl(row.photo_key),
    admission_date: row.admission_date,
    monthly_fee: row.monthly_fee,
    status: row.status,
    notes: row.notes ?? null,
    created_at: row.created_at,
    party_id: partyId,
    belt: belt
      ? {
          id: belt.id,
          name_en: belt.name_en,
          name_bn: belt.name_bn,
          color_hex: belt.color_hex,
        }
      : null,
    paused: Boolean(paused),
    balance: balance ?? 0,
  };
}
