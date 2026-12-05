import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';
import { currentMonthDhaka } from '../worker/lib/dates';

let cookie = '';

async function loginAsAdmin() {
  const { hash, salt, iterations } = await hashPassword('dragonfist88');
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
    )
    .bind('sifu-students', hash, salt, iterations)
    .run();

  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '10.1.0.1',
    },
    body: JSON.stringify({ username: 'sifu-students', password: 'dragonfist88' }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0];
}

function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  const method = (init.method || 'GET').toUpperCase();
  if ((method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

describe('students and belts', () => {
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

  it('creates student with party, admission charge, auto sn, and handles sn_taken 409', async () => {
    const res1 = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Arif Rahman',
        admission_date: '2026-02-01',
        phone: '01711111111',
        guardian_phone: '01822222222',
        monthly_fee: 1500,
        admission_fee: 1000,
        belt_id: 1,
      }),
    });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      student: {
        id: number;
        sn: number;
        party_id: number;
        balance: number;
        belt: { id: number; name_en: string } | null;
      };
    };
    expect(body1.student.sn).toBe(1);
    expect(body1.student.party_id).toBeGreaterThan(0);
    expect(body1.student.balance).toBe(1000);
    expect(body1.student.belt?.id).toBe(1);

    const party = await env.DB
      .prepare('SELECT kind, name, phone FROM party WHERE id = ?')
      .bind(body1.student.party_id)
      .first<{ kind: string; name: string; phone: string }>();
    expect(party).toEqual({ kind: 'student', name: 'Arif Rahman', phone: '01822222222' });

    const charge = await env.DB
      .prepare('SELECT category, amount, date FROM charge WHERE party_id = ?')
      .bind(body1.student.party_id)
      .first<{ category: string; amount: number; date: string }>();
    expect(charge).toEqual({ category: 'admission', amount: 1000, date: '2026-02-01' });

    // Auto-increment sn
    const res2 = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Babu Mia',
        admission_date: '2026-02-02',
      }),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { student: { sn: number } };
    expect(body2.student.sn).toBe(2);

    // Duplicate sn -> 409 sn_taken
    const dupRes = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        sn: 1,
        name: 'Duplicate SN',
        admission_date: '2026-02-03',
      }),
    });
    expect(dupRes.status).toBe(409);
    expect(await dupRes.json()).toEqual({ error: 'sn_taken' });
  });

  it('lists students with current belt, paused flag, and party balance', async () => {
    const createRes = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Zara Khan',
        admission_date: '2026-01-10',
        admission_fee: 800,
        belt_id: 2,
      }),
    });
    const { student } = (await createRes.json()) as {
      student: { id: number; party_id: number };
    };

    const month = currentMonthDhaka();
    await env.DB.batch([
      env.DB
        .prepare('INSERT INTO txn (date, direction, amount, category, party_id) VALUES (?, ?, ?, ?, ?)')
        .bind('2026-01-15', 'in', 300, 'admission', student.party_id),
      env.DB
        .prepare('INSERT INTO fee_pause (student_id, from_month, to_month, reason) VALUES (?, ?, ?, ?)')
        .bind(student.id, month, null, 'Exam'),
    ]);

    const listRes = await apiFetch('/students?belt_id=2&q=Zara');
    expect(listRes.status).toBe(200);
    const { items } = (await listRes.json()) as {
      items: Array<{
        id: number;
        name: string;
        belt: { id: number; name_en: string } | null;
        paused: boolean;
        balance: number;
      }>;
    };
    expect(items).toHaveLength(1);
    expect(items[0].name).toBe('Zara Khan');
    expect(items[0].belt?.id).toBe(2);
    expect(items[0].paused).toBe(true);
    expect(items[0].balance).toBe(500);
  });

  it('syncs party on PUT and returns 409 has_records on DELETE after attendance', async () => {
    const createRes = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Karim Uddin',
        admission_date: '2026-03-01',
        phone: '01700000001',
      }),
    });
    const { student } = (await createRes.json()) as {
      student: { id: number; party_id: number };
    };

    const putRes = await apiFetch(`/students/${student.id}`, {
      method: 'PUT',
      body: JSON.stringify({ name: 'Karim Updated', guardian_phone: '01900000009' }),
    });
    expect(putRes.status).toBe(200);
    const party = await env.DB
      .prepare('SELECT name, phone FROM party WHERE id = ?')
      .bind(student.party_id)
      .first<{ name: string; phone: string }>();
    expect(party).toEqual({ name: 'Karim Updated', phone: '01900000009' });

    await env.DB
      .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
      .bind(student.id, '2026-03-05', 'P')
      .run();

    const delRes = await apiFetch(`/students/${student.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(409);
    expect(await delRes.json()).toEqual({ error: 'has_records' });
  });

  it('promotes student with charge_fee creating grading charge and updates current belt', async () => {
    await apiFetch('/belts/2', {
      method: 'PUT',
      body: JSON.stringify({ grading_fee: 600 }),
    });

    const createRes = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Nadia Islam',
        admission_date: '2026-01-05',
        belt_id: 1,
      }),
    });
    const { student } = (await createRes.json()) as {
      student: { id: number; party_id: number };
    };

    const promoteRes = await apiFetch(`/students/${student.id}/promote`, {
      method: 'POST',
      body: JSON.stringify({
        belt_id: 2,
        date: '2026-04-01',
        note: 'Passed well',
        charge_fee: true,
      }),
    });
    expect(promoteRes.status).toBe(200);
    const promoteBody = (await promoteRes.json()) as {
      promotion: { id: number; belt_id: number; name_en: string; date: string };
    };
    expect(promoteBody.promotion.belt_id).toBe(2);

    const detailRes = await apiFetch(`/students/${student.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      student: { balance: number; belt: { id: number } | null };
      promotions: Array<{ id: number; belt_id: number }>;
    };
    expect(detail.student.belt?.id).toBe(2);
    expect(detail.student.balance).toBe(600);
    expect(detail.promotions).toHaveLength(2);

    const charge = await env.DB
      .prepare('SELECT category, amount, date FROM charge WHERE party_id = ?')
      .bind(student.party_id)
      .first<{ category: string; amount: number; date: string }>();
    expect(charge).toEqual({ category: 'grading', amount: 600, date: '2026-04-01' });
  });

  it('uploads and serves student photo via R2 and keeps the old photo on replace', async () => {
    const createRes = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Photo Student',
        admission_date: '2026-05-01',
      }),
    });
    const { student } = (await createRes.json()) as { student: { id: number } };

    const bytes1 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const up1 = await apiFetch(`/students/${student.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: bytes1,
    });
    expect(up1.status).toBe(200);
    const { photo_url: url1 } = (await up1.json()) as { photo_url: string };
    expect(url1).toMatch(/^\/api\/photos\/students\//);
    const key1 = url1.replace('/api/photos/', '');

    const get1 = await SELF.fetch(`https://example.com${url1}`, {
      headers: { Cookie: cookie },
    });
    expect(get1.status).toBe(200);
    expect(get1.headers.get('content-type')).toBe('image/png');
    expect(get1.headers.get('cache-control')).toBe('private, max-age=86400');

    const bytes2 = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8]);
    const up2 = await apiFetch(`/students/${student.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: bytes2,
    });
    expect(up2.status).toBe(200);
    const { photo_url: url2 } = (await up2.json()) as { photo_url: string };
    expect(url2).not.toBe(url1);
    expect(await env.PHOTOS.get(key1)).not.toBeNull(); // old photo kept (never delete R2 objects)

    // Unsupported image type -> 415
    const badType = await apiFetch(`/students/${student.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/gif' },
      body: bytes2,
    });
    expect(badType.status).toBe(415);

    // > 2 MB -> 400 file_too_large
    const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
    const tooBig = await apiFetch(`/students/${student.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: oversized,
    });
    expect(tooBig.status).toBe(400);
    expect(await tooBig.json()).toEqual({ error: 'file_too_large' });
  });

  it('manages belts, order, in_use 409, and deletes unused promotion and student', async () => {
    const createBelt = await apiFetch('/belts', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Gold',
        name_bn: 'সোনালী',
        color_hex: '#eab308',
        grading_fee: 900,
      }),
    });
    expect(createBelt.status).toBe(200);
    const { belt: goldBelt } = (await createBelt.json()) as { belt: { id: number; sort_order: number } };

    const listBelts = await apiFetch('/belts');
    expect(listBelts.status).toBe(200);
    const beltsBody = (await listBelts.json()) as { items: Array<{ id: number }> };
    const reversedIds = beltsBody.items.map((b) => b.id).reverse();

    const orderRes = await apiFetch('/belts/order', {
      method: 'PUT',
      body: JSON.stringify({ ids: reversedIds }),
    });
    expect(orderRes.status).toBe(200);

    const createStu = await apiFetch('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Temporary Student',
        admission_date: '2026-06-01',
        belt_id: goldBelt.id,
      }),
    });
    const { student } = (await createStu.json()) as { student: { id: number } };

    // Belt in use -> 409 in_use
    const delInUse = await apiFetch(`/belts/${goldBelt.id}`, { method: 'DELETE' });
    expect(delInUse.status).toBe(409);
    expect(await delInUse.json()).toEqual({ error: 'in_use' });

    const detailRes = await apiFetch(`/students/${student.id}`);
    const detail = (await detailRes.json()) as { promotions: Array<{ id: number }> };
    const delPromo = await apiFetch(`/promotions/${detail.promotions[0].id}`, { method: 'DELETE' });
    expect(delPromo.status).toBe(200);

    // Now belt is unused -> DELETE succeeds
    const delBelt = await apiFetch(`/belts/${goldBelt.id}`, { method: 'DELETE' });
    expect(delBelt.status).toBe(200);

    // Student has no attendance/charge/txn -> DELETE succeeds
    const delStu = await apiFetch(`/students/${student.id}`, { method: 'DELETE' });
    expect(delStu.status).toBe(200);
  });
});
