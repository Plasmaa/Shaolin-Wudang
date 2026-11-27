import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { isDate, todayDhaka } from '../lib/dates';
import { err, parse } from '../lib/http';

const CHUNK_SIZE = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

const idParamSchema = z.coerce.number().int().positive();

const dateQuerySchema = z.object({
  date: z.preprocess(
    (v) => (v === '' || v === undefined ? todayDhaka() : v),
    z.string().refine(isDate, 'Invalid date'),
  ),
});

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

interface AttendanceDayRow {
  student_id: number;
  sn: number;
  reg_no: string | null;
  name: string;
  gender: 'male' | 'female' | 'other' | null;
  admission_date: string;
  photo_key: string | null;
  status: 'P' | 'A' | null;
}

function summarizeDay(rows: Array<{ status: 'P' | 'A' | null }>) {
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

async function getDayAttendance(db: D1Database, date: string) {
  const { results } = await db
    .prepare(
      `SELECT
         s.id AS student_id, s.sn, s.reg_no, s.name, s.gender, s.admission_date,
         s.photo_key, a.status AS status
       FROM student s
       LEFT JOIN attendance a ON a.student_id = s.id AND a.date = ?
       WHERE s.status = 'active' OR a.status IS NOT NULL
       ORDER BY s.name COLLATE NOCASE ASC, s.id ASC`,
    )
    .bind(date)
    .all<AttendanceDayRow>();

  const items = results.map((row) => ({
    student_id: row.student_id,
    sn: row.sn,
    reg_no: row.reg_no,
    name: row.name,
    gender: row.gender,
    admission_date: row.admission_date,
    photo_url: row.photo_key ? `/api/photos/${row.photo_key}` : null,
    status: row.status ?? null,
  }));

  return { date, items, summary: summarizeDay(items) };
}

function daysAgo(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d) - days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

const r = new Hono<AppEnv>();

r.get('/attendance', async (c) => {
  const { date } = parse(dateQuerySchema, { date: c.req.query('date') });
  return c.json(await getDayAttendance(c.env.DB, date));
});

r.put('/attendance', async (c) => {
  const body = parse(putAttendanceSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const uniqueIds = Array.from(new Set(body.marks.map((m) => m.student_id)));
  if (uniqueIds.length > 0) {
    const found = new Set<number>();
    for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
      const chunk = uniqueIds.slice(i, i + CHUNK_SIZE);
      const placeholders = chunk.map(() => '?').join(', ');
      const { results } = await db
        .prepare(`SELECT id FROM student WHERE id IN (${placeholders})`)
        .bind(...chunk)
        .all<{ id: number }>();
      for (const row of results) {
        found.add(row.id);
      }
    }
    const missing = uniqueIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      return err(c, 404, 'not_found', { missing_student_ids: missing });
    }
  }

  if (body.marks.length > 0) {
    const stmts = body.marks.map((mark) =>
      mark.status === null
        ? db
            .prepare('DELETE FROM attendance WHERE student_id = ? AND date = ?')
            .bind(mark.student_id, body.date)
        : db
            .prepare(
              `INSERT INTO attendance (student_id, date, status)
               VALUES (?, ?, ?)
               ON CONFLICT(student_id, date) DO UPDATE SET status = excluded.status`,
            )
            .bind(mark.student_id, body.date, mark.status),
    );
    await db.batch(stmts);
  }

  const { summary } = await getDayAttendance(db, body.date);
  return c.json({ ok: true, summary });
});

r.get('/attendance/student/:id', async (c) => {
  const studentId = parse(idParamSchema, c.req.param('id'));
  const query = parse(studentRangeQuerySchema, {
    from: c.req.query('from'),
    to: c.req.query('to'),
  });

  const to = query.to ?? todayDhaka();
  const from = query.from ?? daysAgo(to, 365);
  if (from > to) {
    return err(c, 400, 'validation', { fieldErrors: { from: ['from must be <= to'] } });
  }

  const db = c.env.DB;
  const studentExists = await db
    .prepare('SELECT id FROM student WHERE id = ?')
    .bind(studentId)
    .first<{ id: number }>();
  if (!studentExists) {
    return err(c, 404, 'not_found');
  }

  const { results } = await db
    .prepare(
      `SELECT date, status
       FROM attendance
       WHERE student_id = ? AND date >= ? AND date <= ?
       ORDER BY date DESC`,
    )
    .bind(studentId, from, to)
    .all<{ date: string; status: 'P' | 'A' }>();

  let present = 0;
  let absent = 0;
  const monthMap = new Map<string, { present: number; absent: number }>();

  for (const row of results) {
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
  }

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

  return c.json({ items: results, summary, monthly });
});

export default r;
