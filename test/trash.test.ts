import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { hashPassword } from '../worker/lib/auth';
import { restoreTrash } from '../worker/lib/trash';

let authCookie = '';

async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (authCookie) headers.set('Cookie', authCookie);
  const method = (init.method ?? 'GET').toUpperCase();
  if (
    (init.body || method === 'POST' || method === 'PUT' || method === 'DELETE') &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

async function selectAll(sql: string, ...binds: unknown[]) {
  const res = await env.DB.prepare(sql).bind(...binds).all<Record<string, unknown>>();
  return res.results;
}

async function latestTrashRow() {
  return env.DB
    .prepare('SELECT id, kind, label, payload, deleted_at, restored_at FROM trash ORDER BY id DESC LIMIT 1')
    .first<{
      id: number;
      kind: string;
      label: string;
      payload: string;
      deleted_at: string;
      restored_at: string | null;
    }>();
}

async function hasUpsertChangeLog(tbl: string, rowId: string | number, minSeq: number) {
  const row = await env.DB
    .prepare("SELECT seq FROM change_log WHERE tbl = ? AND row_id = ? AND op = 'upsert' AND seq > ? LIMIT 1")
    .bind(tbl, String(rowId), minSeq)
    .first<{ seq: number }>();
  return Boolean(row);
}

async function maxChangeSeq() {
  const row = await env.DB.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM change_log').first<{
    seq: number;
  }>();
  return row?.seq ?? 0;
}

