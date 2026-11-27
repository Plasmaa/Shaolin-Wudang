import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

let cookie = '';

async function loginAsAdmin() {
  const { hash, salt, iterations } = await hashPassword('dragonfist88');
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
    )
    .bind('sifu-att', hash, salt, iterations)
    .run();

  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '10.2.0.1',
    },
    body: JSON.stringify({ username: 'sifu-att', password: 'dragonfist88' }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0];
}

function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

async function seedStudent(sn: number, name: string, status: 'active' | 'left' = 'active') {
  const res = await env.DB
    .prepare(
      `INSERT INTO student (sn, name, admission_date, monthly_fee, status)
       VALUES (?, ?, '2026-01-01', 1000, ?)`,
    )
    .bind(sn, name, status)
    .run();
  const id = Number(res.meta.last_row_id);
  await env.DB
    .prepare(`INSERT INTO party (kind, student_id, name) VALUES ('student', ?, ?)`)
    .bind(id, name)
    .run();
  return id;
}

describe('attendance', () => {
  beforeAll(async () => {
    await loginAsAdmin();
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM attendance'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM belt_promotion'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
    ]);
  });

  it('PUT and GET /attendance computes summary math and deletes null marks', async () => {
    const s1 = await seedStudent(1, 'Alif');
    const s2 = await seedStudent(2, 'Bashir');
    const s3 = await seedStudent(3, 'Champa');
    const leftId = await seedStudent(4, 'Former', 'left');

    const put1 = await apiFetch('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-10',
        marks: [
          { student_id: s1, status: 'P' },
          { student_id: s2, status: 'P' },
          { student_id: s3, status: 'A' },
        ],
      }),
    });
    expect(put1.status).toBe(200);
    expect(await put1.json()).toEqual({
      ok: true,
      summary: { present: 2, absent: 1, total: 3, percent: 67 },
    });

    // Update s2 to null (deletes mark) and mark left student P (included on that date)
    const put2 = await apiFetch('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-10',
        marks: [
          { student_id: s2, status: null },
          { student_id: leftId, status: 'P' },
        ],
      }),
    });
    expect(put2.status).toBe(200);
    expect(await put2.json()).toEqual({
      ok: true,
      summary: { present: 2, absent: 1, total: 4, percent: 50 },
    });

    const getRes = await apiFetch('/attendance?date=2026-06-10');
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      date: string;
      items: Array<{ student_id: number; status: 'P' | 'A' | null }>;
      summary: { present: number; absent: number; total: number; percent: number };
    };
    expect(getBody.date).toBe('2026-06-10');
    expect(getBody.summary).toEqual({ present: 2, absent: 1, total: 4, percent: 50 });
    const byId = new Map(getBody.items.map((i) => [i.student_id, i.status]));
    expect(byId.get(s1)).toBe('P');
    expect(byId.get(s2)).toBeNull();
    expect(byId.get(s3)).toBe('A');
    expect(byId.get(leftId)).toBe('P');
  });

  it('rejects PUT /attendance when any student_id does not exist', async () => {
    const s1 = await seedStudent(1, 'Alif');
    const res = await apiFetch('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-10',
        marks: [
          { student_id: s1, status: 'P' },
          { student_id: 99999, status: 'A' },
        ],
      }),
    });
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe('not_found');
  });

  it('aggregates student attendance monthly and overall', async () => {
    const s1 = await seedStudent(1, 'Rafi');
    await env.DB.batch([
      env.DB
        .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
        .bind(s1, '2026-05-01', 'P'),
      env.DB
        .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
        .bind(s1, '2026-05-02', 'A'),
      env.DB
        .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
        .bind(s1, '2026-05-03', 'P'),
      env.DB
        .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
        .bind(s1, '2026-06-01', 'A'),
      env.DB
        .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
        .bind(s1, '2026-06-02', 'P'),
    ]);

    const res = await apiFetch(`/attendance/student/${s1}?from=2026-05-01&to=2026-06-30`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ date: string; status: 'P' | 'A' }>;
      summary: { present: number; absent: number; percent: number };
      monthly: Array<{ month: string; present: number; absent: number; percent: number }>;
    };

    expect(body.items).toHaveLength(5);
    expect(body.summary).toEqual({ present: 3, absent: 2, percent: 60 });
    expect(body.monthly).toEqual([
      { month: '2026-05', present: 2, absent: 1, percent: 67 },
      { month: '2026-06', present: 1, absent: 1, percent: 50 },
    ]);
  });
});
