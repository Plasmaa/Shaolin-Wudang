import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { currentMonthDhaka, isDate } from '../lib/dates';
import { clientIdSchema, err, parse } from '../lib/http';
import { partyBalances } from '../lib/ledger';
import { buildTrashPayload, trashStatement } from '../lib/trash';

const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
const PHOTO_MIME_TO_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

const emptyToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const emptyOrNullToUndefined = (v: unknown) =>
  v === '' || v === null || v === undefined ? undefined : v;

const idParamSchema = z.coerce.number().int().positive();

const listQuerySchema = z.object({
  status: z.preprocess(
    (v) => (v === '' || v === undefined ? 'active' : v),
    z.enum(['active', 'left', 'all']),
  ),
  q: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() : ''),
    z.string(),
  ),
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

interface StudentRow {
  id: number;
  sn: number;
  reg_no: string | null;
  name: string;
  gender: 'male' | 'female' | 'other' | null;
  dob: string | null;
  phone: string | null;
  guardian_name: string | null;
  guardian_phone: string | null;
  address: string | null;
  photo_key: string | null;
  admission_date: string;
  monthly_fee: number;
  status: 'active' | 'left';
  notes: string | null;
  created_at: string;
  party_id: number;
  belt_id: number | null;
  belt_name_en: string | null;
  belt_name_bn: string | null;
  belt_color_hex: string | null;
  paused: number;
}

const STUDENT_SELECT = `
  SELECT
    s.id, s.sn, s.reg_no, s.name, s.gender, s.dob, s.phone,
    s.guardian_name, s.guardian_phone, s.address, s.photo_key,
    s.admission_date, s.monthly_fee, s.status, s.notes, s.created_at,
    p.id AS party_id,
    cb.belt_id, cb.name_en AS belt_name_en, cb.name_bn AS belt_name_bn, cb.color_hex AS belt_color_hex,
    EXISTS (
      SELECT 1 FROM fee_pause fp
      WHERE fp.student_id = s.id
        AND fp.from_month <= ?
        AND (fp.to_month IS NULL OR ? <= fp.to_month)
    ) AS paused
  FROM student s
  JOIN party p ON p.student_id = s.id
  LEFT JOIN (
    SELECT bp.student_id, b.id AS belt_id, b.name_en, b.name_bn, b.color_hex
    FROM (
      SELECT student_id, belt_id,
             ROW_NUMBER() OVER (PARTITION BY student_id ORDER BY date DESC, id DESC) AS rn
      FROM belt_promotion
    ) bp
    JOIN belt b ON b.id = bp.belt_id
    WHERE bp.rn = 1
  ) cb ON cb.student_id = s.id
`;

function formatStudent(row: StudentRow, balances: Map<number, number>) {
  return {
    id: row.id,
    sn: row.sn,
    reg_no: row.reg_no,
    name: row.name,
    gender: row.gender,
    dob: row.dob,
    phone: row.phone,
    guardian_name: row.guardian_name,
    guardian_phone: row.guardian_phone,
    address: row.address,
    photo_url: row.photo_key ? `/api/photos/${row.photo_key}` : null,
    admission_date: row.admission_date,
    monthly_fee: row.monthly_fee,
    status: row.status,
    notes: row.notes,
    created_at: row.created_at,
    party_id: row.party_id,
    belt: row.belt_id
      ? {
          id: row.belt_id,
          name_en: row.belt_name_en!,
          name_bn: row.belt_name_bn!,
          color_hex: row.belt_color_hex!,
        }
      : null,
    paused: Boolean(row.paused),
    balance: balances.get(row.party_id) ?? 0,
  };
}

async function getStudentById(db: D1Database, id: number) {
  const month = currentMonthDhaka();
  const row = await db
    .prepare(`${STUDENT_SELECT} WHERE s.id = ?`)
    .bind(month, month, id)
    .first<StudentRow>();
  if (!row) return null;
  const balances = await partyBalances(db, [row.party_id]);
  return formatStudent(row, balances);
}

function isSnUniqueError(e: unknown): boolean {
  return e instanceof Error && e.message.includes('UNIQUE constraint failed: student.sn');
}

const r = new Hono<AppEnv>();