describe('recycle bin (trash) and restore', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('trash-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.9.0.1',
      },
      body: JSON.stringify({ username: 'trash-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM trash'),
      env.DB.prepare('DELETE FROM sale_item'),
      env.DB.prepare('DELETE FROM stock_move'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM sale'),
      env.DB.prepare('DELETE FROM product_image'),
      env.DB.prepare('DELETE FROM product'),
      env.DB.prepare('DELETE FROM attendance'),
      env.DB.prepare('DELETE FROM student_document'),
      env.DB.prepare('DELETE FROM belt_promotion'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
      env.DB.prepare('DELETE FROM belt WHERE id > 9'),
      env.DB.prepare('DELETE FROM category WHERE system = 0'),
      env.DB.prepare('DELETE FROM change_log'),
    ]);
  });

  it('requires auth, hides payloads, filters deleted/restored/all, and exposes no delete route', async () => {
    const unauth = await SELF.fetch('https://example.com/api/trash');
    expect(unauth.status).toBe(401);

    const catRes = await api('/categories', {
      method: 'POST',
      body: JSON.stringify({
        direction: 'out',
        key: 'trash_vis_test',
        name_en: 'Trash Test Cat',
        name_bn: 'পরীক্ষা খাত',
      }),
    });
    const { category } = (await catRes.json()) as { category: { id: number } };
    await api(`/categories/${category.id}`, { method: 'DELETE' });

    const listDeleted = await api('/trash');
    expect(listDeleted.status).toBe(200);
    const body = (await listDeleted.json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(body.items).toHaveLength(1);
    const item = body.items[0];
    expect(item.kind).toBe('category');
    expect(item.label).toBe('Category Trash Test Cat');
    expect(item.restored_at).toBeNull();
    expect(item.counts).toEqual({ category: 1 });
    expect('payload' in item).toBe(false);

    // No delete/purge endpoint exists
    const purgeRes = await api(`/trash/${item.id}`, { method: 'DELETE' });
    expect(purgeRes.status).toBe(404);

    // Restored tab empty before restore
    const listRestoredBefore = await api('/trash?status=restored');
    expect(((await listRestoredBefore.json()) as { items: unknown[] }).items).toHaveLength(0);

    // Restore
    const restoreRes = await api(`/trash/${item.id}/restore`, { method: 'POST', body: '{}' });
    expect(restoreRes.status).toBe(200);
    expect(await restoreRes.json()).toEqual({ ok: true });

    // Deleted tab empty, Restored tab has it, All has it
    const listDeletedAfter = await api('/trash?status=deleted');
    expect(((await listDeletedAfter.json()) as { items: unknown[] }).items).toHaveLength(0);
    const listRestoredAfter = await api('/trash?status=restored');
    expect(((await listRestoredAfter.json()) as { items: unknown[] }).items).toHaveLength(1);
    const listAll = await api('/trash?status=all');
    expect(((await listAll.json()) as { items: unknown[] }).items).toHaveLength(1);

    // Unknown ID -> 404
    expect((await api('/trash/999999999/restore', { method: 'POST', body: '{}' })).status).toBe(404);
  });

  it('deletes and restores a student with party, promotion, pause, document, and preserves R2 files', async () => {
    const createStu = await api('/students', {
      method: 'POST',
      body: JSON.stringify({
        sn: 12,
        name: 'Rudayna',
        admission_date: '2026-01-15',
        monthly_fee: 1500,
        belt_id: 2,
      }),
    });
    expect(createStu.status).toBe(200);
    const { student } = (await createStu.json()) as {
      student: { id: number; party_id: number };
    };

    // Upload photo
    const photoBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const photoRes = await api(`/students/${student.id}/photo`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: photoBytes,
    });
    expect(photoRes.status).toBe(200);
    const { photo_url } = (await photoRes.json()) as { photo_url: string };
    const photoKey = photo_url.replace('/api/photos/', '');

    // Add pause
    const pauseRes = await api(`/students/${student.id}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-05', reason: 'Travel' }),
    });
    expect(pauseRes.status).toBe(200);

    // Add document + file
    const docCreate = await api(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: newId(), label: 'nid' }),
    });
    expect(docCreate.status).toBe(201);
    const { document: doc } = (await docCreate.json()) as { document: { id: number } };
    const docUp = await api(`/documents/${doc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: new TextEncoder().encode('%PDF-1.4\ntest'),
    });
    expect(docUp.status).toBe(200);
    const { document: uploadedDoc } = (await docUp.json()) as { document: { file_url: string } };
    const docKey = uploadedDoc.file_url.replace('/api/documents/file/', '');

    // Snapshot rows before delete
    const beforeStudent = await selectAll('SELECT * FROM student WHERE id = ?', student.id);
    const beforeParty = await selectAll('SELECT * FROM party WHERE student_id = ?', student.id);
    const beforePromo = await selectAll('SELECT * FROM belt_promotion WHERE student_id = ?', student.id);
    const beforePause = await selectAll('SELECT * FROM fee_pause WHERE student_id = ?', student.id);
    const beforeDoc = await selectAll('SELECT * FROM student_document WHERE student_id = ?', student.id);

    // Delete student
    const delRes = await api(`/students/${student.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true });

    // Rows gone
    expect(await selectAll('SELECT * FROM student WHERE id = ?', student.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM party WHERE student_id = ?', student.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM belt_promotion WHERE student_id = ?', student.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM fee_pause WHERE student_id = ?', student.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM student_document WHERE student_id = ?', student.id)).toHaveLength(0);

    // R2 objects still exist
    expect(await env.PHOTOS.get(photoKey)).not.toBeNull();
    expect(await env.PHOTOS.get(docKey)).not.toBeNull();

    // Trash row exists
    const trash = await latestTrashRow();
    expect(trash).not.toBeNull();
    expect(trash!.kind).toBe('student');
    expect(trash!.label).toBe('Student #12 Rudayna');

    // Restore
    const seqBefore = await maxChangeSeq();
    const res = await api(`/trash/${trash!.id}/restore`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    // Byte-identical rows back
    expect(await selectAll('SELECT * FROM student WHERE id = ?', student.id)).toEqual(beforeStudent);
    expect(await selectAll('SELECT * FROM party WHERE student_id = ?', student.id)).toEqual(beforeParty);
    expect(await selectAll('SELECT * FROM belt_promotion WHERE student_id = ?', student.id)).toEqual(beforePromo);
    expect(await selectAll('SELECT * FROM fee_pause WHERE student_id = ?', student.id)).toEqual(beforePause);
    expect(await selectAll('SELECT * FROM student_document WHERE student_id = ?', student.id)).toEqual(beforeDoc);

    // Change log upserts exist
    expect(await hasUpsertChangeLog('student', student.id, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('party', student.party_id, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('belt_promotion', beforePromo[0].id as number, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('fee_pause', beforePause[0].id as number, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('student_document', doc.id, seqBefore)).toBe(true);

    // Restore twice -> 409 already_restored
    const secondRestore = await api(`/trash/${trash!.id}/restore`, { method: 'POST', body: '{}' });
    expect(secondRestore.status).toBe(409);
    expect(await secondRestore.json()).toEqual({ error: 'already_restored' });
  });

  it('restores a full student snapshot including attendance, charges, and txns in parent-first order', async () => {
    const createStu = await api('/students', {
      method: 'POST',
      body: JSON.stringify({
        sn: 77,
        name: 'Full Record Student',
        admission_date: '2026-01-01',
        monthly_fee: 1000,
        admission_fee: 500,
        belt_id: 1,
      }),
    });
    const { student } = (await createStu.json()) as { student: { id: number; party_id: number } };

    await api(`/students/${student.id}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-06' }),
    });
    await api(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: newId(), label: 'nid' }),
    });
    await api('/attendance', {
      method: 'PUT',
      body: JSON.stringify({
        date: '2026-02-01',
        marks: [{ student_id: student.id, status: 'P' }],
      }),
    });
    await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-02-02',
        direction: 'in',
        amount: 500,
        category: 'admission',
        method: 'cash',
        party_id: student.party_id,
      }),
    });

    const before = {
      student: await selectAll('SELECT * FROM student WHERE id = ?', student.id),
      party: await selectAll('SELECT * FROM party WHERE id = ?', student.party_id),
      belt_promotion: await selectAll('SELECT * FROM belt_promotion WHERE student_id = ?', student.id),
      fee_pause: await selectAll('SELECT * FROM fee_pause WHERE student_id = ?', student.id),
      student_document: await selectAll('SELECT * FROM student_document WHERE student_id = ?', student.id),
      attendance: await selectAll('SELECT * FROM attendance WHERE student_id = ?', student.id),
      charge: await selectAll('SELECT * FROM charge WHERE party_id = ?', student.party_id),
      txn: await selectAll('SELECT * FROM txn WHERE party_id = ?', student.party_id),
    };

    const trashId = newId();
    await env.DB
      .prepare('INSERT INTO trash (id, kind, label, payload) VALUES (?, ?, ?, ?)')
      .bind(trashId, 'student', 'Student #77 Full Record Student', JSON.stringify({ rows: before }))
      .run();

    // Delete txn (ON DELETE SET NULL on party) and cascade delete student in DB
    await env.DB.prepare('DELETE FROM txn WHERE party_id = ?').bind(student.party_id).run();
    await env.DB.prepare('DELETE FROM student WHERE id = ?').bind(student.id).run();
    expect(await selectAll('SELECT * FROM charge WHERE party_id = ?', student.party_id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM attendance WHERE student_id = ?', student.id)).toHaveLength(0);

    const seqBefore = await maxChangeSeq();
    const res = await restoreTrash(env.DB, trashId);
    expect(res).toEqual({ ok: true });

    expect(await selectAll('SELECT * FROM student WHERE id = ?', student.id)).toEqual(before.student);
    expect(await selectAll('SELECT * FROM party WHERE id = ?', student.party_id)).toEqual(before.party);
    expect(await selectAll('SELECT * FROM belt_promotion WHERE student_id = ?', student.id)).toEqual(
      before.belt_promotion,
    );
    expect(await selectAll('SELECT * FROM fee_pause WHERE student_id = ?', student.id)).toEqual(before.fee_pause);
    expect(await selectAll('SELECT * FROM student_document WHERE student_id = ?', student.id)).toEqual(
      before.student_document,
    );
    expect(await selectAll('SELECT * FROM attendance WHERE student_id = ?', student.id)).toEqual(before.attendance);
    expect(await selectAll('SELECT * FROM charge WHERE party_id = ?', student.party_id)).toEqual(before.charge);
    expect(await selectAll('SELECT * FROM txn WHERE party_id = ?', student.party_id)).toEqual(before.txn);
    expect(await hasUpsertChangeLog('attendance', `${student.id}|2026-02-01`, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('charge', before.charge[0].id as number, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('txn', before.txn[0].id as number, seqBefore)).toBe(true);
  });

  it('returns 409 restore_conflict without partial inserts when student SN is taken meanwhile', async () => {
    const create1 = await api('/students', {
      method: 'POST',
      body: JSON.stringify({
        sn: 55,
        name: 'First SN 55',
        admission_date: '2026-01-01',
        belt_id: 1,
      }),
    });
    const { student: stu1 } = (await create1.json()) as { student: { id: number; party_id: number } };
    await api(`/students/${stu1.id}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-05' }),
    });

    await api(`/students/${stu1.id}`, { method: 'DELETE' });
    const trash = await latestTrashRow();
    expect(trash).not.toBeNull();

    // Another student takes SN 55
    const create2 = await api('/students', {
      method: 'POST',
      body: JSON.stringify({
        sn: 55,
        name: 'Second SN 55',
        admission_date: '2026-02-01',
      }),
    });
    expect(create2.status).toBe(200);

    const restoreRes = await api(`/trash/${trash!.id}/restore`, { method: 'POST', body: '{}' });
    expect(restoreRes.status).toBe(409);
    const errBody = (await restoreRes.json()) as { error: string; details?: { message: string } };
    expect(errBody.error).toBe('restore_conflict');
    expect(errBody.details?.message).toBeTruthy();

    // Nothing partially inserted and trash item remains unrestored
    expect(await selectAll('SELECT * FROM student WHERE id = ?', stu1.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM party WHERE id = ?', stu1.party_id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM belt_promotion WHERE student_id = ?', stu1.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM fee_pause WHERE student_id = ?', stu1.id)).toHaveLength(0);
    const trashAfter = await env.DB
      .prepare('SELECT restored_at FROM trash WHERE id = ?')
      .bind(trash!.id)
      .first<{ restored_at: string | null }>();
    expect(trashAfter?.restored_at).toBeNull();
  });

  it('deletes and restores a sale, preserving stock_qty before delete', async () => {
    const partyRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ kind: 'customer', name: 'Saif Customer' }),
    });
    const { party } = (await partyRes.json()) as { party: { id: number } };

    const prodRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Kung Fu Uniform',
        cost_price: 500,
        sell_price: 800,
        stock_qty: 10,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    const saleRes = await api('/sales', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-12-05',
        party_id: party.id,
        items: [{ product_id: product.id, qty: 3, unit_price: 800 }],
        paid: 1500,
        method: 'cash',
        note: 'Uniform order',
      }),
    });
    expect(saleRes.status).toBe(200);
    const { sale } = (await saleRes.json()) as { sale: { id: number } };

    const beforeProduct = await env.DB
      .prepare('SELECT stock_qty FROM product WHERE id = ?')
      .bind(product.id)
      .first<{ stock_qty: number }>();
    expect(beforeProduct?.stock_qty).toBe(7);

    const beforeSale = await selectAll('SELECT * FROM sale WHERE id = ?', sale.id);
    const beforeItems = await selectAll('SELECT * FROM sale_item WHERE sale_id = ?', sale.id);
    const beforeMoves = await selectAll('SELECT * FROM stock_move WHERE sale_id = ?', sale.id);
    const beforeCharges = await selectAll('SELECT * FROM charge WHERE sale_id = ?', sale.id);
    const beforeTxns = await selectAll('SELECT * FROM txn WHERE sale_id = ?', sale.id);

    const delRes = await api(`/sales/${sale.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);

    // Stock went back up to 10; sale rows removed
    const afterDelProduct = await env.DB
      .prepare('SELECT stock_qty FROM product WHERE id = ?')
      .bind(product.id)
      .first<{ stock_qty: number }>();
    expect(afterDelProduct?.stock_qty).toBe(10);
    expect(await selectAll('SELECT * FROM sale WHERE id = ?', sale.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM sale_item WHERE sale_id = ?', sale.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM stock_move WHERE sale_id = ?', sale.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM charge WHERE sale_id = ?', sale.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM txn WHERE sale_id = ?', sale.id)).toHaveLength(0);

    const trash = await latestTrashRow();
    expect(trash!.kind).toBe('sale');
    expect(trash!.label).toBe('Sale ৳2,400 (3 items, 2026-12-05)');

    const seqBefore = await maxChangeSeq();
    const restoreRes = await api(`/trash/${trash!.id}/restore`, { method: 'POST', body: '{}' });
    expect(restoreRes.status).toBe(200);

    const afterRestoreProduct = await env.DB
      .prepare('SELECT stock_qty FROM product WHERE id = ?')
      .bind(product.id)
      .first<{ stock_qty: number }>();
    expect(afterRestoreProduct?.stock_qty).toBe(7);

    expect(await selectAll('SELECT * FROM sale WHERE id = ?', sale.id)).toEqual(beforeSale);
    expect(await selectAll('SELECT * FROM sale_item WHERE sale_id = ?', sale.id)).toEqual(beforeItems);
    expect(await selectAll('SELECT * FROM stock_move WHERE sale_id = ?', sale.id)).toEqual(beforeMoves);
    expect(await selectAll('SELECT * FROM charge WHERE sale_id = ?', sale.id)).toEqual(beforeCharges);
    expect(await selectAll('SELECT * FROM txn WHERE sale_id = ?', sale.id)).toEqual(beforeTxns);

    expect(await hasUpsertChangeLog('sale', sale.id, seqBefore)).toBe(true);
    expect(await hasUpsertChangeLog('product', product.id, seqBefore)).toBe(true);
  });

  it('deletes and restores txn, charge, party, product, product_image, belt, promotion, pause, category, and document', async () => {
    // 1. Party
    const pRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ kind: 'other', name: 'Vendor Rahim', phone: '01700000000' }),
    });
    const { party } = (await pRes.json()) as { party: { id: number } };
    const beforeParty = await selectAll('SELECT * FROM party WHERE id = ?', party.id);
    expect((await api(`/parties/${party.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM party WHERE id = ?', party.id)).toHaveLength(0);
    const partyTrash = await latestTrashRow();
    expect(partyTrash!.kind).toBe('party');
    let seq = await maxChangeSeq();
    expect((await api(`/trash/${partyTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM party WHERE id = ?', party.id)).toEqual(beforeParty);
    expect(await hasUpsertChangeLog('party', party.id, seq)).toBe(true);

    // 2. Charge
    const chRes = await api('/charges', {
      method: 'POST',
      body: JSON.stringify({
        party_id: party.id,
        date: '2027-01-01',
        amount: 1500,
        category: 'tuition',
        month: '2027-01',
      }),
    });
    const { charge } = (await chRes.json()) as { charge: { id: number } };
    const beforeCharge = await selectAll('SELECT * FROM charge WHERE id = ?', charge.id);
    expect((await api(`/charges/${charge.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM charge WHERE id = ?', charge.id)).toHaveLength(0);
    const chargeTrash = await latestTrashRow();
    expect(chargeTrash!.kind).toBe('charge');
    expect(chargeTrash!.label).toBe('Tuition charge 2027-01 - Vendor Rahim');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${chargeTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM charge WHERE id = ?', charge.id)).toEqual(beforeCharge);
    expect(await hasUpsertChangeLog('charge', charge.id, seq)).toBe(true);

    // 3. Txn
    const txnRes = await api('/txns', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-12-05',
        direction: 'in',
        amount: 1500,
        category: 'payment',
        method: 'bkash',
        party_id: party.id,
      }),
    });
    const { txn } = (await txnRes.json()) as { txn: { id: number } };
    const beforeTxn = await selectAll('SELECT * FROM txn WHERE id = ?', txn.id);
    expect((await api(`/txns/${txn.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM txn WHERE id = ?', txn.id)).toHaveLength(0);
    const txnTrash = await latestTrashRow();
    expect(txnTrash!.kind).toBe('txn');
    expect(txnTrash!.label).toBe('Payment ৳1,500 - Vendor Rahim (2026-12-05)');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${txnTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM txn WHERE id = ?', txn.id)).toEqual(beforeTxn);
    expect(await hasUpsertChangeLog('txn', txn.id, seq)).toBe(true);

    // 4. Product & product_image
    const prodRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Nunchaku',
        cost_price: 300,
        sell_price: 550,
        stock_qty: 4,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };
    const imgId = newId();
    await api(`/products/${product.id}/images`, { method: 'POST', body: JSON.stringify({ id: imgId }) });
    const imgUp = await api(`/product-images/${imgId}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]),
    });
    expect(imgUp.status).toBe(200);

    // 4a. Delete product_image alone -> restore
    const beforeImg = await selectAll('SELECT * FROM product_image WHERE id = ?', imgId);
    expect((await api(`/product-images/${imgId}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM product_image WHERE id = ?', imgId)).toHaveLength(0);
    const imgTrash = await latestTrashRow();
    expect(imgTrash!.kind).toBe('product_image');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${imgTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM product_image WHERE id = ?', imgId)).toEqual(beforeImg);
    expect(await hasUpsertChangeLog('product_image', imgId, seq)).toBe(true);

    // 4b. Hard-delete product (with its image) -> restore
    const beforeProd = await selectAll('SELECT * FROM product WHERE id = ?', product.id);
    expect((await api(`/products/${product.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM product WHERE id = ?', product.id)).toHaveLength(0);
    expect(await selectAll('SELECT * FROM product_image WHERE product_id = ?', product.id)).toHaveLength(0);
    const prodTrash = await latestTrashRow();
    expect(prodTrash!.kind).toBe('product');
    expect(prodTrash!.label).toBe('Product Nunchaku');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${prodTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM product WHERE id = ?', product.id)).toEqual(beforeProd);
    expect(await selectAll('SELECT * FROM product_image WHERE id = ?', imgId)).toEqual(beforeImg);
    expect(await hasUpsertChangeLog('product', product.id, seq)).toBe(true);
    expect(await hasUpsertChangeLog('product_image', imgId, seq)).toBe(true);

    // 5. Belt
    const beltRes = await api('/belts', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Silver',
        name_bn: 'রুপালী',
        color_hex: '#c0c0c0',
        grading_fee: 600,
      }),
    });
    const { belt } = (await beltRes.json()) as { belt: { id: number } };
    const beforeBelt = await selectAll('SELECT * FROM belt WHERE id = ?', belt.id);
    expect((await api(`/belts/${belt.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM belt WHERE id = ?', belt.id)).toHaveLength(0);
    const beltTrash = await latestTrashRow();
    expect(beltTrash!.kind).toBe('belt');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${beltTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM belt WHERE id = ?', belt.id)).toEqual(beforeBelt);
    expect(await hasUpsertChangeLog('belt', belt.id, seq)).toBe(true);

    // 6. Promotion, Pause, Document on a student
    const stuRes = await api('/students', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Promo Pause Doc Student',
        admission_date: '2026-01-01',
      }),
    });
    const { student } = (await stuRes.json()) as { student: { id: number } };

    const promoRes = await api(`/students/${student.id}/promote`, {
      method: 'POST',
      body: JSON.stringify({ belt_id: belt.id, date: '2026-03-01', note: 'Passed' }),
    });
    const { promotion } = (await promoRes.json()) as { promotion: { id: number } };
    const beforePromo = await selectAll('SELECT * FROM belt_promotion WHERE id = ?', promotion.id);
    expect((await api(`/promotions/${promotion.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM belt_promotion WHERE id = ?', promotion.id)).toHaveLength(0);
    const promoTrash = await latestTrashRow();
    expect(promoTrash!.kind).toBe('promotion');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${promoTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM belt_promotion WHERE id = ?', promotion.id)).toEqual(beforePromo);
    expect(await hasUpsertChangeLog('belt_promotion', promotion.id, seq)).toBe(true);

    const pauseRes = await api(`/students/${student.id}/pause`, {
      method: 'POST',
      body: JSON.stringify({ from_month: '2026-04', reason: 'Sick' }),
    });
    const { pause } = (await pauseRes.json()) as { pause: { id: number } };
    const beforePause = await selectAll('SELECT * FROM fee_pause WHERE id = ?', pause.id);
    expect((await api(`/pauses/${pause.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM fee_pause WHERE id = ?', pause.id)).toHaveLength(0);
    const pauseTrash = await latestTrashRow();
    expect(pauseTrash!.kind).toBe('pause');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${pauseTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM fee_pause WHERE id = ?', pause.id)).toEqual(beforePause);
    expect(await hasUpsertChangeLog('fee_pause', pause.id, seq)).toBe(true);

    const docRes = await api(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: newId(), label: 'birth_certificate' }),
    });
    const { document: doc } = (await docRes.json()) as { document: { id: number } };
    const docUp = await api(`/documents/${doc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6]),
    });
    const { document: uploadedDoc } = (await docUp.json()) as { document: { file_url: string } };
    const docR2Key = uploadedDoc.file_url.replace('/api/documents/file/', '');
    const beforeDoc = await selectAll('SELECT * FROM student_document WHERE id = ?', doc.id);
    expect((await api(`/documents/${doc.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM student_document WHERE id = ?', doc.id)).toHaveLength(0);
    expect(await env.PHOTOS.get(docR2Key)).not.toBeNull();
    const docTrash = await latestTrashRow();
    expect(docTrash!.kind).toBe('document');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${docTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM student_document WHERE id = ?', doc.id)).toEqual(beforeDoc);
    expect(await hasUpsertChangeLog('student_document', doc.id, seq)).toBe(true);

    // 7. Category
    const catRes = await api('/categories', {
      method: 'POST',
      body: JSON.stringify({
        direction: 'out',
        key: 'snacks',
        name_en: 'Snacks',
        name_bn: 'নাস্তা',
      }),
    });
    const { category } = (await catRes.json()) as { category: { id: number } };
    const beforeCat = await selectAll('SELECT * FROM category WHERE id = ?', category.id);
    expect((await api(`/categories/${category.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM category WHERE id = ?', category.id)).toHaveLength(0);
    const catTrash = await latestTrashRow();
    expect(catTrash!.kind).toBe('category');
    expect(catTrash!.label).toBe('Category Snacks');
    seq = await maxChangeSeq();
    expect((await api(`/trash/${catTrash!.id}/restore`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(await selectAll('SELECT * FROM category WHERE id = ?', category.id)).toEqual(beforeCat);
    expect(await hasUpsertChangeLog('category', category.id, seq)).toBe(true);
  });

  it('archives products with sales/moves without creating a trash entry', async () => {
    const prodRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Archived Glove',
        cost_price: 200,
        sell_price: 400,
        stock_qty: 5,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    await api('/sales', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-12-05',
        party_id: null,
        items: [{ product_id: product.id, qty: 1, unit_price: 400 }],
        paid: 400,
        method: 'cash',
      }),
    });

    const delRes = await api(`/products/${product.id}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(await latestTrashRow()).toBeNull();
  });
});
