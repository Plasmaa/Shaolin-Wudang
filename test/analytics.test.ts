import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';
import { todayDhaka } from '../worker/lib/dates';

let authCookie = '';

async function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', authCookie);
  const method = (init.method || 'GET').toUpperCase();
  if ((init.body || method === 'POST' || method === 'PUT' || method === 'DELETE') && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com${path}`, { ...init, headers });
}

async function seedStudent(opts: {
  sn: number;
  name: string;
  admission_date?: string;
  monthly_fee?: number;
  status?: 'active' | 'left';
  belt_id?: number;
}) {
  const res = await env.DB.prepare(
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
  const partyRes = await env.DB.prepare(
    `INSERT INTO party (kind, student_id, name) VALUES ('student', ?, ?)`,
  )
    .bind(studentId, opts.name)
    .run();
  const partyId = Number(partyRes.meta.last_row_id);

  if (opts.belt_id) {
    await env.DB.prepare(
      `INSERT INTO belt_promotion (student_id, belt_id, date) VALUES (?, ?, ?)`,
    )
      .bind(studentId, opts.belt_id, opts.admission_date ?? '2026-01-10')
      .run();
  }

  return { studentId, partyId };
}

describe('Unit C: analytics, export, settings, categories', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB.prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
    )
      .bind('unitc_admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.0.0.55',
      },
      body: JSON.stringify({ username: 'unitc_admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    const setCookie = loginRes.headers.get('set-cookie') || '';
    authCookie = setCookie.split(';')[0];
    expect(authCookie).toContain('sid=');
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sale_item'),
      env.DB.prepare('DELETE FROM stock_move'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM sale'),
      env.DB.prepare('DELETE FROM product'),
      env.DB.prepare('DELETE FROM attendance'),
      env.DB.prepare('DELETE FROM belt_promotion'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
      env.DB.prepare('DELETE FROM category WHERE system = 0 AND key NOT IN (\'rent\', \'salary\', \'utilities\', \'equipment\', \'transport\')'),
    ]);
  });

  it('computes finance monthly sums and excludes category "given" from expense', async () => {
    const { partyId } = await seedStudent({ sn: 1, name: 'Arif' });
    await env.DB.batch([
      // 2026-05
      env.DB.prepare(
        `INSERT INTO txn (date, direction, amount, category, method, party_id) VALUES ('2026-05-05', 'in', 2000, 'tuition', 'cash', ?)`,
      ).bind(partyId),
      env.DB.prepare(
        `INSERT INTO txn (date, direction, amount, category, method) VALUES ('2026-05-10', 'in', 500, 'product', 'bkash')`,
      ),
      env.DB.prepare(
        `INSERT INTO txn (date, direction, amount, category, method) VALUES ('2026-05-12', 'out', 800, 'rent', 'cash')`,
      ),
      // 'given' must be excluded from expense!
      env.DB.prepare(
        `INSERT INTO txn (date, direction, amount, category, method, party_id) VALUES ('2026-05-15', 'out', 1000, 'given', 'cash', ?)`,
      ).bind(partyId),
      // 2026-07 (2026-06 has zero txns and must be filled with zeros)
      env.DB.prepare(
        `INSERT INTO txn (date, direction, amount, category, method) VALUES ('2026-07-02', 'out', 300, 'utilities', 'nagad')`,
      ),
      // Charge so party has a balance: 4000 - 2000 + 1000 = 3000
      env.DB.prepare(
        `INSERT INTO charge (party_id, date, amount, category, month) VALUES (?, '2026-05-01', 4000, 'tuition', '2026-05')`,
      ).bind(partyId),
    ]);

    const res = await apiFetch('/api/analytics/finance?from=2026-05-01&to=2026-07-31');
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      monthly: { month: string; income: number; expense: number; profit: number }[];
      income_by_category: { category: string; amount: number }[];
      expense_by_category: { category: string; amount: number }[];
      by_method: { method: string; in: number; out: number }[];
      top_debtors: { party_id: number; name: string; balance: number }[];
    };

    expect(data.monthly).toEqual([
      { month: '2026-05', income: 2500, expense: 800, profit: 1700 },
      { month: '2026-06', income: 0, expense: 0, profit: 0 },
      { month: '2026-07', income: 0, expense: 300, profit: -300 },
    ]);
    expect(data.expense_by_category).toEqual([
      { category: 'rent', amount: 800 },
      { category: 'utilities', amount: 300 },
    ]);
    expect(data.income_by_category).toEqual([
      { category: 'tuition', amount: 2000 },
      { category: 'product', amount: 500 },
    ]);
    expect(data.top_debtors).toEqual([{ party_id: partyId, name: 'Arif', balance: 3000 }]);
  });

  it('fills zero days in attendance series and computes ranking', async () => {
    const { studentId: s1 } = await seedStudent({ sn: 1, name: 'Karim' });
    const { studentId: s2 } = await seedStudent({ sn: 2, name: 'Rahim' });
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO attendance (student_id, date, status) VALUES (?, '2026-08-01', 'P')`).bind(s1),
      env.DB.prepare(`INSERT INTO attendance (student_id, date, status) VALUES (?, '2026-08-01', 'A')`).bind(s2),
      env.DB.prepare(`INSERT INTO attendance (student_id, date, status) VALUES (?, '2026-08-03', 'P')`).bind(s1),
      env.DB.prepare(`INSERT INTO attendance (student_id, date, status) VALUES (?, '2026-08-03', 'P')`).bind(s2),
    ]);

    const res = await apiFetch('/api/analytics/attendance?from=2026-08-01&to=2026-08-04&group=day');
    expect(res.status).toBe(200);
    const data = (await res.json()) as {
      series: { period: string; present: number; absent: number; percent: number }[];
      ranking: { student_id: number; name: string; present: number; absent: number; percent: number }[];
    };

    expect(data.series).toEqual([
      { period: '2026-08-01', present: 1, absent: 1, percent: 50 },
      { period: '2026-08-02', present: 0, absent: 0, percent: 0 },
      { period: '2026-08-03', present: 2, absent: 0, percent: 100 },
      { period: '2026-08-04', present: 0, absent: 0, percent: 0 },
    ]);
    expect(data.ranking[0]).toMatchObject({ student_id: s1, name: 'Karim', present: 2, absent: 0, percent: 100 });
    expect(data.ranking[1]).toMatchObject({ student_id: s2, name: 'Rahim', present: 1, absent: 1, percent: 50 });
  });

  it('computes summary numbers on a small seeded dataset', async () => {
    const today = todayDhaka();
    const curMonth = today.slice(0, 7);

    const { studentId: s1, partyId: p1 } = await seedStudent({ sn: 1, name: 'Active One', status: 'active' });
    const { studentId: s2, partyId: p2 } = await seedStudent({ sn: 2, name: 'Paused One', status: 'active' });
    await seedStudent({ sn: 3, name: 'Left One', status: 'left' });
    const custRes = await env.DB.prepare(`INSERT INTO party (kind, name) VALUES ('customer', 'Advance Cust')`).run();
    const pCust = Number(custRes.meta.last_row_id);

    await env.DB.batch([
      // s2 paused covering current month
      env.DB.prepare(`INSERT INTO fee_pause (student_id, from_month, to_month) VALUES (?, ?, NULL)`).bind(s2, curMonth),
      // today attendance: 1 present, 1 absent -> 50%
      env.DB.prepare(`INSERT INTO attendance (student_id, date, status) VALUES (?, ?, 'P')`).bind(s1, today),
      env.DB.prepare(`INSERT INTO attendance (student_id, date, status) VALUES (?, ?, 'A')`).bind(s2, today),
      // current month txns: income 3200, expense 700 (excluding given 400)
      env.DB.prepare(`INSERT INTO txn (date, direction, amount, category, method, party_id) VALUES (?, 'in', 3000, 'tuition', 'cash', ?)`).bind(today, p1),
      env.DB.prepare(`INSERT INTO txn (date, direction, amount, category, method, party_id) VALUES (?, 'in', 200, 'payment', 'cash', ?)`).bind(today, pCust),
      env.DB.prepare(`INSERT INTO txn (date, direction, amount, category, method) VALUES (?, 'out', 700, 'rent', 'cash')`).bind(today),
      env.DB.prepare(`INSERT INTO txn (date, direction, amount, category, method, party_id) VALUES (?, 'out', 400, 'given', 'cash', ?)`).bind(today, p2),
      // charges: p1 owes 4500 - 3000 = 1500; p2 owes 0 + 400 = 400; pCust balance -200 (ignored in outstanding)
      env.DB.prepare(`INSERT INTO charge (party_id, date, amount, category) VALUES (?, ?, 4500, 'other')`).bind(p1, today),
      // products: 1 active low stock (qty <= low_stock_at), 1 active ok, 1 inactive low stock (ignored)
      env.DB.prepare(`INSERT INTO product (name_en, cost_price, sell_price, stock_qty, low_stock_at, active) VALUES ('Uniform', 500, 800, 2, 2, 1)`),
      env.DB.prepare(`INSERT INTO product (name_en, cost_price, sell_price, stock_qty, low_stock_at, active) VALUES ('Belt', 100, 200, 10, 2, 1)`),
      env.DB.prepare(`INSERT INTO product (name_en, cost_price, sell_price, stock_qty, low_stock_at, active) VALUES ('Old', 100, 200, 0, 5, 0)`),
    ]);

    const res = await apiFetch('/api/analytics/summary');
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toEqual({
      active_students: 2,
      paused_students: 1,
      today: { present: 1, absent: 1, total: 2, percent: 50 },
      month: { income: 3200, expense: 700, profit: 2500 },
      outstanding: 1900,
      low_stock: 1,
    });
  });

  it('computes student and product analytics', async () => {
    const belts = await env.DB.prepare('SELECT id, name_en FROM belt ORDER BY sort_order ASC').all<{ id: number; name_en: string }>();
    const whiteId = belts.results[0].id;
    await seedStudent({ sn: 1, name: 'Belted', admission_date: '2026-03-05', belt_id: whiteId });
    await seedStudent({ sn: 2, name: 'Unbelted', admission_date: '2026-03-10' });

    const prodRes = await env.DB.prepare(
      `INSERT INTO product (name_en, name_bn, cost_price, sell_price, stock_qty) VALUES ('Gloves', 'গ্লাভস', 400, 700, 10)`,
    ).run();
    const productId = Number(prodRes.meta.last_row_id);
    const saleRes = await env.DB.prepare(`INSERT INTO sale (date, total) VALUES ('2026-03-15', 1400)`).run();
    const saleId = Number(saleRes.meta.last_row_id);
    await env.DB.prepare(
      `INSERT INTO sale_item (sale_id, product_id, qty, unit_price, unit_cost) VALUES (?, ?, 2, 700, 400)`,
    )
      .bind(saleId, productId)
      .run();

    const stuRes = await apiFetch('/api/analytics/students?from=2026-03-01&to=2026-04-30');
    expect(stuRes.status).toBe(200);
    const stuData = (await stuRes.json()) as {
      admissions: { month: string; count: number }[];
      belts: { belt_id: number | null; count: number }[];
      status: { active: number; left: number; paused: number };
    };
    expect(stuData.admissions).toEqual([
      { month: '2026-03', count: 2 },
      { month: '2026-04', count: 0 },
    ]);
    expect(stuData.belts.find((b) => b.belt_id === whiteId)?.count).toBe(1);
    expect(stuData.belts.find((b) => b.belt_id === null)?.count).toBe(1);

    const pRes = await apiFetch('/api/analytics/products?from=2026-03-01&to=2026-04-30');
    expect(pRes.status).toBe(200);
    expect(await pRes.json()).toEqual({
      items: [
        {
          product_id: productId,
          name_en: 'Gloves',
          name_bn: 'গ্লাভস',
          qty: 2,
          revenue: 1400,
          cost: 800,
          margin: 600,
        },
      ],
    });
  });

  it('exports CSV with UTF-8 BOM and RFC 4180 quoting for commas and quotes', async () => {
    const belts = await env.DB.prepare('SELECT id FROM belt ORDER BY sort_order ASC').all<{ id: number }>();
    const { partyId } = await seedStudent({
      sn: 10,
      name: 'Hasan, "Master" Ali',
      belt_id: belts.results[0].id,
    });
    await env.DB.prepare(
      `INSERT INTO charge (party_id, date, amount, category) VALUES (?, '2026-05-01', 1200, 'other')`,
    )
      .bind(partyId)
      .run();

    const res = await apiFetch('/api/export/students');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/csv; charset=utf-8');
    expect(res.headers.get('content-disposition')).toContain('attachment');

    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain('"Hasan, ""Master"" Ali"');
    expect(text).toContain(',White,1200,');
  });

  it('exports sales CSV with one row per sale item', async () => {
    const p1 = Number(
      (await env.DB.prepare(`INSERT INTO product (name_en, cost_price, sell_price) VALUES ('Staff', 200, 350)`).run())
        .meta.last_row_id,
    );
    const p2 = Number(
      (await env.DB.prepare(`INSERT INTO product (name_en, cost_price, sell_price) VALUES ('Shoes', 300, 500)`).run())
        .meta.last_row_id,
    );
    const saleId = Number(
      (await env.DB.prepare(`INSERT INTO sale (date, total) VALUES ('2026-06-01', 1200)`).run()).meta.last_row_id,
    );
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO sale_item (sale_id, product_id, qty, unit_price, unit_cost) VALUES (?, ?, 2, 350, 200)`).bind(saleId, p1),
      env.DB.prepare(`INSERT INTO sale_item (sale_id, product_id, qty, unit_price, unit_cost) VALUES (?, ?, 1, 500, 300)`).bind(saleId, p2),
    ]);

    const res = await apiFetch('/api/export/sales');
    expect(res.status).toBe(200);
    const lines = (await res.text()).replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines).toHaveLength(3); // 1 header + 2 items
  });

  it('rejects unknown settings keys with 400 and updates known keys', async () => {
    const badRes = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ unknown_key: 'hack' }),
    });
    expect(badRes.status).toBe(400);
    expect((await badRes.json()) as { error: string }).toMatchObject({ error: 'validation' });

    const okRes = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        school_name: 'Wudang Academy',
        school_address: 'Dhaka',
        school_phone: '01700000000',
        default_monthly_fee: '1800',
        delivery_charge_inside_dhaka: 100,
        delivery_charge_outside_dhaka: '180',
      }),
    });
    expect(okRes.status).toBe(200);
    const data = (await okRes.json()) as { settings: Record<string, string> };
    expect(data.settings.school_name).toBe('Wudang Academy');
    expect(data.settings.school_address).toBe('Dhaka');
    expect(data.settings.school_phone).toBe('01700000000');
    expect(data.settings.default_monthly_fee).toBe('1800');
    expect(data.settings.delivery_charge_inside_dhaka).toBe('100');
    expect(data.settings.delivery_charge_outside_dhaka).toBe('180');

    const badDelivery = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ delivery_charge_inside_dhaka: 10001 }),
    });
    expect(badDelivery.status).toBe(400);

    const tooLongAddr = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ school_address: 'x'.repeat(201) }),
    });
    expect(tooLongAddr.status).toBe(400);

    const tooLongPhone = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ school_phone: '9'.repeat(41) }),
    });
    expect(tooLongPhone.status).toBe(400);
  });

  it('enforces category validation and delete rules (409 system, 409 in_use)', async () => {
    // Reject invalid key
    const invalidRes = await apiFetch('/api/categories', {
      method: 'POST',
      body: JSON.stringify({
        direction: 'out',
        key: 'Bad Key!',
        name_en: 'Bad',
        name_bn: 'খারাপ',
      }),
    });
    expect(invalidRes.status).toBe(400);

    // Create custom category
    const createRes = await apiFetch('/api/categories', {
      method: 'POST',
      body: JSON.stringify({
        direction: 'out',
        key: 'tea_snacks',
        name_en: 'Tea & Snacks',
        name_bn: 'চা ও নাস্তা',
      }),
    });
    expect(createRes.status).toBe(200);
    const created = (await createRes.json()) as {
      category: { id: number; key: string; system: boolean };
    };
    expect(created.category.key).toBe('tea_snacks');
    expect(created.category.system).toBe(false);

    // Duplicate key -> 409 key_taken
    const dupRes = await apiFetch('/api/categories', {
      method: 'POST',
      body: JSON.stringify({
        direction: 'out',
        key: 'tea_snacks',
        name_en: 'Dup',
        name_bn: 'নকল',
      }),
    });
    expect(dupRes.status).toBe(409);
    expect(await dupRes.json()).toEqual({ error: 'key_taken' });

    // System category delete -> 409 system
    const sysCat = await env.DB.prepare(`SELECT id FROM category WHERE key = 'tuition'`).first<{ id: number }>();
    const sysDel = await apiFetch(`/api/categories/${sysCat!.id}`, { method: 'DELETE' });
    expect(sysDel.status).toBe(409);
    expect(await sysDel.json()).toEqual({ error: 'system' });

    // Category used in txn -> 409 in_use
    await env.DB.prepare(
      `INSERT INTO txn (date, direction, amount, category, method) VALUES ('2026-06-01', 'out', 100, 'tea_snacks', 'cash')`,
    ).run();
    const inUseDel = await apiFetch(`/api/categories/${created.category.id}`, { method: 'DELETE' });
    expect(inUseDel.status).toBe(409);
    expect(await inUseDel.json()).toEqual({ error: 'in_use' });

    // Unused custom category -> 200 ok
    const unusedRes = await apiFetch('/api/categories', {
      method: 'POST',
      body: JSON.stringify({
        direction: 'in',
        key: 'donation',
        name_en: 'Donation',
        name_bn: 'অনুদান',
      }),
    });
    const unused = (await unusedRes.json()) as { category: { id: number } };
    const delOk = await apiFetch(`/api/categories/${unused.category.id}`, { method: 'DELETE' });
    expect(delOk.status).toBe(200);
    expect(await delOk.json()).toEqual({ ok: true });
  });
});
