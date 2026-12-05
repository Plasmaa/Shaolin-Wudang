import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { clientIdSchema, err, parse } from '../lib/http';
import { buildTrashPayload, trashStatement } from '../lib/trash';

const MAX_DOCUMENT_BYTES = 5 * 1024 * 1024;
const DOC_MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

const idParamSchema = z.coerce.number().int().positive();

const optionalLabel = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().max(60).nullable().optional(),
);

const createDocumentSchema = z.object({
  id: clientIdSchema.optional(),
  label: optionalLabel,
});

interface DocumentRow {
  id: number;
  student_id: number;
  label: string | null;
  file_key: string | null;
  mime: string | null;
  size: number | null;
  created_at: string;
}

function formatDocument(row: DocumentRow) {
  return {
    id: row.id,
    student_id: row.student_id,
    label: row.label,
    mime: row.mime,
    size: row.size,
    created_at: row.created_at,
    file_url: row.file_key ? `/api/documents/file/${row.file_key}` : null,
  };
}

async function getDocumentById(db: D1Database, id: number) {
  const row = await db
    .prepare(
      'SELECT id, student_id, label, file_key, mime, size, created_at FROM student_document WHERE id = ?',
    )
    .bind(id)
    .first<DocumentRow>();
  return row ? formatDocument(row) : null;
}

const r = new Hono<AppEnv>();

r.get('/students/:id/documents', async (c) => {
  const studentId = parse(idParamSchema, c.req.param('id'));
  const db = c.env.DB;

  const student = await db
    .prepare('SELECT id FROM student WHERE id = ?')
    .bind(studentId)
    .first<{ id: number }>();
  if (!student) {
    return err(c, 404, 'not_found');
  }

  const { results } = await db
    .prepare(
      `SELECT id, student_id, label, file_key, mime, size, created_at
       FROM student_document
       WHERE student_id = ?
       ORDER BY id DESC`,
    )
    .bind(studentId)
    .all<DocumentRow>();

  return c.json({ items: results.map(formatDocument) });
});

r.post('/students/:id/documents', async (c) => {
  const studentId = parse(idParamSchema, c.req.param('id'));
  const body = parse(createDocumentSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  if (body.id !== undefined) {
    const existing = await getDocumentById(db, body.id);
    if (existing) {
      return c.json({ document: existing }, 200);
    }
  }

  const student = await db
    .prepare('SELECT id FROM student WHERE id = ?')
    .bind(studentId)
    .first<{ id: number }>();
  if (!student) {
    return err(c, 404, 'not_found');
  }

  const docId = body.id ?? newId();
  const label = body.label ?? null;

  await db
    .prepare('INSERT INTO student_document (id, student_id, label) VALUES (?, ?, ?)')
    .bind(docId, studentId, label)
    .run();

  const document = await getDocumentById(db, docId);
  return c.json({ document }, 201);
});

r.put('/documents/:id/file', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const contentType = (c.req.header('Content-Type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = DOC_MIME_TO_EXT[contentType];
  if (!ext) {
    return err(c, 415, 'unsupported_media_type');
  }

  const existing = await c.env.DB
    .prepare('SELECT id, student_id, file_key FROM student_document WHERE id = ?')
    .bind(id)
    .first<{ id: number; student_id: number; file_key: string | null }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0) {
    return err(c, 400, 'validation');
  }
  if (buf.byteLength > MAX_DOCUMENT_BYTES) {
    return err(c, 400, 'file_too_large');
  }

  const key = `documents/${existing.student_id}-${crypto.randomUUID()}.${ext}`;
  await c.env.PHOTOS.put(key, buf, {
    httpMetadata: { contentType },
  });
  await c.env.DB
    .prepare('UPDATE student_document SET file_key = ?, mime = ?, size = ? WHERE id = ?')
    .bind(key, contentType, buf.byteLength, id)
    .run();

  // Data-safety rule: R2 objects are never deleted; a replaced file stays in the bucket.

  const document = await getDocumentById(c.env.DB, id);
  return c.json({ document });
});

r.delete('/documents/:id', async (c) => {
  const id = parse(idParamSchema, c.req.param('id'));
  const existing = await c.env.DB
    .prepare('SELECT * FROM student_document WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; student_id: number; label: string | null }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const student = await c.env.DB
    .prepare('SELECT name FROM student WHERE id = ?')
    .bind(existing.student_id)
    .first<{ name: string }>();

  const label = `Document${existing.label ? ` (${existing.label})` : ''}${student ? ` - ${student.name}` : ''}`;

  await c.env.DB.batch([
    trashStatement(c.env.DB, {
      kind: 'document',
      label,
      payload: buildTrashPayload({ student_document: [existing] }),
    }),
    c.env.DB.prepare('DELETE FROM student_document WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

r.get('/documents/file/:key{.+}', async (c) => {
  const key = c.req.param('key');
  if (!key.startsWith('documents/')) {
    return err(c, 404, 'not_found');
  }
  const obj = await c.env.PHOTOS.get(key);
  if (!obj) {
    return err(c, 404, 'not_found');
  }
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
    },
  });
});

export default r;
