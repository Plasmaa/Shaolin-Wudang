import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import type { AppEnv } from '../env';
import {
  clearLoginAttempts,
  clearSessionCookie,
  createSession,
  getClientIp,
  hashPassword,
  isLoginThrottled,
  pruneExpiredAuth,
  recordFailedLogin,
  setSessionCookie,
  sha256Hex,
  verifyPassword,
} from '../lib/auth';
import { err, parse } from '../lib/http';

const loginSchema = z.object({
  username: z.string().trim().min(1),
  password: z.string().min(1),
});

const passwordSchema = z.object({
  current: z.string().min(1),
  next: z.string().min(8),
});

const r = new Hono<AppEnv>();

r.post('/auth/login', async (c) => {
  const body = parse(loginSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;
  const ip = getClientIp(c);

  if (await isLoginThrottled(db, ip)) {
    return err(c, 429, 'too_many_attempts');
  }

  const user = await db
    .prepare('SELECT id, username, role, pass_hash, salt, iterations FROM admin_user WHERE username = ?')
    .bind(body.username)
    .first<{
      id: number;
      username: string;
      role: string;
      pass_hash: string;
      salt: string;
      iterations: number;
    }>();

  if (!user || !(await verifyPassword(body.password, user))) {
    await recordFailedLogin(db, ip);
    return err(c, 401, 'invalid_credentials');
  }

  await clearLoginAttempts(db, ip);
  const { token } = await createSession(db, user.id);
  setSessionCookie(c, token);
  await pruneExpiredAuth(db);

  const role = user.role === 'owner' ? 'owner' : 'admin';
  return c.json({ user: { id: user.id, username: user.username, role } });
});

r.post('/auth/logout', async (c) => {
  const token = getCookie(c, 'sid');
  if (token) {
    const tokenHash = await sha256Hex(token);
    await c.env.DB.prepare('DELETE FROM session WHERE token_hash = ?').bind(tokenHash).run();
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

r.get('/auth/me', async (c) => {
  const user = await c.env.DB
    .prepare('SELECT id, username, role FROM admin_user WHERE id = ?')
    .bind(c.var.userId)
    .first<{ id: number; username: string; role: string }>();
  if (!user) {
    return err(c, 401, 'unauthorized');
  }
  return c.json({
    user: {
      id: user.id,
      username: user.username,
      role: user.role === 'owner' ? 'owner' : 'admin',
    },
  });
});

r.post('/auth/password', async (c) => {
  const body = parse(passwordSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;
  const user = await db
    .prepare('SELECT id, pass_hash, salt, iterations FROM admin_user WHERE id = ?')
    .bind(c.var.userId)
    .first<{ id: number; pass_hash: string; salt: string; iterations: number }>();

  if (!user) {
    return err(c, 401, 'unauthorized');
  }
  if (!(await verifyPassword(body.current, user))) {
    return err(c, 400, 'wrong_password');
  }

  const nextHash = await hashPassword(body.next);
  await db.batch([
    db
      .prepare('UPDATE admin_user SET pass_hash = ?, salt = ?, iterations = ? WHERE id = ?')
      .bind(nextHash.hash, nextHash.salt, nextHash.iterations, user.id),
    db
      .prepare('DELETE FROM session WHERE user_id = ? AND token_hash != ?')
      .bind(user.id, c.var.sessionHash),
  ]);

  return c.json({ ok: true });
});

export default r;
