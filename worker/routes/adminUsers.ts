import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { hashPassword, requireOwner } from '../lib/auth';
import { err, parse } from '../lib/http';

const resetPasswordSchema = z.object({
  next: z.string().min(8),
});

interface AdminUserRow {
  id: number;
  username: string;
  role: string;
  created_at: string;
}

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const r = new Hono<AppEnv>();

r.get('/admin-users', requireOwner, async (c) => {
  const { results } = await c.env.DB
    .prepare('SELECT id, username, role, created_at FROM admin_user ORDER BY id ASC')
    .all<AdminUserRow>();

  return c.json({
    items: results.map((u) => ({
      id: u.id,
      username: u.username,
      role: u.role === 'owner' ? 'owner' : 'admin',
      created_at: u.created_at,
    })),
  });
});

r.post('/admin-users/:id/password', requireOwner, async (c) => {
  const targetId = parseId(c.req.param('id'));
  if (!targetId) {
    return err(c, 404, 'not_found');
  }

  const body = parse(resetPasswordSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const existing = await db
    .prepare('SELECT id FROM admin_user WHERE id = ?')
    .bind(targetId)
    .first<{ id: number }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const nextHash = await hashPassword(body.next);
  const deleteSessions =
    targetId === c.var.userId
      ? db
          .prepare('DELETE FROM session WHERE user_id = ? AND token_hash != ?')
          .bind(targetId, c.var.sessionHash)
      : db.prepare('DELETE FROM session WHERE user_id = ?').bind(targetId);

  await db.batch([
    db
      .prepare('UPDATE admin_user SET pass_hash = ?, salt = ?, iterations = ? WHERE id = ?')
      .bind(nextHash.hash, nextHash.salt, nextHash.iterations, targetId),
    deleteSessions,
  ]);

  return c.json({ ok: true });
});

export default r;
