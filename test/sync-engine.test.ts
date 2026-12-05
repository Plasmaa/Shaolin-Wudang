import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { newId } from '../shared/ids';
import { hashPassword } from '../worker/lib/auth';
import { openDb } from '../src/admin/offline/core.js';
import { createSyncEngine } from '../src/admin/offline/sync.js';

let authCookie = '';

async function serverApi(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { Cookie: authCookie };
  if (body !== undefined || method === 'POST' || method === 'PUT' || method === 'DELETE') {
    headers['Content-Type'] = 'application/json';
  }
  const res = await SELF.fetch(`https://example.com/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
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
    env.DB.prepare(
      "DELETE FROM category WHERE system = 0 AND key NOT IN ('rent', 'salary', 'utilities', 'equipment', 'transport')",
    ),
    env.DB.prepare('DELETE FROM belt WHERE id > 9'),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

function createTestSync({
  fetchOverride,
}: {
  fetchOverride?: (
    url: string,
    init: RequestInit,
    realFetch: () => Promise<Response>,
  ) => Promise<Response>;
} = {}) {
  const db = openDb({
    name: `sync-engine-${crypto.randomUUID()}`,
    indexedDB: new IDBFactory(),
    IDBKeyRange,
  });
  const calls: Array<{ method: string; url: string }> = [];
  const uploadedPhotos: number[] = [];
  const uploadedFiles: string[] = [];
  let pullCount = 0;
  let status: Record<string, unknown> = {
    online: true,
    syncing: false,
    pending: 0,
    failed: 0,
    lastSync: null,
    authRequired: false,
    ready: false,
  };

  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    calls.push({ method, url });
    const headers = new Headers(init.headers);
    headers.set('Cookie', authCookie);
    const realFetch = () =>
      SELF.fetch(`https://example.com${url}`, {
        ...init,
        headers,
      });
    if (fetchOverride) {
      return fetchOverride(url, init, realFetch);
    }
    return realFetch();
  };

  const engine = createSyncEngine({
    db,
    fetchImpl,
    onStatusChange: (patch: Record<string, unknown>) => {
      status = { ...status, ...patch };
    },
    onPull: () => {
      pullCount += 1;
    },
    onPhotoUploaded: (studentId: number) => {
      uploadedPhotos.push(studentId);
    },
    onFileUploaded: (path: string) => {
      uploadedFiles.push(path);
    },
  });

  return {
    db,
    engine,
    calls,
    uploadedPhotos,
    uploadedFiles,
    getStatus: () => status,
    getPullCount: () => pullCount,
  };
}

