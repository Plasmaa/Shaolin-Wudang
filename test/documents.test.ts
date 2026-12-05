import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { hashPassword } from '../worker/lib/auth';

let cookie = '';

async function loginAsAdmin() {
  const { hash, salt, iterations } = await hashPassword('dragonfist88');
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
    )
    .bind('sifu-documents', hash, salt, iterations)
    .run();

  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '10.2.0.1',
    },
    body: JSON.stringify({ username: 'sifu-documents', password: 'dragonfist88' }),
  });
  expect(res.status).toBe(200);
  const setCookie = res.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0];
}

function apiFetch(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', cookie);
  const method = (init.method || 'GET').toUpperCase();
  if (
    (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

async function createStudent(name = 'Doc Student') {
  const res = await apiFetch('/students', {
    method: 'POST',
    body: JSON.stringify({
      id: newId(),
      party_id: newId(),
      name,
      admission_date: '2026-05-01',
    }),
  });
  expect(res.status).toBe(200);
  const { student } = (await res.json()) as { student: { id: number } };
  return student;
}

describe('student documents', () => {
  beforeAll(async () => {
    await loginAsAdmin();
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM student_document'),
      env.DB.prepare('DELETE FROM attendance'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM belt_promotion'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
    ]);
  });

  it('creates documents idempotently, lists newest first, and validates student/label', async () => {
    const missingList = await apiFetch('/students/999999999/documents');
    expect(missingList.status).toBe(404);
    expect(await missingList.json()).toEqual({ error: 'not_found' });

    const student = await createStudent('Nadia');

    const doc1Id = newId();
    const c1 = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: doc1Id, label: 'nid' }),
    });
    expect(c1.status).toBe(201);
    const b1 = (await c1.json()) as {
      document: {
        id: number;
        student_id: number;
        label: string | null;
        mime: string | null;
        size: number | null;
        created_at: string;
        file_url: string | null;
      };
    };
    expect(b1.document).toMatchObject({
      id: doc1Id,
      student_id: student.id,
      label: 'nid',
      mime: null,
      size: null,
      file_url: null,
    });
    expect(typeof b1.document.created_at).toBe('string');

    // Idempotent replay -> 200 with exact same shape, no duplicate row
    const replay = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: doc1Id, label: 'other' }),
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(b1);

    const doc2Id = newId();
    const c2 = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: doc2Id, label: 'birth_certificate' }),
    });
    expect(c2.status).toBe(201);

    const listRes = await apiFetch(`/students/${student.id}/documents`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<{ id: number; label: string | null }> };
    expect(listBody.items.map((d) => d.id)).toEqual([doc2Id, doc1Id]);

    // Label > 60 chars -> 400 validation
    const tooLong = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ label: 'x'.repeat(61) }),
    });
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json() as { error: string }).error).toBe('validation');
  });

  it('uploads png & pdf to R2, sets headers, keeps replaced objects, validates limits/types, and deletes', async () => {
    const student = await createStudent('Tariq');

    const createImg = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: newId(), label: 'nid' }),
    });
    const { document: imgDoc } = (await createImg.json()) as { document: { id: number } };

    // Upload PNG -> 200 and file_url
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const upPng = await apiFetch(`/documents/${imgDoc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    });
    expect(upPng.status).toBe(200);
    const upPngBody = (await upPng.json()) as {
      document: {
        id: number;
        mime: string;
        size: number;
        file_url: string;
      };
    };
    expect(upPngBody.document.mime).toBe('image/png');
    expect(upPngBody.document.size).toBe(pngBytes.byteLength);
    expect(upPngBody.document.file_url).toMatch(
      new RegExp(`^/api/documents/file/documents/${student.id}-.+\\.png$`),
    );
    const key1 = upPngBody.document.file_url.replace('/api/documents/file/', '');

    // GET file headers
    const getPng = await SELF.fetch(`https://example.com${upPngBody.document.file_url}`, {
      headers: { Cookie: cookie },
    });
    expect(getPng.status).toBe(200);
    expect(getPng.headers.get('content-type')).toBe('image/png');
    expect(getPng.headers.get('cache-control')).toBe('private, no-store');
    expect(getPng.headers.get('x-content-type-options')).toBe('nosniff');
    expect(getPng.headers.get('content-disposition')).toBe('inline');
    expect(new Uint8Array(await getPng.arrayBuffer())).toEqual(pngBytes);

    // Replace with WebP -> old R2 object is kept (never delete R2 objects)
    const webpBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 7, 8, 9]);
    const upWebp = await apiFetch(`/documents/${imgDoc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: webpBytes,
    });
    expect(upWebp.status).toBe(200);
    const upWebpBody = (await upWebp.json()) as { document: { file_url: string; mime: string } };
    expect(upWebpBody.document.mime).toBe('image/webp');
    expect(upWebpBody.document.file_url).not.toBe(upPngBody.document.file_url);
    expect(await env.PHOTOS.get(key1)).not.toBeNull();
    const key2 = upWebpBody.document.file_url.replace('/api/documents/file/', '');

    // Upload PDF -> 200 and file_url
    const createPdf = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: newId(), label: 'birth_certificate' }),
    });
    const { document: pdfDoc } = (await createPdf.json()) as { document: { id: number } };
    const pdfBytes = new TextEncoder().encode('%PDF-1.4\n%test\n');
    const upPdf = await apiFetch(`/documents/${pdfDoc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: pdfBytes,
    });
    expect(upPdf.status).toBe(200);
    const upPdfBody = (await upPdf.json()) as { document: { file_url: string; mime: string; size: number } };
    expect(upPdfBody.document.mime).toBe('application/pdf');
    expect(upPdfBody.document.size).toBe(pdfBytes.byteLength);
    expect(upPdfBody.document.file_url).toMatch(/\.pdf$/);

    const getPdf = await SELF.fetch(`https://example.com${upPdfBody.document.file_url}`, {
      headers: { Cookie: cookie },
    });
    expect(getPdf.status).toBe(200);
    expect(getPdf.headers.get('content-type')).toBe('application/pdf');
    expect(getPdf.headers.get('cache-control')).toBe('private, no-store');
    expect(getPdf.headers.get('x-content-type-options')).toBe('nosniff');
    expect(getPdf.headers.get('content-disposition')).toBe('inline');

    // Unsupported type image/gif -> 415
    const badType = await apiFetch(`/documents/${imgDoc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/gif' },
      body: pngBytes,
    });
    expect(badType.status).toBe(415);
    expect(await badType.json()).toEqual({ error: 'unsupported_media_type' });

    // Empty body -> 400 validation
    const emptyRes = await apiFetch(`/documents/${imgDoc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array(0),
    });
    expect(emptyRes.status).toBe(400);
    expect(await emptyRes.json()).toEqual({ error: 'validation' });

    // > 5 MB -> 400 file_too_large
    const oversized = new Uint8Array(5 * 1024 * 1024 + 1);
    const tooBig = await apiFetch(`/documents/${imgDoc.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body: oversized,
    });
    expect(tooBig.status).toBe(400);
    expect(await tooBig.json()).toEqual({ error: 'file_too_large' });

    // Non-documents/ key -> 404
    await env.PHOTOS.put('students/secret.png', pngBytes, {
      httpMetadata: { contentType: 'image/png' },
    });
    const wrongPrefix = await apiFetch('/documents/file/students/secret.png');
    expect(wrongPrefix.status).toBe(404);

    // DELETE removes row but keeps R2 object (recycle bin)
    const delDoc = await apiFetch(`/documents/${imgDoc.id}`, { method: 'DELETE' });
    expect(delDoc.status).toBe(200);
    expect(await delDoc.json()).toEqual({ ok: true });
    expect(await env.PHOTOS.get(key2)).not.toBeNull();
    const rowAfterDel = await env.DB
      .prepare('SELECT id FROM student_document WHERE id = ?')
      .bind(imgDoc.id)
      .first();
    expect(rowAfterDel).toBeNull();

    const delAgain = await apiFetch(`/documents/${imgDoc.id}`, { method: 'DELETE' });
    expect(delAgain.status).toBe(404);
  });

  it('deleting a student removes its document rows and R2 objects', async () => {
    const student = await createStudent('Temp Doc Student');
    const docId = newId();
    const createRes = await apiFetch(`/students/${student.id}/documents`, {
      method: 'POST',
      body: JSON.stringify({ id: docId, label: 'other' }),
    });
    expect(createRes.status).toBe(201);

    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
    const upRes = await apiFetch(`/documents/${docId}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: bytes,
    });
    expect(upRes.status).toBe(200);
    const { document } = (await upRes.json()) as { document: { file_url: string } };
    const r2Key = document.file_url.replace('/api/documents/file/', '');
    expect(await env.PHOTOS.get(r2Key)).not.toBeNull();

    const delStudent = await apiFetch(`/students/${student.id}`, { method: 'DELETE' });
    expect(delStudent.status).toBe(200);

    const remainingDocs = await env.DB
      .prepare('SELECT id FROM student_document WHERE student_id = ?')
      .bind(student.id)
      .all();
    expect(remainingDocs.results).toHaveLength(0);
    expect(await env.PHOTOS.get(r2Key)).not.toBeNull();
  });
});
