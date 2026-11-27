import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { generateTuition } from '../worker/lib/dues';

async function insertStudent(opts: {
  sn: number;
  name: string;
  admission_date?: string;
  monthly_fee?: number;
  status?: 'active' | 'left';
}) {
  const res = await env.DB
    .prepare(
      `INSERT INTO student (sn, name, admission_date, monthly_fee, status)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(
      opts.sn,
      opts.name,
      opts.admission_date ?? '2026-01-10',
      opts.monthly_fee ?? 1500,
      opts.status ?? 'active',
    )
    .run();
  const studentId = Number(res.meta.last_row_id);
  await env.DB
    .prepare(`INSERT INTO party (kind, student_id, name) VALUES ('student', ?, ?)`)
    .bind(studentId, opts.name)
    .run();
  return studentId;
}

describe('generateTuition', () => {
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
    ]);
  });

  it('is idempotent when called twice for the same month', async () => {
    await insertStudent({ sn: 1, name: 'Arif' });
    const first = await generateTuition(env.DB, '2026-06');
    const second = await generateTuition(env.DB, '2026-06');
    expect(first).toBe(1);
    expect(second).toBe(0);
  });

  it('skips paused students and charges them after resume month', async () => {
    const id = await insertStudent({ sn: 2, name: 'Tariq' });
    await env.DB
      .prepare(
        `INSERT INTO fee_pause (student_id, from_month, to_month, reason)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(id, '2026-05', '2026-06', 'Travel')
      .run();

    const pausedMonth = await generateTuition(env.DB, '2026-06');
    expect(pausedMonth).toBe(0);

    const resumedMonth = await generateTuition(env.DB, '2026-07');
    expect(resumedMonth).toBe(1);
  });

  it('skips students with status left', async () => {
    await insertStudent({ sn: 3, name: 'Former', status: 'left' });
    const created = await generateTuition(env.DB, '2026-06');
    expect(created).toBe(0);
  });
});
