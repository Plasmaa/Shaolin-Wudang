import { z } from 'zod';
import { ApiError } from '../errors.js';
import { clientIdSchema, idParamSchema, nowSqlUtc, parseZod } from './_common.js';

const optionalLabel = z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
  z.string().trim().max(60).nullable().optional(),
);

const createDocumentSchema = z.object({
  id: clientIdSchema.optional(),
  label: optionalLabel,
});

function formatDocument(row) {
  return {
    id: row.id,
    student_id: row.student_id,
    label: row.label ?? null,
    mime: row.mime ?? null,
    size: row.size ?? null,
    created_at: row.created_at,
    file_url: row.file_key ? `/api/documents/file/${row.file_key}` : null,
  };
}

async function listDocuments({ params, db }) {
  const studentId = parseZod(idParamSchema, params.id);
  const student = await db.student.get(studentId);
  if (!student) {
    throw new ApiError(404, 'not_found');
  }

  const rows = await db.student_document.where('student_id').equals(studentId).toArray();
  rows.sort((a, b) => b.id - a.id);
  return { items: rows.map(formatDocument) };
}

async function createDocument({ params, body: rawBody, db, ctx }) {
  const studentId = parseZod(idParamSchema, params.id);
  const body = parseZod(createDocumentSchema, rawBody);

  return db.transaction(
    'rw',
    [db.student, db.student_document, db.outbox],
    async () => {
      if (body.id !== undefined) {
        const existing = await db.student_document.get(body.id);
        if (existing) {
          return { document: formatDocument(existing) };
        }
      }

      const student = await db.student.get(studentId);
      if (!student) {
        throw new ApiError(404, 'not_found');
      }

      const docId = body.id ?? ctx.newId();
      const label = body.label ?? null;
      const row = {
        id: docId,
        student_id: studentId,
        label,
        file_key: null,
        mime: null,
        size: null,
        created_at: nowSqlUtc(),
        _op: ctx.opId,
      };

      await db.student_document.add(row);
      await ctx.enqueue('POST', `/students/${studentId}/documents`, { id: docId, label });

      return { document: formatDocument(row) };
    },
  );
}

async function deleteDocument({ params, db, ctx }) {
  const id = parseZod(idParamSchema, params.id);

  return db.transaction('rw', [db.student_document, db.outbox], async () => {
    const existing = await db.student_document.get(id);
    if (!existing) {
      throw new ApiError(404, 'not_found');
    }

    await db.student_document.delete(id);
    await ctx.enqueue('DELETE', `/documents/${id}`, null);
    return { ok: true };
  });
}

export default [
  ['GET', '/students/:id/documents', listDocuments],
  ['POST', '/students/:id/documents', createDocument],
  ['DELETE', '/documents/:id', deleteDocument],
];
