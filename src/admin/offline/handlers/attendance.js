import { z } from 'zod';
import { isDate } from '../../../../shared/dates';
import { ApiError } from '../errors.js';
import { byNameNoCase, idParamSchema, parseZod, photoUrl } from './_common.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const putAttendanceSchema = z.object({
  date: z.string().refine(isDate, 'Invalid date'),
  marks: z.array(
    z.object({
      student_id: z.number().int().positive(),
      status: z.enum(['P', 'A']).nullable(),
    }),
  ),
});

const studentRangeQuerySchema = z.object({
  to: z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.string().refine(isDate, 'Invalid date').optional(),
  ),
  from: z.preprocess(
    (v) => (v === '' || v === undefined ? undefined : v),
    z.string().refine(isDate, 'Invalid date').optional(),
  ),
});

function summarizeDay(rows) {
  let present = 0;
  let absent = 0;
  for (const row of rows) {
    if (row.status === 'P') present++;
    else if (row.status === 'A') absent++;
  }
  const total = rows.length;
  const percent = total === 0 ? 0 : Math.round((present / total) * 100);
  return { present, absent, total, percent };
}

function daysAgo(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d) - days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

async function getDayAttendance(db, date) {
  const [students, attRows] = await Promise.all([
    db.student.toArray(),
    db.attendance.where('date').equals(date).toArray(),
  ]);

  const attMap = new Map(attRows.map((a) => [a.student_id, a.status]));
  const matched = students.filter((s) => s.status === 'active' || attMap.has(s.id));
  matched.sort(byNameNoCase);

  const items = matched.map((s) => ({
    student_id: s.id,
    sn: s.sn,
    reg_no: s.reg_no ?? null,
    name: s.name,
    gender: s.gender ?? null,
    admission_date: s.admission_date,
    photo_url: photoUrl(s.photo_key),
    status: attMap.get(s.id) ?? null,
  }));

  return { date, items, summary: summarizeDay(items) };
}

async function getAttendance({ query, db, ctx }) {
  const dateSchema = z.object({
    date: z.preprocess(
      (v) => (v === '' || v === undefined ? ctx.today() : v),
      z.string().refine(isDate, 'Invalid date'),
    ),
  });
  const { date } = parseZod(dateSchema, { date: query.date });
  return getDayAttendance(db, date);
}

async function putAttendance({ body: rawBody, db, ctx }) {
  const body = parseZod(putAttendanceSchema, rawBody);

  return db.transaction('rw', [db.student, db.attendance, db.outbox], async () => {
    const uniqueIds = Array.from(new Set(body.marks.map((m) => m.student_id)));
    if (uniqueIds.length > 0) {
      const existing = await db.student.bulkGet(uniqueIds);
      const missing = [];
      for (let i = 0; i < uniqueIds.length; i++) {
        if (!existing[i]) missing.push(uniqueIds[i]);
      }
      if (missing.length > 0) {
        throw new ApiError(404, 'not_found', { missing_student_ids: missing });
      }
    }

    for (const mark of body.marks) {
      if (mark.status === null) {
        await db.attendance.delete([mark.student_id, body.date]);
      } else {
        await db.attendance.put({
          student_id: mark.student_id,
          date: body.date,
          status: mark.status,
          _op: ctx.opId,
        });
      }
    }

    await ctx.enqueue('PUT', '/attendance', body);
    const { summary } = await getDayAttendance(db, body.date);
    return { ok: true, summary };
  });
}

async function getStudentAttendance({ params, query, db, ctx }) {
  const studentId = parseZod(idParamSchema, params.id);
  const qParsed = parseZod(studentRangeQuerySchema, {
    from: query.from,
    to: query.to,
  });

  const to = qParsed.to ?? ctx.today();
  const from = qParsed.from ?? daysAgo(to, 365);
  if (from > to) {
    throw new ApiError(400, 'validation', { fieldErrors: { from: ['from must be <= to'] } });
  }

  const student = await db.student.get(studentId);
  if (!student) {
    throw new ApiError(404, 'not_found');
  }

  const allRows = await db.attendance.where('student_id').equals(studentId).toArray();
  const rows = allRows
    .filter((r) => r.date >= from && r.date <= to)
    .sort((a, b) => b.date.localeCompare(a.date));

  let present = 0;
  let absent = 0;
  const monthMap = new Map();

  const items = rows.map((row) => {
    if (row.status === 'P') present++;
    else absent++;

    const month = row.date.slice(0, 7);
    let bucket = monthMap.get(month);
    if (!bucket) {
      bucket = { present: 0, absent: 0 };
      monthMap.set(month, bucket);
    }
    if (row.status === 'P') bucket.present++;
    else bucket.absent++;

    return { date: row.date, status: row.status };
  });

  const total = present + absent;
  const summary = {
    present,
    absent,
    percent: total === 0 ? 0 : Math.round((present / total) * 100),
  };

  const monthly = Array.from(monthMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, counts]) => {
      const mTotal = counts.present + counts.absent;
      return {
        month,
        present: counts.present,
        absent: counts.absent,
        percent: mTotal === 0 ? 0 : Math.round((counts.present / mTotal) * 100),
      };
    });

  return { items, summary, monthly };
}

export default [
  ['GET', '/attendance', getAttendance],
  ['PUT', '/attendance', putAttendance],
  ['GET', '/attendance/student/:id', getStudentAttendance],
];
