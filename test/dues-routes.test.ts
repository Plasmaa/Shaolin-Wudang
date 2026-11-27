import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

let authCookie = '';

async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', authCookie);
  const method = (init.method ?? 'GET').toUpperCase();
  if ((init.body || method === 'POST' || method === 'PUT' || method === 'DELETE') && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

async function createStudent(opts: {
  sn: number;
  name: string;
  monthly_fee?: number;
  admission_date?: string;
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
      opts.admission_date ?? '2026-01-01',
      opts.monthly_fee ?? 1000,
      opts.status ?? 'active',
    )
    .run();
  const studentId = Number(res.meta.last_row_id);
  const partyRes = await env.DB
    .prepare(`INSERT INTO party (kind, student_id, name) VALUES ('student', ?, ?)`)
    .bind(studentId, opts.name)
    .run();
  return { studentId, partyId: Number(partyRes.meta.last_row_id) };
}

describe('dues and pauses routes', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('dues-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.3.0.1',
      },
      body: JSON.stringify({ username: 'dues-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
    ]);
  });

  it('reports dues month statuses including paused, waived, partial, paid, unpaid, not_generated', async () => {
    const sPaid = await createStudent({ sn: 1, name: 'Amina', monthly_fee: 1000 });
    const sPartial = await createStudent({ sn: 2, name: 'Bilal', monthly_fee: 1000 });
    const sWaived = await createStudent({ sn: 3, name: 'Champa', monthly_fee: 1000 });
    const sPaused = await createStudent({ sn: 4, name: 'Danish', monthly_fee: 1000 });
    const sNotGen = await createStudent({
      sn: 5,
      name: 'Emon',
      monthly_fee: 1000,
      admission_date: '2026-07-01',
    });

    // Pause Danish starting 2026-05
    await api(`/students/${sPaused.studentId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-05', reason: 'Exam' }),
    });

    // Prior month charge for Bilal (1000) so payment of 1400 pays May fully (1000) and June partially (400)
    await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: sPartial.partyId,
        date: '2026-05-01',
        amount: 1000,
        category: 'tuition',
        month: '2026-05',
      }),
    });

    // Generate June 2026 tuition: Amina, Bilal, Champa get charges (Danish paused, Emon admitted July)
    const genRes = await api('/dues/generate', {
      method: 'POST',
      body: JSON.stringify({ month: '2026-06' }),
    });
    expect(genRes.status).toBe(200);
    expect(await genRes.json()).toEqual({ created: 3 });

    // Payments
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-06-05',
        direction: 'in',
        amount: 1000,
        category: 'tuition',
        method: 'cash',
        party_id: sPaid.partyId,
      }),
    });
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-06-06',
        direction: 'in',
        amount: 1400,
        category: 'tuition',
        method: 'bkash',
        party_id: sPartial.partyId,
      }),
    });

    // Waive Champa's June charge
    const preDues = (await (await api('/dues?month=2026-06')).json()) as {
      items: Array<{ student_id: number; charge_id: number | null }>;
    };
    const champaChargeId = preDues.items.find((i) => i.student_id === sWaived.studentId)!.charge_id!;
    await api(`/charges/${champaChargeId}`, {
      method: 'PUT',
      body: JSON.stringify({ waived: true }),
    });

    const duesRes = await api('/dues?month=2026-06');
    expect(duesRes.status).toBe(200);
    const dues = (await duesRes.json()) as {
      month: string;
      items: Array<{
        student_id: number;
        status: string;
        paused: boolean;
        waived: boolean;
        balance: number;
      }>;
      totals: { expected: number; collected: number; outstanding: number };
    };

    expect(dues.month).toBe('2026-06');
    const byId = new Map(dues.items.map((i) => [i.student_id, i]));
    expect(byId.get(sPaid.studentId)?.status).toBe('paid');
    expect(byId.get(sPartial.studentId)?.status).toBe('partial');
    expect(byId.get(sPartial.studentId)?.balance).toBe(600);
    expect(byId.get(sWaived.studentId)?.status).toBe('waived');
    expect(byId.get(sWaived.studentId)?.waived).toBe(true);
    expect(byId.get(sPaused.studentId)?.status).toBe('paused');
    expect(byId.get(sPaused.studentId)?.paused).toBe(true);
    expect(byId.get(sNotGen.studentId)?.status).toBe('not_generated');

    // expected = Amina (1000) + Bilal (1000) = 2000 (Champa waived)
    // collected = Amina (1000) + Bilal June portion (400) = 1400
    // outstanding = 600
    expect(dues.totals).toEqual({
      expected: 2000,
      collected: 1400,
      outstanding: 600,
    });
  });

  it('handles pause -> generate skips -> resume -> generate charges, already_paused 409, and same-month resume delete', async () => {
    const { studentId } = await createStudent({ sn: 10, name: 'Farhan', monthly_fee: 1200 });

    const p1 = await api(`/students/${studentId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-05', reason: 'Travel' }),
    });
    expect(p1.status).toBe(200);

    // Second open pause -> 409 already_paused
    const pDup = await api(`/students/${studentId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-06' }),
    });
    expect(pDup.status).toBe(409);
    expect(await pDup.json()).toEqual({ error: 'already_paused' });

    // Generate for 2026-05 -> skipped
    const genPaused = await (
      await api('/dues/generate', {
        method: 'POST',
        body: JSON.stringify({ month: '2026-05' }),
      })
    ).json();
    expect(genPaused).toEqual({ created: 0 });

    // Resume in 2026-06 -> sets to_month = 2026-05
    const resumeRes = await api(`/students/${studentId}/resume`, {
      method: 'POST',
      body: JSON.stringify({ resume_month: '2026-06' }),
    });
    expect(resumeRes.status).toBe(200);
    const resumeBody = (await resumeRes.json()) as {
      pause: { id: number; from_month: string; to_month: string | null };
    };
    expect(resumeBody.pause.to_month).toBe('2026-05');

    // Generate for 2026-06 -> charges
    const genResumed = await (
      await api('/dues/generate', {
        method: 'POST',
        body: JSON.stringify({ month: '2026-06' }),
      })
    ).json();
    expect(genResumed).toEqual({ created: 1 });

    // Pause starting 2026-08, then resume in 2026-08 (prevMonth 2026-07 < 2026-08 -> deletes pause)
    await api(`/students/${studentId}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-08' }),
    });
    const sameMonthResume = await api(`/students/${studentId}/resume`, {
      method: 'POST',
      body: JSON.stringify({ resume_month: '2026-08' }),
    });
    expect(sameMonthResume.status).toBe(200);

    const remainingPauses = await env.DB
      .prepare('SELECT id FROM fee_pause WHERE student_id = ?')
      .bind(studentId)
      .all();
    expect(remainingPauses.results).toHaveLength(1); // Only the closed 2026-05..2026-05 pause remains

    // Delete that closed pause via DELETE /pauses/:id
    const delPause = await api(`/pauses/${resumeBody.pause.id}`, { method: 'DELETE' });
    expect(delPause.status).toBe(200);
    expect(await delPause.json()).toEqual({ ok: true });
  });
});
