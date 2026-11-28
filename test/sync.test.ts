import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { computeBalance } from '../shared/ledger';
import { hashPassword } from '../worker/lib/auth';
import { generateTuition } from '../worker/lib/dues';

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

async function clearSyncedData() {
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
    env.DB.prepare("DELETE FROM category WHERE system = 0 AND key NOT IN ('rent', 'salary', 'utilities', 'equipment', 'transport')"),
    env.DB.prepare('DELETE FROM belt WHERE id > 9'),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('offline sync server contract', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('sync-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.9.0.1',
      },
      body: JSON.stringify({ username: 'sync-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await clearSyncedData();
  });

  it('newId generates strictly increasing safe integers and computeBalance matches ledger math', () => {
    const ids: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const id = newId();
      expect(Number.isSafeInteger(id)).toBe(true);
      expect(id).toBeGreaterThan(1_000_000_000_000);
      if (i > 0) expect(id).toBeGreaterThan(ids[i - 1]);
      ids.push(id);
    }

    const bal = computeBalance(
      [
        { amount: 1500, waived: 0 },
        { amount: 500, waived: 1 },
        { amount: 300, waived: false },
      ],
      [
        { direction: 'in', amount: 1000 },
        { direction: 'out', amount: 200 },
      ],
    );
    expect(bal).toBe(1000);
  });

  it('logs insert, update, delete, and cascaded deletes in change_log', async () => {
    // Unsynced auth table writes should NOT touch change_log
    await env.DB
      .prepare('INSERT INTO login_attempt (id, ip, at) VALUES (?, ?, ?)')
      .bind(newId(), '127.0.0.1', Date.now())
      .run();
    const afterAuth = await env.DB
      .prepare('SELECT COUNT(*) AS cnt FROM change_log')
      .first<{ cnt: number }>();
    expect(afterAuth?.cnt).toBe(0);

    // Create student -> student + party upserts
    const stuRes = await api('/students', {
      method: 'POST',
      body: JSON.stringify({ name: 'Cascade Test', admission_date: '2026-06-01' }),
    });
    const { student } = (await stuRes.json()) as { student: { id: number; party_id: number } };

    // Attendance insert -> update -> delete uses student_id|date key
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-02',
        marks: [{ student_id: student.id, status: 'P' }],
      }),
    });
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-02',
        marks: [{ student_id: student.id, status: 'A' }],
      }),
    });
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-02',
        marks: [{ student_id: student.id, status: null }],
      }),
    });

    const attLogs = await env.DB
      .prepare("SELECT row_id, op FROM change_log WHERE tbl = 'attendance' ORDER BY seq ASC")
      .all<{ row_id: string; op: string }>();
    expect(attLogs.results).toEqual([
      { row_id: `${student.id}|2026-06-02`, op: 'upsert' },
      { row_id: `${student.id}|2026-06-02`, op: 'upsert' },
      { row_id: `${student.id}|2026-06-02`, op: 'delete' },
    ]);

    // Setting update logs key
    await api('/settings', {
      method: 'PUT',
      body: JSON.stringify({ school_name: 'Shaolin Sync' }),
    });
    const settingLog = await env.DB
      .prepare("SELECT row_id, op FROM change_log WHERE tbl = 'setting' ORDER BY seq DESC LIMIT 1")
      .first<{ row_id: string; op: string }>();
    expect(settingLog).toEqual({ row_id: 'school_name', op: 'upsert' });

    // Create product and sale with charge + txn, then delete sale -> cascade deletes logged
    const prodRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Sword',
        cost_price: 500,
        sell_price: 1000,
        stock_qty: 10,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    const saleId = newId();
    const chargeId = newId();
    const txnId = newId();
    const saleRes = await api('/sales', {
      method: 'POST',
      body: JSON.stringify({
        id: saleId,
        charge_id: chargeId,
        txn_id: txnId,
        date: '2026-06-03',
        party_id: student.party_id,
        items: [{ product_id: product.id, qty: 2, unit_price: 1000 }],
        paid: 500,
        method: 'cash',
      }),
    });
    expect(saleRes.status).toBe(200);

    await env.DB.prepare('DELETE FROM change_log').run();

    const delRes = await api(`/sales/${saleId}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    const cascadeLogs = await env.DB
      .prepare('SELECT tbl, row_id, op FROM change_log ORDER BY seq ASC')
      .all<{ tbl: string; row_id: string; op: string }>();

    const deletedTables = cascadeLogs.results
      .filter((r) => r.op === 'delete')
      .map((r) => r.tbl);
    expect(deletedTables).toContain('sale');
    expect(deletedTables).toContain('sale_item');
    expect(deletedTables).toContain('stock_move');
    expect(deletedTables).toContain('charge');
    expect(deletedTables).toContain('txn');
    expect(cascadeLogs.results).toContainEqual({ tbl: 'charge', row_id: String(chargeId), op: 'delete' });
    expect(cascadeLogs.results).toContainEqual({ tbl: 'txn', row_id: String(txnId), op: 'delete' });
    expect(cascadeLogs.results).toContainEqual({ tbl: 'sale', row_id: String(saleId), op: 'delete' });
    expect(cascadeLogs.results).toContainEqual({ tbl: 'product', row_id: String(product.id), op: 'upsert' });
  });

  it('GET /sync/pull supports full snapshot, incremental, deletes, chunking, and 90-day pruning', async () => {
    // Unauthenticated -> 401
    const unauth = await SELF.fetch('https://example.com/api/sync/pull');
    expect(unauth.status).toBe(401);

    // Empty change_log -> full: true, cursor: 0, seeded belts/categories/settings included
    const initPullRes = await api('/sync/pull');
    expect(initPullRes.status).toBe(200);
    const initPull = (await initPullRes.json()) as {
      cursor: number;
      full: boolean;
      tables: Record<string, Array<Record<string, unknown>>>;
      deletes: Array<{ tbl: string; row_id: string }>;
    };
    expect(initPull.full).toBe(true);
    expect(initPull.cursor).toBe(0);
    expect(initPull.deletes).toEqual([]);
    expect(initPull.tables.belt.length).toBeGreaterThanOrEqual(9);
    expect(initPull.tables.category.length).toBeGreaterThanOrEqual(14);
    expect(initPull.tables.setting.length).toBeGreaterThanOrEqual(6);
    expect(initPull.tables.student).toEqual([]);

    // Create student, mark attendance, update setting -> incremental pull
    const sId = newId();
    const pId = newId();
    await api('/students', {
      method: 'POST',
      body: JSON.stringify({
        id: sId,
        party_id: pId,
        name: 'Sync Student',
        admission_date: '2026-06-01',
      }),
    });
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-06-05',
        marks: [{ student_id: sId, status: 'P' }],
      }),
    });
    await api('/settings', {
      method: 'PUT',
      body: JSON.stringify({ school_name: 'Updated School' }),
    });

    const inc1Res = await api(`/sync/pull?since=${initPull.cursor}`);
    expect(inc1Res.status).toBe(200);
    const inc1 = (await inc1Res.json()) as typeof initPull;
    // Note: since initPull.cursor was 0, since=0 always returns full=true per contract
    expect(inc1.full).toBe(true);
    expect(inc1.cursor).toBeGreaterThan(0);

    // Now pull incrementally from inc1.cursor with no changes
    const noopRes = await api(`/sync/pull?since=${inc1.cursor}`);
    const noop = (await noopRes.json()) as typeof initPull;
    expect(noop.full).toBe(false);
    expect(noop.cursor).toBe(inc1.cursor);
    expect(noop.tables).toEqual({});
    expect(noop.deletes).toEqual([]);

    // Create + update + delete party in one window -> only delete returned; create + update product -> latest row returned
    const tmpPartyId = newId();
    await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ id: tmpPartyId, kind: 'customer', name: 'Temp' }),
    });
    await api(`/parties/${tmpPartyId}`, {
      method: 'PUT',
      body: JSON.stringify({ name: 'Temp Edited' }),
    });
    await api(`/parties/${tmpPartyId}`, { method: 'DELETE' });

    const prodId = newId();
    await api('/products', {
      method: 'POST',
      body: JSON.stringify({ id: prodId, name_en: 'Stick', cost_price: 100, sell_price: 200 }),
    });
    await api(`/products/${prodId}`, {
      method: 'PUT',
      body: JSON.stringify({ sell_price: 250 }),
    });

    // Delete and re-insert attendance in same window -> upsert wins
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({ date: '2026-06-05', marks: [{ student_id: sId, status: null }] }),
    });
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({ date: '2026-06-05', marks: [{ student_id: sId, status: 'A' }] }),
    });

    const inc2Res = await api(`/sync/pull?since=${inc1.cursor}`);
    const inc2 = (await inc2Res.json()) as typeof initPull;
    expect(inc2.full).toBe(false);
    expect(inc2.cursor).toBeGreaterThan(inc1.cursor);
    expect(inc2.deletes).toEqual([{ tbl: 'party', row_id: String(tmpPartyId) }]);
    expect(inc2.tables.party).toBeUndefined();
    expect(inc2.tables.product).toHaveLength(1);
    expect(inc2.tables.product[0]).toMatchObject({ id: prodId, sell_price: 250, active: 1 });
    expect(inc2.tables.attendance).toEqual([{ student_id: sId, date: '2026-06-05', status: 'A' }]);

    // Test chunking (> 90 IDs for party, > 45 pairs for attendance)
    const partyStmts: D1PreparedStatement[] = [];
    for (let i = 0; i < 105; i++) {
      partyStmts.push(
        env.DB
          .prepare("INSERT INTO party (id, kind, name) VALUES (?, 'customer', ?)")
          .bind(newId(), `Chunk Cust ${i}`),
      );
    }
    const attStmts: D1PreparedStatement[] = [];
    for (let i = 1; i <= 50; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      const month = i <= 28 ? '01' : '02';
      attStmts.push(
        env.DB
          .prepare('INSERT INTO attendance (student_id, date, status) VALUES (?, ?, ?)')
          .bind(sId, `2026-${month}-${day}`, 'P'),
      );
    }
    await env.DB.batch([...partyStmts, ...attStmts]);

    const chunkPull = (await (await api(`/sync/pull?since=${inc2.cursor}`)).json()) as typeof initPull;
    expect(chunkPull.full).toBe(false);
    expect(chunkPull.tables.party).toHaveLength(105);
    expect(chunkPull.tables.attendance).toHaveLength(50);

    // Test 90-day pruning and since < MIN(seq) - 1 triggering full: true
    const ninetyOneDaysAgo = Date.now() - 91 * 24 * 60 * 60 * 1000;
    await env.DB
      .prepare('UPDATE change_log SET at = ? WHERE seq <= ?')
      .bind(ninetyOneDaysAgo, inc2.cursor)
      .run();

    // Since = inc1.cursor (< MIN(seq) - 1 after pruning) -> triggers full: true and prunes old rows
    const prunedPull = (await (await api(`/sync/pull?since=${inc1.cursor}`)).json()) as typeof initPull;
    expect(prunedPull.full).toBe(true);
    expect(prunedPull.deletes).toEqual([]);

    const minAfter = await env.DB
      .prepare('SELECT MIN(seq) AS min_seq FROM change_log')
      .first<{ min_seq: number }>();
    expect(minAfter?.min_seq).toBeGreaterThan(inc2.cursor);

    // Since = min_seq - 1 -> NOT older than MIN(seq) - 1 -> incremental!
    const boundaryPull = (await (await api(`/sync/pull?since=${minAfter!.min_seq - 1}`)).json()) as typeof initPull;
    expect(boundaryPull.full).toBe(false);
  });

  it('enforces idempotency on all 11 create endpoints and uses client IDs on POST /sales', async () => {
    // Invalid client ID rejected with 400
    const badIdRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ id: -5, kind: 'customer', name: 'Bad' }),
    });
    expect(badIdRes.status).toBe(400);
    const unsafeIdRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ id: Number.MAX_SAFE_INTEGER + 1, kind: 'customer', name: 'Unsafe' }),
    });
    expect(unsafeIdRes.status).toBe(400);

    // 1. POST /belts
    const beltId = newId();
    const beltBody = {
      id: beltId,
      name_en: 'Silver',
      name_bn: 'রুপালি',
      color_hex: '#c0c0c0',
      grading_fee: 700,
    };
    const b1 = await api('/belts', { method: 'POST', body: JSON.stringify(beltBody) });
    expect(b1.status).toBe(200);
    const b2 = await api('/belts', { method: 'POST', body: JSON.stringify(beltBody) });
    expect(b2.status).toBe(200);
    expect(await b2.json()).toEqual(await b1.json());
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS cnt FROM belt WHERE id = ?').bind(beltId).first<{ cnt: number }>())?.cnt,
    ).toBe(1);

    // 2. POST /students (including sn + party_id + admission_charge_id + promotion_id)
    const studentId = newId();
    const stuPartyId = newId();
    const admChargeId = newId();
    const initPromoId = newId();
    const stuBody = {
      id: studentId,
      party_id: stuPartyId,
      admission_charge_id: admChargeId,
      promotion_id: initPromoId,
      sn: 77,
      name: 'Idempotent Student',
      admission_date: '2026-06-01',
      monthly_fee: 1200,
      admission_fee: 1000,
      belt_id: beltId,
    };
    const s1 = await api('/students', { method: 'POST', body: JSON.stringify(stuBody) });
    expect(s1.status).toBe(200);
    const s1Json = (await s1.json()) as { student: { id: number; party_id: number; balance: number } };
    expect(s1Json.student.id).toBe(studentId);
    expect(s1Json.student.party_id).toBe(stuPartyId);
    expect(s1Json.student.balance).toBe(1000);

    // Replay with same id + same sn -> 200 (not 409 sn_taken), no double charge
    const s2 = await api('/students', { method: 'POST', body: JSON.stringify(stuBody) });
    expect(s2.status).toBe(200);
    expect(await s2.json()).toEqual(s1Json);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS cnt FROM charge WHERE party_id = ?').bind(stuPartyId).first<{ cnt: number }>())?.cnt,
    ).toBe(1);

    // 3. POST /students/:id/promote
    const promoId = newId();
    const gradingChargeId = newId();
    const promoBody = {
      id: promoId,
      charge_id: gradingChargeId,
      belt_id: 2,
      date: '2026-06-15',
      charge_fee: true,
      fee_amount: 500,
    };
    const pr1 = await api(`/students/${studentId}/promote`, { method: 'POST', body: JSON.stringify(promoBody) });
    expect(pr1.status).toBe(200);
    const pr2 = await api(`/students/${studentId}/promote`, { method: 'POST', body: JSON.stringify(promoBody) });
    expect(pr2.status).toBe(200);
    expect(await pr2.json()).toEqual(await pr1.json());
    expect(
      (await env.DB.prepare("SELECT COUNT(*) AS cnt FROM charge WHERE party_id = ? AND category = 'grading'").bind(stuPartyId).first<{ cnt: number }>())?.cnt,
    ).toBe(1);

    // 4. POST /students/:id/pause
    const pauseId = newId();
    const pauseBody = { id: pauseId, from_month: '2026-07', reason: 'Rest' };
    const pa1 = await api(`/students/${studentId}/pause`, { method: 'POST', body: JSON.stringify(pauseBody) });
    expect(pa1.status).toBe(200);
    // Replay -> 200 (not 409 already_paused)
    const pa2 = await api(`/students/${studentId}/pause`, { method: 'POST', body: JSON.stringify(pauseBody) });
    expect(pa2.status).toBe(200);
    expect(await pa2.json()).toEqual(await pa1.json());

    // 5. POST /parties
    const partyId = newId();
    const partyBody = { id: partyId, kind: 'customer', name: 'Idem Customer' };
    const pt1 = await api('/parties', { method: 'POST', body: JSON.stringify(partyBody) });
    expect(pt1.status).toBe(200);
    const pt2 = await api('/parties', { method: 'POST', body: JSON.stringify(partyBody) });
    expect(pt2.status).toBe(200);
    expect(await pt2.json()).toEqual(await pt1.json());

    // 6. POST /charges (tuition month replay -> 200, not 409 duplicate_tuition_month)
    const chargeId = newId();
    const chargeBody = {
      id: chargeId,
      party_id: stuPartyId,
      date: '2026-06-01',
      amount: 1200,
      category: 'tuition',
      month: '2026-06',
    };
    const c1 = await api('/charges', { method: 'POST', body: JSON.stringify(chargeBody) });
    expect(c1.status).toBe(200);
    const c2 = await api('/charges', { method: 'POST', body: JSON.stringify(chargeBody) });
    expect(c2.status).toBe(200);
    expect(await c2.json()).toEqual(await c1.json());

    // 7. POST /txns
    const txnId = newId();
    const txnBody = {
      id: txnId,
      date: '2026-06-05',
      direction: 'in',
      amount: 1200,
      category: 'tuition',
      method: 'cash',
      party_id: stuPartyId,
    };
    const t1 = await api('/txns', { method: 'POST', body: JSON.stringify(txnBody) });
    expect(t1.status).toBe(200);
    const t2 = await api('/txns', { method: 'POST', body: JSON.stringify(txnBody) });
    expect(t2.status).toBe(200);
    expect(await t2.json()).toEqual(await t1.json());

    // 8. POST /products
    const productId = newId();
    const prodBody = {
      id: productId,
      name_en: 'Nunchaku',
      cost_price: 300,
      sell_price: 600,
      stock_qty: 2,
    };
    const pd1 = await api('/products', { method: 'POST', body: JSON.stringify(prodBody) });
    expect(pd1.status).toBe(200);
    const pd2 = await api('/products', { method: 'POST', body: JSON.stringify(prodBody) });
    expect(pd2.status).toBe(200);
    expect(await pd2.json()).toEqual(await pd1.json());

    // 9. POST /products/:id/stock (purchase with txn_id)
    const stockTxnId = newId();
    const stockBody = {
      txn_id: stockTxnId,
      date: '2026-06-06',
      qty: 3,
      reason: 'purchase',
      unit_cost: 350,
      method: 'cash',
    };
    const st1 = await api(`/products/${productId}/stock`, { method: 'POST', body: JSON.stringify(stockBody) });
    expect(st1.status).toBe(200);
    const st1Json = (await st1.json()) as { product: { stock_qty: number } };
    expect(st1Json.product.stock_qty).toBe(5);
    const st2 = await api(`/products/${productId}/stock`, { method: 'POST', body: JSON.stringify(stockBody) });
    expect(st2.status).toBe(200);
    expect(await st2.json()).toEqual(st1Json);
    expect(
      (await env.DB.prepare('SELECT stock_qty FROM product WHERE id = ?').bind(productId).first<{ stock_qty: number }>())?.stock_qty,
    ).toBe(5);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS cnt FROM stock_move WHERE product_id = ?').bind(productId).first<{ cnt: number }>())?.cnt,
    ).toBe(1);

    // 10. POST /sales with client ids (id, charge_id, txn_id) -> uses them, no double stock decrement or charge on replay
    const saleId = newId();
    const saleChargeId = newId();
    const saleTxnId = newId();
    const saleBody = {
      id: saleId,
      charge_id: saleChargeId,
      txn_id: saleTxnId,
      date: '2026-06-07',
      party_id: partyId,
      items: [{ product_id: productId, qty: 4, unit_price: 600 }],
      paid: 1000,
      method: 'bkash',
    };
    const sa1 = await api('/sales', { method: 'POST', body: JSON.stringify(saleBody) });
    expect(sa1.status).toBe(200);
    const sa1Json = (await sa1.json()) as { sale: { id: number; total: number; paid: number } };
    expect(sa1Json.sale.id).toBe(saleId);

    // Verify client IDs were used on charge & txn
    const usedCharge = await env.DB
      .prepare('SELECT id, sale_id, amount FROM charge WHERE id = ?')
      .bind(saleChargeId)
      .first<{ id: number; sale_id: number; amount: number }>();
    expect(usedCharge).toEqual({ id: saleChargeId, sale_id: saleId, amount: 2400 });
    const usedTxn = await env.DB
      .prepare('SELECT id, sale_id, amount FROM txn WHERE id = ?')
      .bind(saleTxnId)
      .first<{ id: number; sale_id: number; amount: number }>();
    expect(usedTxn).toEqual({ id: saleTxnId, sale_id: saleId, amount: 1000 });

    // Replay sale -> even though stock_qty is now 1 (< 4), replay returns 200 with no side effects!
    const sa2 = await api('/sales', { method: 'POST', body: JSON.stringify(saleBody) });
    expect(sa2.status).toBe(200);
    expect(await sa2.json()).toEqual(sa1Json);
    expect(
      (await env.DB.prepare('SELECT stock_qty FROM product WHERE id = ?').bind(productId).first<{ stock_qty: number }>())?.stock_qty,
    ).toBe(1);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS cnt FROM charge WHERE sale_id = ?').bind(saleId).first<{ cnt: number }>())?.cnt,
    ).toBe(1);
    expect(
      (await env.DB.prepare('SELECT COUNT(*) AS cnt FROM txn WHERE sale_id = ?').bind(saleId).first<{ cnt: number }>())?.cnt,
    ).toBe(1);

    // 11. POST /categories (200 on create and replay)
    const catId = newId();
    const catBody = {
      id: catId,
      direction: 'out',
      key: 'idem_cat',
      name_en: 'Idem Cat',
      name_bn: 'আইডেম',
    };
    const ca1 = await api('/categories', { method: 'POST', body: JSON.stringify(catBody) });
    expect(ca1.status).toBe(200);
    const ca2 = await api('/categories', { method: 'POST', body: JSON.stringify(catBody) });
    expect(ca2.status).toBe(200);
    expect(await ca2.json()).toEqual(await ca1.json());
  });

  it('generateTuition remains idempotent and assigns non-sequential newId() charge IDs', async () => {
    const s1 = newId();
    const p1 = newId();
    const s2 = newId();
    const p2 = newId();
    await env.DB.batch([
      env.DB
        .prepare("INSERT INTO student (id, sn, name, admission_date, monthly_fee, status) VALUES (?, 1, 'A', '2026-01-01', 1500, 'active')")
        .bind(s1),
      env.DB
        .prepare("INSERT INTO party (id, kind, student_id, name) VALUES (?, 'student', ?, 'A')")
        .bind(p1, s1),
      env.DB
        .prepare("INSERT INTO student (id, sn, name, admission_date, monthly_fee, status) VALUES (?, 2, 'B', '2026-01-01', 1800, 'active')")
        .bind(s2),
      env.DB
        .prepare("INSERT INTO party (id, kind, student_id, name) VALUES (?, 'student', ?, 'B')")
        .bind(p2, s2),
    ]);

    const first = await generateTuition(env.DB, '2026-06');
    const second = await generateTuition(env.DB, '2026-06');
    expect(first).toBe(2);
    expect(second).toBe(0);

    const { results } = await env.DB
      .prepare("SELECT id FROM charge WHERE category = 'tuition' AND month = '2026-06' ORDER BY id ASC")
      .all<{ id: number }>();
    expect(results).toHaveLength(2);
    for (const row of results) {
      expect(row.id).toBeGreaterThan(1_000_000_000_000);
      expect(Number.isSafeInteger(row.id)).toBe(true);
    }
  });
});
