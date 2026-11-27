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

async function createStudentWithParty(sn: number, name: string, phone = '01700000000') {
  const res = await env.DB
    .prepare(
      `INSERT INTO student (sn, name, phone, admission_date, monthly_fee, status)
       VALUES (?, ?, ?, '2026-01-01', 1500, 'active')`,
    )
    .bind(sn, name, phone)
    .run();
  const studentId = Number(res.meta.last_row_id);
  const partyRes = await env.DB
    .prepare(`INSERT INTO party (kind, student_id, name, phone) VALUES ('student', ?, ?, ?)`)
    .bind(studentId, name, phone)
    .run();
  return { studentId, partyId: Number(partyRes.meta.last_row_id) };
}

describe('ledger and cashbook routes', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('ledger-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.1.0.1',
      },
      body: JSON.stringify({ username: 'ledger-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sale_item'),
      env.DB.prepare('DELETE FROM stock_move'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM sale'),
      env.DB.prepare('DELETE FROM product'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
    ]);
  });

  it('computes balance math across charges, txn in/out, and waived charges', async () => {
    const { partyId: studentPartyId } = await createStudentWithParty(1, 'Arif');

    const custRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ kind: 'customer', name: 'Bashir', phone: '01811111111' }),
    });
    expect(custRes.status).toBe(200);
    const { party: cust } = (await custRes.json()) as { party: { id: number } };

    // Student Arif: +1500 tuition, +500 grading, +300 waived, -1000 txn in, +200 txn out => 1200 receivable
    const c1 = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: studentPartyId,
        date: '2026-05-01',
        amount: 1500,
        category: 'tuition',
        month: '2026-05',
      }),
    });
    expect(c1.status).toBe(200);

    const c2 = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: studentPartyId,
        date: '2026-05-05',
        amount: 500,
        category: 'grading',
      }),
    });
    expect(c2.status).toBe(200);

    const c3 = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: studentPartyId,
        date: '2026-05-06',
        amount: 300,
        category: 'other',
        note: 'Will waive',
      }),
    });
    expect(c3.status).toBe(200);
    const { charge: waivedTarget } = (await c3.json()) as { charge: { id: number } };

    const waiveRes = await api(`/charges/${waivedTarget.id}`, {
      method: 'PUT',
      body: JSON.stringify({ waived: true }),
    });
    expect(waiveRes.status).toBe(200);
    const waivedBody = (await waiveRes.json()) as { charge: { waived: boolean } };
    expect(waivedBody.charge.waived).toBe(true);

    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-07',
        direction: 'in',
        amount: 1000,
        category: 'tuition',
        method: 'bkash',
        party_id: studentPartyId,
      }),
    });

    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-08',
        direction: 'out',
        amount: 200,
        category: 'given',
        method: 'cash',
        party_id: studentPartyId,
      }),
    });

    // Customer Bashir: pays 400 advance => balance -400
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-09',
        direction: 'in',
        amount: 400,
        category: 'payment',
        method: 'cash',
        party_id: cust.id,
      }),
    });

    const listRes = await api('/parties');
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: number; balance: number; last_activity: string | null }>;
      totals: { receivable: number; advance: number };
    };

    expect(listBody.items.map((p) => [p.id, p.balance])).toEqual([
      [studentPartyId, 1200],
      [cust.id, -400],
    ]);
    expect(listBody.items[0].last_activity).toBe('2026-05-08');
    expect(listBody.items[1].last_activity).toBe('2026-05-09');
    expect(listBody.totals).toEqual({ receivable: 1200, advance: 400 });
  });

  it('orders statement entries, preserves running balance, and assigns FIFO statuses', async () => {
    const { partyId } = await createStudentWithParty(2, 'Kamal');

    // Charge 1 on 2026-05-01: 1000
    await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: partyId,
        date: '2026-05-01',
        amount: 1000,
        category: 'tuition',
        month: '2026-05',
      }),
    });

    // Txn in on same date 2026-05-01: 1200 (must appear AFTER charge on same date)
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-01',
        direction: 'in',
        amount: 1200,
        category: 'payment',
        method: 'cash',
        party_id: partyId,
      }),
    });

    // Charge 2 on 2026-05-10: 500 -> partially paid (200 remaining credit)
    await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: partyId,
        date: '2026-05-10',
        amount: 500,
        category: 'grading',
      }),
    });

    // Waived charge on 2026-05-12: 300 -> effect debit, running_balance unchanged, no paid_status
    const waivedCreate = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: partyId,
        date: '2026-05-12',
        amount: 300,
        category: 'other',
      }),
    });
    const { charge: ch3 } = (await waivedCreate.json()) as { charge: { id: number } };
    await api(`/charges/${ch3.id}`, {
      method: 'PUT',
      body: JSON.stringify({ waived: true }),
    });

    // Charge 4 on 2026-05-15: 400 -> unpaid
    await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: partyId,
        date: '2026-05-15',
        amount: 400,
        category: 'other',
      }),
    });

    const stmtRes = await api(`/parties/${partyId}/statement`);
    expect(stmtRes.status).toBe(200);
    const stmt = (await stmtRes.json()) as {
      party: { id: number; balance: number };
      entries: Array<{
        type: 'charge' | 'txn';
        date: string;
        effect: 'debit' | 'credit';
        amount: number;
        waived: boolean;
        paid_status?: string;
        running_balance: number;
      }>;
    };

    expect(stmt.party.balance).toBe(700);
    expect(stmt.entries).toHaveLength(5);

    expect(stmt.entries[0]).toMatchObject({
      type: 'charge',
      date: '2026-05-01',
      effect: 'debit',
      amount: 1000,
      paid_status: 'paid',
      running_balance: 1000,
    });
    expect(stmt.entries[1]).toMatchObject({
      type: 'txn',
      date: '2026-05-01',
      effect: 'credit',
      amount: 1200,
      running_balance: -200,
    });
    expect(stmt.entries[2]).toMatchObject({
      type: 'charge',
      date: '2026-05-10',
      effect: 'debit',
      amount: 500,
      paid_status: 'partial',
      running_balance: 300,
    });
    expect(stmt.entries[3]).toMatchObject({
      type: 'charge',
      date: '2026-05-12',
      effect: 'debit',
      amount: 300,
      waived: true,
      running_balance: 300,
    });
    expect(stmt.entries[3].paid_status).toBeUndefined();
    expect(stmt.entries[4]).toMatchObject({
      type: 'charge',
      date: '2026-05-15',
      effect: 'debit',
      amount: 400,
      paid_status: 'unpaid',
      running_balance: 700,
    });
  });

  it('enforces party delete guards, duplicate tuition month 409, and cashbook opening balance', async () => {
    const { partyId: studentPartyId } = await createStudentWithParty(3, 'Nadia');

    const delStudentParty = await api(`/parties/${studentPartyId}`, { method: 'DELETE' });
    expect(delStudentParty.status).toBe(409);
    expect(await delStudentParty.json()).toEqual({ error: 'is_student' });

    const c1 = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: studentPartyId,
        date: '2026-05-01',
        amount: 1500,
        category: 'tuition',
        month: '2026-05',
      }),
    });
    expect(c1.status).toBe(200);

    const dup = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: studentPartyId,
        date: '2026-05-02',
        amount: 1500,
        category: 'tuition',
        month: '2026-05',
      }),
    });
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: 'duplicate_tuition_month' });

    // Other party with record cannot be deleted; without record can
    const otherRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ kind: 'other', name: 'Landlord' }),
    });
    const { party: landlord } = (await otherRes.json()) as { party: { id: number } };

    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-04-20',
        direction: 'in',
        amount: 2000,
        category: 'other_in',
        method: 'bank',
      }),
    });
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-04-25',
        direction: 'out',
        amount: 500,
        category: 'rent',
        method: 'cash',
        party_id: landlord.id,
      }),
    });
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-03',
        direction: 'in',
        amount: 800,
        category: 'tuition',
        method: 'nagad',
        party_id: studentPartyId,
      }),
    });

    const delUsed = await api(`/parties/${landlord.id}`, { method: 'DELETE' });
    expect(delUsed.status).toBe(409);
    expect(await delUsed.json()).toEqual({ error: 'has_records' });

    const cashbookRes = await api('/txns?from=2026-05-01&to=2026-05-31');
    expect(cashbookRes.status).toBe(200);
    const cashbook = (await cashbookRes.json()) as {
      items: Array<{ amount: number; party_name: string | null }>;
      totals: { in: number; out: number; net: number };
      opening_balance: number;
    };
    expect(cashbook.opening_balance).toBe(1500);
    expect(cashbook.totals).toEqual({ in: 800, out: 0, net: 800 });
    expect(cashbook.items).toHaveLength(1);
    expect(cashbook.items[0].party_name).toBe('Nadia');
  });
});
