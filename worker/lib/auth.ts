import type { Context, MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { err } from './http';

export const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SLIDE_THRESHOLD_MS = 15 * 24 * 60 * 60 * 1000;
const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePbkdf2(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    HASH_BITS,
  );
  return new Uint8Array(bits);
}

/** Hash password with PBKDF2-SHA256 (100,000 iterations, 16-byte random salt). */
export async function hashPassword(
  pw: string,
): Promise<{ hash: string; salt: string; iterations: number }> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const derived = await derivePbkdf2(pw, saltBytes, PBKDF2_ITERATIONS);
  return {
    hash: toBase64(derived),
    salt: toBase64(saltBytes),
    iterations: PBKDF2_ITERATIONS,
  };
}

/** Constant-time verification of a password against stored PBKDF2 row. */
export async function verifyPassword(
  pw: string,
  row: { pass_hash: string; salt: string; iterations: number },
): Promise<boolean> {
  const saltBytes = fromBase64(row.salt);
  const expected = fromBase64(row.pass_hash);
  const derived = await derivePbkdf2(pw, saltBytes, row.iterations);
  return constantTimeEqual(derived, expected);
}

/** Compute lowercase hex SHA-256 digest of an input string. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  );
  return toHex(new Uint8Array(digest));
}

/** Create a 30-day session row and return the raw base64url cookie token. */
export async function createSession(
  db: D1Database,
  userId: number,
): Promise<{ token: string; expiresAt: number }> {
  const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256Hex(token);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  await db
    .prepare('INSERT INTO session (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(tokenHash, userId, expiresAt)
    .run();
  return { token, expiresAt };
}

export function setSessionCookie(c: Context, token: string, maxAge = SESSION_MAX_AGE_SEC) {
  setCookie(c, 'sid', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    maxAge,
  });
}

export function clearSessionCookie(c: Context) {
  setSessionCookie(c, '', 0);
}

export function getClientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') || 'local';
}

export async function isLoginThrottled(db: D1Database, ip: string): Promise<boolean> {
  const cutoff = Date.now() - ATTEMPT_WINDOW_MS;
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM login_attempt WHERE ip = ? AND at >= ?')
    .bind(ip, cutoff)
    .first<{ cnt: number }>();
  return (row?.cnt ?? 0) >= MAX_ATTEMPTS;
}

export async function recordFailedLogin(db: D1Database, ip: string): Promise<void> {
  await db
    .prepare('INSERT INTO login_attempt (id, ip, at) VALUES (?, ?, ?)')
    .bind(newId(), ip, Date.now())
    .run();
}

export async function clearLoginAttempts(db: D1Database, ip: string): Promise<void> {
  await db.prepare('DELETE FROM login_attempt WHERE ip = ?').bind(ip).run();
}

export async function pruneExpiredAuth(db: D1Database): Promise<void> {
  if (Math.random() > 0.05) return;
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM login_attempt WHERE at < ?').bind(now - ONE_DAY_MS),
    db.prepare('DELETE FROM session WHERE expires_at <= ?').bind(now),
  ]);
}

/**
 * Require application/json on mutating methods, except raw uploads:
 * PUT /api/students/:id/photo and /api/product-images/:id/file (image/*),
 * PUT /api/documents/:id/file (image/* or application/pdf).
 */
export const requireJsonForMutations: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (method === 'POST' || method === 'PUT' || method === 'DELETE' || method === 'PATCH') {
    const contentType = (c.req.header('Content-Type') || '').split(';')[0].trim().toLowerCase();
    const isImageUpload =
      method === 'PUT' &&
      (/^\/api\/students\/[^/]+\/photo$/.test(c.req.path) ||
        /^\/api\/product-images\/[^/]+\/file$/.test(c.req.path) ||
        // shortcut: legacy single-image route, removed by the product-gallery work.
        /^\/api\/products\/[^/]+\/image$/.test(c.req.path));
    const isDocumentUpload = method === 'PUT' && /^\/api\/documents\/[^/]+\/file$/.test(c.req.path);

    if (isImageUpload) {
      if (!contentType.startsWith('image/')) {
        return err(c, 415, 'unsupported_media_type');
      }
    } else if (isDocumentUpload) {
      if (!contentType.startsWith('image/') && contentType !== 'application/pdf') {
        return err(c, 415, 'unsupported_media_type');
      }
    } else if (contentType !== 'application/json') {
      return err(c, 415, 'unsupported_media_type');
    }
  }
  return next();
};

/** Require a valid sid session cookie, setting c.var.userId and sliding expiry when < 15d left. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, 'sid');
  if (!token) {
    return err(c, 401, 'unauthorized');
  }

  const tokenHash = await sha256Hex(token);
  const row = await c.env.DB
    .prepare(
      `SELECT s.user_id, s.expires_at, u.role
       FROM session s JOIN admin_user u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<{ user_id: number; expires_at: number; role: 'admin' | 'owner' }>();

  const now = Date.now();
  if (!row) {
    return err(c, 401, 'unauthorized');
  }
  if (row.expires_at <= now) {
    await c.env.DB.prepare('DELETE FROM session WHERE token_hash = ?').bind(tokenHash).run();
    return err(c, 401, 'unauthorized');
  }

  c.set('userId', row.user_id);
  c.set('role', row.role === 'owner' ? 'owner' : 'admin');
  c.set('sessionHash', tokenHash);

  if (row.expires_at - now < SLIDE_THRESHOLD_MS) {
    const newExpiry = now + SESSION_TTL_MS;
    await c.env.DB
      .prepare('UPDATE session SET expires_at = ? WHERE token_hash = ?')
      .bind(newExpiry, tokenHash)
      .run();
    setSessionCookie(c, token);
  }

  return next();
};

/** Owner-only routes (the developer's account). Must run after requireAuth. */
export const requireOwner: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.var.role !== 'owner') {
    return err(c, 403, 'forbidden');
  }
  return next();
};