r.get('/students', async (c) => {
  const query = parse(listQuerySchema, {
    status: c.req.query('status'),
    q: c.req.query('q'),
    belt_id: c.req.query('belt_id'),
  });

  const month = currentMonthDhaka();
  const where: string[] = [];
  const params: unknown[] = [month, month];

  if (query.status !== 'all') {
    where.push('s.status = ?');
    params.push(query.status);
  }
  if (query.belt_id !== undefined) {
    where.push('cb.belt_id = ?');
    params.push(query.belt_id);
  }
  if (query.q) {
    const like = `%${query.q}%`;
    where.push(
      '(s.name LIKE ? OR s.reg_no LIKE ? OR s.phone LIKE ? OR s.guardian_phone LIKE ? OR CAST(s.sn AS TEXT) LIKE ?)',
    );
    params.push(like, like, like, like, like);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const sql = `${STUDENT_SELECT} ${whereSql} ORDER BY s.name COLLATE NOCASE ASC, s.id ASC`;
  const { results } = await c.env.DB.prepare(sql).bind(...params).all<StudentRow>();

  const partyIds = results.map((row) => row.party_id);
  const balances = await partyBalances(c.env.DB, partyIds);
  const items = results.map((row) => formatStudent(row, balances));

  return c.json({ items });
});

r.get('/students/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const db = c.env.DB;
  const student = await getStudentById(db, id);
  if (!student) {
    return err(c, 404, 'not_found');
  }

  const [pausesRes, promotionsRes] = await db.batch([
    db
      .prepare(
        'SELECT id, from_month, to_month, reason FROM fee_pause WHERE student_id = ? ORDER BY from_month DESC, id DESC',
      )
      .bind(id),
    db
      .prepare(
        `SELECT bp.id, bp.belt_id, b.name_en, b.name_bn, b.color_hex, bp.date, bp.note
         FROM belt_promotion bp
         JOIN belt b ON b.id = bp.belt_id
         WHERE bp.student_id = ?
         ORDER BY bp.date DESC, bp.id DESC`,
      )
      .bind(id),
  ]);

  return c.json({
    student,
    pauses: pausesRes.results,
    promotions: promotionsRes.results,
  });
});

r.post('/students', async (c) => {
  const body = parse(createStudentSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  if (body.id !== undefined) {
    const existing = await getStudentById(db, body.id);
    if (existing) {
      return c.json({ student: existing });
    }
  }

  let sn = body.sn;
  if (sn !== undefined) {
    const taken = await db
      .prepare('SELECT id FROM student WHERE sn = ?')
      .bind(sn)
      .first<{ id: number }>();
    if (taken) {
      return err(c, 409, 'sn_taken');
    }
  } else {
    const maxRow = await db
      .prepare('SELECT COALESCE(MAX(sn), 0) + 1 AS next_sn FROM student')
      .first<{ next_sn: number }>();
    sn = maxRow?.next_sn ?? 1;
  }

  if (body.belt_id != null) {
    const beltExists = await db
      .prepare('SELECT id FROM belt WHERE id = ?')
      .bind(body.belt_id)
      .first<{ id: number }>();
    if (!beltExists) {
      return err(c, 404, 'not_found');
    }
  }

  const studentId = body.id ?? newId();
  const partyId = body.party_id ?? newId();
  const admissionChargeId = body.admission_charge_id ?? newId();
  const promotionId = body.promotion_id ?? newId();
  const partyPhone = body.guardian_phone || body.phone || null;

  const stmts: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO student (
           id, sn, reg_no, name, gender, dob, phone, guardian_name, guardian_phone,
           address, admission_date, monthly_fee, status, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      )
      .bind(
        studentId,
        sn,
        body.reg_no ?? null,
        body.name,
        body.gender ?? null,
        body.dob ?? null,
        body.phone ?? null,
        body.guardian_name ?? null,
        body.guardian_phone ?? null,
        body.address ?? null,
        body.admission_date,
        body.monthly_fee ?? 0,
        body.notes ?? null,
      ),
    db
      .prepare(
        `INSERT INTO party (id, kind, student_id, name, phone)
         VALUES (?, 'student', ?, ?, ?)`,
      )
      .bind(partyId, studentId, body.name, partyPhone),
  ];

  if (body.admission_fee && body.admission_fee > 0) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO charge (id, party_id, date, amount, category, month, note)
           VALUES (?, ?, ?, ?, 'admission', NULL, NULL)`,
        )
        .bind(admissionChargeId, partyId, body.admission_date, body.admission_fee),
    );
  }

  if (body.belt_id != null) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO belt_promotion (id, student_id, belt_id, date, note)
           VALUES (?, ?, ?, ?, NULL)`,
        )
        .bind(promotionId, studentId, body.belt_id, body.admission_date),
    );
  }

  try {
    await db.batch(stmts);
  } catch (e) {
    if (isSnUniqueError(e)) {
      return err(c, 409, 'sn_taken');
    }
    throw e;
  }

  const student = await getStudentById(db, studentId);
  return c.json({ student });
});