describe('sync engine (docs/sync.md §5)', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('sync-pass-123');
    await env.DB.prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
    )
      .bind('sync-engine-admin', hash, salt, iterations)
      .run();

    const res = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.9.8.7',
      },
      body: JSON.stringify({ username: 'sync-engine-admin', password: 'sync-pass-123' }),
    });
    expect(res.status).toBe(200);
    authCookie = (res.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await clearSyncedData();
  });

  it('pushes pending ops in seq order, pulls, clears _op rows, and stores cursor', async () => {
    const { db, engine, calls, getStatus, getPullCount } = createTestSync();
    const id1 = newId();
    const id2 = newId();
    const orphanId = newId();

    await db.txn.bulkPut([
      {
        id: id1,
        date: '2026-06-01',
        direction: 'in',
        amount: 500,
        category: 'other',
        method: 'cash',
        party_id: null,
        sale_id: null,
        note: 'first',
        _op: 'op-1',
      },
      {
        id: id2,
        date: '2026-06-02',
        direction: 'out',
        amount: 200,
        category: 'rent',
        method: 'cash',
        party_id: null,
        sale_id: null,
        note: 'second',
        _op: 'op-2',
      },
      {
        id: orphanId,
        date: '2026-06-03',
        direction: 'in',
        amount: 999,
        category: 'other',
        method: 'cash',
        party_id: null,
        sale_id: null,
        note: 'orphan',
        _op: 'op-orphan',
      },
    ]);

    await db.outbox.bulkAdd([
      {
        opId: 'op-1',
        method: 'POST',
        path: '/txns',
        body: {
          id: id1,
          date: '2026-06-01',
          direction: 'in',
          amount: 500,
          category: 'other',
          method: 'cash',
          note: 'first',
        },
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
      {
        opId: 'op-2',
        method: 'POST',
        path: '/txns',
        body: {
          id: id2,
          date: '2026-06-02',
          direction: 'out',
          amount: 200,
          category: 'rent',
          method: 'cash',
          note: 'second',
        },
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
    ]);

    await engine.syncNow();

    expect(await engine.pendingCount()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(calls).toEqual([
      { method: 'POST', url: '/api/txns' },
      { method: 'POST', url: '/api/txns' },
      { method: 'GET', url: '/api/sync/pull?since=0' },
    ]);

    const serverTxns = await serverApi('GET', '/txns');
    expect(serverTxns.status).toBe(200);
    expect(serverTxns.json.items.map((t: { id: number }) => t.id)).toEqual([id2, id1]);

    const local1 = await db.txn.get(id1);
    const local2 = await db.txn.get(id2);
    expect(local1).toMatchObject({ id: id1, amount: 500, note: 'first' });
    expect(local1._op).toBeUndefined();
    expect(local2).toMatchObject({ id: id2, amount: 200, note: 'second' });
    expect(local2._op).toBeUndefined();
    expect(await db.txn.get(orphanId)).toBeUndefined();

    const cursorRow = await db.meta.get('cursor');
    const lastSyncRow = await db.meta.get('lastSync');
    expect(cursorRow?.value).toBeGreaterThan(0);
    expect(lastSyncRow?.value).toBeGreaterThan(0);
    expect(getPullCount()).toBe(1);
    expect(getStatus()).toMatchObject({
      pending: 0,
      failed: 0,
      ready: true,
      syncing: false,
      authRequired: false,
    });
  });

  it('treats idempotent replay and benign conflict/404 codes as success', async () => {
    const stuId = newId();
    const partyId = newId();
    await serverApi('POST', '/students', {
      id: stuId,
      party_id: partyId,
      sn: 51,
      name: 'Replay Student',
      admission_date: '2026-06-01',
      monthly_fee: 1000,
    });
    await serverApi('POST', `/students/${stuId}/pause`, {
      id: newId(),
      from_month: '2026-06',
      reason: 'Trip',
    });
    await serverApi('POST', '/charges', {
      id: newId(),
      party_id: partyId,
      date: '2026-06-01',
      amount: 1000,
      category: 'tuition',
      month: '2026-06',
    });

    const txnId = newId();
    await serverApi('POST', '/txns', {
      id: txnId,
      date: '2026-06-05',
      direction: 'in',
      amount: 1000,
      category: 'tuition',
      method: 'cash',
      party_id: partyId,
    });

    let simulateSnTaken = true;
    const { db, engine } = createTestSync({
      fetchOverride: async (url, init, realFetch) => {
        if (simulateSnTaken && init.method === 'POST' && url === '/api/students') {
          simulateSnTaken = false;
          return Response.json({ error: 'sn_taken' }, { status: 409 });
        }
        return realFetch();
      },
    });

    await engine.syncNow(); // initial pull

    await db.outbox.bulkAdd([
      // 1. Same op twice -> server returns 200 idempotently
      {
        opId: 'r-1',
        method: 'POST',
        path: '/txns',
        body: {
          id: txnId,
          date: '2026-06-05',
          direction: 'in',
          amount: 1000,
          category: 'tuition',
          method: 'cash',
          party_id: partyId,
        },
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
      // 2. 404 on DELETE -> benign
      {
        opId: 'r-2',
        method: 'DELETE',
        path: `/txns/${newId()}`,
        body: null,
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
      // 3. 409 already_paused -> benign
      {
        opId: 'r-3',
        method: 'POST',
        path: `/students/${stuId}/pause`,
        body: { id: newId(), from_month: '2026-06', reason: 'Dup pause' },
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
      // 4. 409 duplicate_tuition_month -> benign
      {
        opId: 'r-4',
        method: 'POST',
        path: '/charges',
        body: {
          id: newId(),
          party_id: partyId,
          date: '2026-06-01',
          amount: 1000,
          category: 'tuition',
          month: '2026-06',
        },
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
      // 5. 409 sn_taken when student id already exists server-side -> benign
      {
        opId: 'r-5',
        method: 'POST',
        path: '/students',
        body: {
          id: stuId,
          party_id: partyId,
          sn: 51,
          name: 'Replay Student',
          admission_date: '2026-06-01',
        },
        status: 'pending',
        error: null,
        createdAt: Date.now(),
      },
    ]);

    await engine.syncNow();

    expect(await db.outbox.count()).toBe(0);
    const txnsRes = await serverApi('GET', '/txns');
    expect(txnsRes.json.items).toHaveLength(1);
  });

  it('marks failing ops as failed (including non-existing student sn_taken) and still pushes later ops', async () => {
    const existingStuId = newId();
    await serverApi('POST', '/students', {
      id: existingStuId,
      party_id: newId(),
      sn: 10,
      name: 'Existing SN 10',
      admission_date: '2026-06-01',
    });

    const { db, engine, getStatus } = createTestSync();
    const validTxnId = newId();

    const seq1 = await db.outbox.add({
      opId: 'f-1',
      method: 'POST',
      path: '/txns',
      body: {
        id: newId(),
        date: '2026-06-01',
        direction: 'in',
        amount: -50, // validation failure (400)
        category: 'other',
        method: 'cash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    const seq2 = await db.outbox.add({
      opId: 'f-2',
      method: 'POST',
      path: '/students',
      body: {
        id: newId(), // different student id -> 409 sn_taken is a real failure
        party_id: newId(),
        sn: 10,
        name: 'Conflicting SN',
        admission_date: '2026-06-01',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    const seq3 = await db.outbox.add({
      opId: 'f-3',
      method: 'POST',
      path: '/txns',
      body: {
        id: validTxnId,
        date: '2026-06-05',
        direction: 'in',
        amount: 750,
        category: 'other',
        method: 'bkash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    await engine.syncNow();

    const failed1 = await db.outbox.get(seq1);
    const failed2 = await db.outbox.get(seq2);
    const pushed3 = await db.outbox.get(seq3);

    expect(failed1).toMatchObject({ status: 'failed', error: { status: 400, code: 'validation' } });
    expect(failed2).toMatchObject({ status: 'failed', error: { status: 409, code: 'sn_taken' } });
    expect(pushed3).toBeUndefined();

    expect(await db.txn.get(validTxnId)).toMatchObject({ id: validTxnId, amount: 750 });
    expect(getStatus()).toMatchObject({ pending: 0, failed: 2, ready: true });
  });

  it('does not pull while pending ops remain on network failure or 401', async () => {
    const serverTxnId = newId();
    await serverApi('POST', '/txns', {
      id: serverTxnId,
      date: '2026-06-01',
      direction: 'in',
      amount: 400,
      category: 'other',
      method: 'cash',
    });

    let mode: 'network_error' | 'unauthorized' = 'network_error';
    const { db, engine, calls, getStatus } = createTestSync({
      fetchOverride: async (url, init, realFetch) => {
        if (init.method === 'POST' && url === '/api/txns') {
          if (mode === 'network_error') {
            throw new TypeError('Failed to fetch');
          }
          return Response.json({ error: 'unauthorized' }, { status: 401 });
        }
        return realFetch();
      },
    });

    const pendingId = newId();
    await db.outbox.add({
      opId: 'p-1',
      method: 'POST',
      path: '/txns',
      body: {
        id: pendingId,
        date: '2026-06-02',
        direction: 'in',
        amount: 100,
        category: 'other',
        method: 'cash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    await engine.syncNow();
    expect(await engine.pendingCount()).toBe(1);
    expect(calls.some((c) => c.url.startsWith('/api/sync/pull'))).toBe(false);
    expect(await db.txn.get(serverTxnId)).toBeUndefined();

    mode = 'unauthorized';
    await engine.syncNow();
    expect(getStatus().authRequired).toBe(true);
    expect(await engine.pendingCount()).toBe(1);
    expect(calls.some((c) => c.url.startsWith('/api/sync/pull'))).toBe(false);
  });

  it('supports retryOp and discardOp (discard triggers full redownload)', async () => {
    const serverStuId = newId();
    await serverApi('POST', '/students', {
      id: serverStuId,
      party_id: newId(),
      sn: 1,
      name: 'Server Student',
      admission_date: '2026-06-01',
    });

    let failOnce = true;
    const { db, engine, calls } = createTestSync({
      fetchOverride: async (url, init, realFetch) => {
        if (failOnce && init.method === 'POST' && url === '/api/txns') {
          failOnce = false;
          return Response.json({ error: 'internal_error' }, { status: 500 });
        }
        return realFetch();
      },
    });

    await engine.syncNow();
    const initialCursor = (await db.meta.get('cursor'))?.value;
    expect(initialCursor).toBeGreaterThan(0);

    // Enqueue an op that fails with 500, plus a broken op with optimistic row to discard
    const retryTxnId = newId();
    const retrySeq = await db.outbox.add({
      opId: 'retry-op',
      method: 'POST',
      path: '/txns',
      body: {
        id: retryTxnId,
        date: '2026-06-04',
        direction: 'in',
        amount: 300,
        category: 'other',
        method: 'cash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    const discardTxnId = newId();
    await db.txn.put({
      id: discardTxnId,
      date: '2026-06-04',
      direction: 'in',
      amount: 999,
      category: 'other',
      method: 'cash',
      party_id: null,
      sale_id: null,
      note: 'optimistic',
      _op: 'discard-op',
    });
    const discardSeq = await db.outbox.add({
      opId: 'discard-op',
      method: 'POST',
      path: '/txns',
      body: {
        id: discardTxnId,
        date: '2026-06-04',
        direction: 'in',
        amount: -1,
        category: 'other',
        method: 'cash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    await engine.syncNow();
    expect((await db.outbox.get(retrySeq))?.status).toBe('failed');
    expect((await db.outbox.get(discardSeq))?.status).toBe('failed');

    calls.length = 0;
    await engine.discardOp(discardSeq);
    expect(await db.outbox.get(discardSeq)).toBeUndefined();
    expect(calls).toContainEqual({ method: 'GET', url: '/api/sync/pull?since=0' });
    expect(await db.txn.get(discardTxnId)).toBeUndefined();
    expect(await db.student.get(serverStuId)).toBeDefined();

    await engine.retryOp(retrySeq);
    expect(await db.outbox.get(retrySeq)).toBeUndefined();
    expect(await db.txn.get(retryTxnId)).toMatchObject({ id: retryTxnId, amount: 300 });
  });

  it('uploads queued student photos and removes them from photoQueue', async () => {
    const stuId = newId();
    await serverApi('POST', '/students', {
      id: stuId,
      party_id: newId(),
      sn: 2,
      name: 'Photo Student',
      admission_date: '2026-06-01',
    });

    const { db, engine, uploadedPhotos } = createTestSync();
    await engine.syncNow();

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const blob = new Blob([pngBytes], { type: 'image/png' });
    await db.photoQueue.put({
      studentId: stuId,
      blob,
      type: 'image/png',
      at: Date.now(),
    });

    await engine.syncNow();

    expect(await db.photoQueue.count()).toBe(0);
    expect(uploadedPhotos).toEqual([stuId]);
    const localStu = await db.student.get(stuId);
    expect(localStu?.photo_key).toMatch(new RegExp(`^students/${stuId}-.*\\.png$`));
  });

  it('uploads queued files, drops 4xx rejects, keeps 5xx failures for retry', async () => {
    const stuId = newId();
    await serverApi('POST', '/students', {
      id: stuId,
      party_id: newId(),
      sn: 3,
      name: 'Doc Student',
      admission_date: '2026-06-01',
    });
    const docId = newId();
    const retryDocId = newId();
    await serverApi('POST', `/students/${stuId}/documents`, { id: docId, label: 'nid' });
    await serverApi('POST', `/students/${stuId}/documents`, { id: retryDocId, label: 'other' });

    const okPath = `/api/documents/${docId}/file`;
    const missingPath = `/api/documents/${newId()}/file`;
    const retryPath = `/api/documents/${retryDocId}/file`;
    const { db, engine, uploadedFiles } = createTestSync({
      fetchOverride: async (url, _init, realFetch) =>
        url === retryPath ? new Response('{}', { status: 503 }) : realFetch(),
    });
    await engine.syncNow();

    const pdf = new Blob([new TextEncoder().encode('%PDF-1.4 test')], { type: 'application/pdf' });
    const at = Date.now();
    await db.fileQueue.bulkPut([
      { path: okPath, blob: pdf, type: 'application/pdf', at },
      { path: missingPath, blob: pdf, type: 'application/pdf', at: at + 1 },
      { path: retryPath, blob: pdf, type: 'application/pdf', at: at + 2 },
    ]);

    await engine.syncNow();

    expect((await db.fileQueue.toArray()).map((e: { path: string }) => e.path)).toEqual([retryPath]);
    expect(uploadedFiles.sort()).toEqual([missingPath, okPath].sort());
    const localDoc = await db.student_document.get(docId);
    expect(localDoc?.file_key).toMatch(new RegExp(`^documents/${stuId}-.*\.pdf$`));
    expect(localDoc?.mime).toBe('application/pdf');
  });

  it('uses single-flight lock and rerun flag when syncNow is called during an active run', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let delayedOnce = false;

    const { db, engine } = createTestSync({
      fetchOverride: async (url, init, realFetch) => {
        if (!delayedOnce && init.method === 'POST' && url === '/api/txns') {
          delayedOnce = true;
          await firstGate;
        }
        return realFetch();
      },
    });

    const id1 = newId();
    const id2 = newId();
    await db.outbox.add({
      opId: 'sf-1',
      method: 'POST',
      path: '/txns',
      body: {
        id: id1,
        date: '2026-06-01',
        direction: 'in',
        amount: 100,
        category: 'other',
        method: 'cash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });

    const p1 = engine.syncNow();
    // Wait a microtask so op1 fetch is in-flight
    await new Promise((r) => setTimeout(r, 10));

    await db.outbox.add({
      opId: 'sf-2',
      method: 'POST',
      path: '/txns',
      body: {
        id: id2,
        date: '2026-06-02',
        direction: 'in',
        amount: 200,
        category: 'other',
        method: 'cash',
      },
      status: 'pending',
      error: null,
      createdAt: Date.now(),
    });
    const p2 = engine.syncNow();
    expect(p2).toBe(p1);

    releaseFirst();
    await p1;

    expect(await db.outbox.count()).toBe(0);
    expect(await db.txn.get(id1)).toMatchObject({ id: id1, amount: 100 });
    expect(await db.txn.get(id2)).toMatchObject({ id: id2, amount: 200 });
  });
});
