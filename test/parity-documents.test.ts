import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { normalize, setupParity } from './helpers/parity';

let s: Awaited<ReturnType<typeof setupParity>>;

async function clearData() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM student_document'),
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
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('parity: student documents', () => {
  beforeAll(async () => {
    s = await setupParity('parity-documents-admin');
  });

  beforeEach(async () => {
    await clearData();
  });

  it('lists, creates (with idempotent replay), and deletes documents identically', async () => {
    const stuId = newId();
    await s.server('POST', '/students', {
      id: stuId,
      party_id: newId(),
      name: 'Document Student',
      admission_date: '2026-05-01',
    });

    const l = await s.local();

    // Empty list + missing/invalid student
    await s.expectSame(l, 'GET', `/students/${stuId}/documents`);
    await s.expectSame(l, 'GET', '/students/999999999/documents');
    await s.expectSame(l, 'GET', '/students/bad-id/documents');

    // File upload and file download routes are network-only (no local handler)
    expect((await l.handle('PUT', '/documents/1/file', {})).matched).toBe(false);
    expect((await l.handle('GET', '/documents/file/documents/1-abc.png')).matched).toBe(false);

    // Validation + missing student on create
    await s.expectSame(l, 'POST', '/students/999999999/documents', { label: 'nid' });
    await s.expectSame(l, 'POST', `/students/${stuId}/documents`, { label: 'x'.repeat(61) });

    // Create two documents: worker returns 201 on initial create while local handler returns data
    // directly (parity.ts expectSame expects 200 on non-throwing local handlers).
    const doc1Body = { id: newId(), label: 'nid' };
    const doc2Body = { id: newId(), label: 'birth_certificate' };

    for (const body of [doc1Body, doc2Body]) {
      const srvRes = await s.server('POST', `/students/${stuId}/documents`, body);
      expect(srvRes.status).toBe(201);
      const locRes = await l.handle('POST', `/students/${stuId}/documents`, body);
      expect(locRes.matched).toBe(true);

      const { created_at: srvCreatedAt, ...srvRest } = srvRes.json.document;
      const { created_at: locCreatedAt, ...locRest } = locRes.data.document;
      expect(typeof srvCreatedAt).toBe('string');
      expect(typeof locCreatedAt).toBe('string');
      expect(normalize(locRest)).toEqual(normalize(srvRest));
    }

    // Verify outbox + _op tagging on local replica
    const outbox = await l.db.outbox.toArray();
    expect(outbox).toHaveLength(2);
    expect(outbox[0].method).toBe('POST');
    expect(outbox[0].path).toBe(`/students/${stuId}/documents`);
    const localDoc1 = await l.db.student_document.get(doc1Body.id);
    expect(localDoc1._op).toBe(outbox[0].opId);

    // Pre-pull list order and fields match (strip created_at in case a UTC second rolled over)
    const prePullSrv = await s.server('GET', `/students/${stuId}/documents`);
    const prePullLoc = await l.handle('GET', `/students/${stuId}/documents`);
    expect(prePullSrv.status).toBe(200);
    expect(prePullLoc.matched).toBe(true);
    const stripCreatedAt = (res: { items: Array<Record<string, unknown>> }) =>
      res.items.map(({ created_at: _c, ...rest }) => normalize(rest));
    expect(stripCreatedAt(prePullLoc.data)).toEqual(stripCreatedAt(prePullSrv.json));

    // Pulled replica has identical created_at, idempotent 200 replay, list, and delete parity
    const pulled = await s.local();
    await s.expectSame(pulled, 'GET', `/students/${stuId}/documents`);
    await s.expectSame(pulled, 'POST', `/students/${stuId}/documents`, doc1Body);

    // Delete doc1, repeat 404, verify list
    await s.expectSame(pulled, 'DELETE', `/documents/${doc1Body.id}`);
    await s.expectSame(pulled, 'DELETE', `/documents/${doc1Body.id}`);
    await s.expectSame(pulled, 'GET', `/students/${stuId}/documents`);

    // Delete student cascades remaining student_document rows locally as well as on server
    await s.expectSame(pulled, 'DELETE', `/students/${stuId}`);
    expect(await pulled.db.student_document.where('student_id').equals(stuId).count()).toBe(0);
  });
});