r.put('/students/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const body = parse(updateStudentSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const existing = await db
    .prepare(
      `SELECT id, sn, reg_no, name, gender, dob, phone, guardian_name, guardian_phone,
              address, admission_date, monthly_fee, status, notes
       FROM student WHERE id = ?`,
    )
    .bind(id)
    .first<{
      id: number;
      sn: number;
      reg_no: string | null;
      name: string;
      gender: 'male' | 'female' | 'other' | null;
      dob: string | null;
      phone: string | null;
      guardian_name: string | null;
      guardian_phone: string | null;
      address: string | null;
      admission_date: string;
      monthly_fee: number;
      status: 'active' | 'left';
      notes: string | null;
    }>();

  if (!existing) {
    return err(c, 404, 'not_found');
  }

  if (body.sn !== undefined && body.sn !== existing.sn) {
    const taken = await db
      .prepare('SELECT id FROM student WHERE sn = ? AND id != ?')
      .bind(body.sn, id)
      .first<{ id: number }>();
    if (taken) {
      return err(c, 409, 'sn_taken');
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

  try {
    await db.batch([
      db
        .prepare(
          `UPDATE student
           SET sn = ?, reg_no = ?, name = ?, gender = ?, dob = ?, phone = ?,
               guardian_name = ?, guardian_phone = ?, address = ?, admission_date = ?,
               monthly_fee = ?, status = ?, notes = ?
           WHERE id = ?`,
        )
        .bind(
          next.sn,
          next.reg_no,
          next.name,
          next.gender,
          next.dob,
          next.phone,
          next.guardian_name,
          next.guardian_phone,
          next.address,
          next.admission_date,
          next.monthly_fee,
          next.status,
          next.notes,
          id,
        ),
      db
        .prepare('UPDATE party SET name = ?, phone = ? WHERE student_id = ?')
        .bind(next.name, partyPhone, id),
    ]);
  } catch (e) {
    if (isSnUniqueError(e)) {
      return err(c, 409, 'sn_taken');
    }
    throw e;
  }

  const student = await getStudentById(db, id);
  return c.json({ student });
});

r.delete('/students/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const db = c.env.DB;

  const existing = await db
    .prepare('SELECT * FROM student WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; sn: number; name: string }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const refs = await db
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM attendance WHERE student_id = ?) AS has_att,
         EXISTS(
           SELECT 1 FROM charge c
           JOIN party p ON p.id = c.party_id
           WHERE p.student_id = ?
         ) AS has_charge,
         EXISTS(
           SELECT 1 FROM txn t
           JOIN party p ON p.id = t.party_id
           WHERE p.student_id = ?
         ) AS has_txn,
         EXISTS(
           SELECT 1 FROM sale sa
           JOIN party p ON p.id = sa.party_id
           WHERE p.student_id = ?
         ) AS has_sale`,
    )
    .bind(id, id, id, id)
    .first<{ has_att: number; has_charge: number; has_txn: number; has_sale: number }>();

  if (refs && (refs.has_att || refs.has_charge || refs.has_txn || refs.has_sale)) {
    return err(c, 409, 'has_records');
  }

  const [partyRes, promoRes, pauseRes, docRes] = await Promise.all([
    db.prepare('SELECT * FROM party WHERE student_id = ?').bind(id).all<Record<string, unknown>>(),
    db
      .prepare('SELECT * FROM belt_promotion WHERE student_id = ?')
      .bind(id)
      .all<Record<string, unknown>>(),
    db
      .prepare('SELECT * FROM fee_pause WHERE student_id = ?')
      .bind(id)
      .all<Record<string, unknown>>(),
    db
      .prepare('SELECT * FROM student_document WHERE student_id = ?')
      .bind(id)
      .all<Record<string, unknown>>(),
  ]);

  const payload = buildTrashPayload({
    student: [existing],
    party: partyRes.results,
    belt_promotion: promoRes.results,
    fee_pause: pauseRes.results,
    student_document: docRes.results,
  });

  await db.batch([
    trashStatement(db, {
      kind: 'student',
      label: `Student #${existing.sn} ${existing.name}`,
      payload,
    }),
    db.prepare('DELETE FROM student WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

r.put('/students/:id/photo', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const contentType = (c.req.header('Content-Type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = PHOTO_MIME_TO_EXT[contentType];
  if (!ext) {
    return err(c, 415, 'unsupported_media_type');
  }

  const existing = await c.env.DB
    .prepare('SELECT id, photo_key FROM student WHERE id = ?')
    .bind(id)
    .first<{ id: number; photo_key: string | null }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0) {
    return err(c, 400, 'validation');
  }
  if (buf.byteLength > MAX_PHOTO_BYTES) {
    return err(c, 400, 'file_too_large');
  }

  const key = `students/${id}-${crypto.randomUUID()}.${ext}`;
  await c.env.PHOTOS.put(key, buf, {
    httpMetadata: { contentType },
  });
  await c.env.DB
    .prepare('UPDATE student SET photo_key = ? WHERE id = ?')
    .bind(key, id)
    .run();

  // Data-safety rule: R2 objects are never deleted; the previous photo stays in the bucket.

  return c.json({ photo_url: `/api/photos/${key}` });
});

r.get('/photos/:key{.+}', async (c) => {
  const key = c.req.param('key');
  const obj = await c.env.PHOTOS.get(key);
  if (!obj) {
    return err(c, 404, 'not_found');
  }
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'private, max-age=86400',
    },
  });
});

export default r;
