/**
 * Parity harness: the local (IndexedDB) handlers must answer exactly like the Worker API.
 * Usage:
 *   const s = await setupParity('parity-x');       // fresh admin + cookie
 *   await s.server('POST', '/students', {...});     // seed through the real API
 *   const l = await s.local();                      // replica from a full /sync/pull
 *   await s.expectSame(l, 'GET', '/students?status=all');
 */
import { SELF, env } from 'cloudflare:test';
import { expect } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { hashPassword } from '../../worker/lib/auth';
import { applyPull, createLocalApi, openDb } from '../../src/admin/offline/core.js';

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Sort object keys recursively so key order never causes a false mismatch. */
export function normalize(v: Json): Json {
  if (Array.isArray(v)) return v.map(normalize);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((k) => [k, normalize(v[k])]),
    );
  }
  return v;
}

export async function setupParity(username: string) {
  const password = 'parity-pass-123';
  const { hash, salt, iterations } = await hashPassword(password);
  await env.DB.prepare(
    'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
  )
    .bind(username, hash, salt, iterations)
    .run();
  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.9.${Math.random()}` },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];

  async function server(method: string, path: string, body?: Json) {
    const r = await SELF.fetch(`https://example.com/api${path}`, {
      method,
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: r.status, json };
  }

  /** Fresh replica loaded from a full pull. */
  async function local() {
    const db = openDb({ name: `parity-${crypto.randomUUID()}`, indexedDB: new IDBFactory(), IDBKeyRange });
    const pull = await server('GET', '/sync/pull?since=0');
    expect(pull.status).toBe(200);
    await applyPull(db, pull.json);
    return createLocalApi({ db });
  }

  /** Call the same request on server and replica; responses must be deep-equal. */
  async function expectSame(l: ReturnType<typeof createLocalApi>, method: string, path: string, body?: Json) {
    const s = await server(method, path, body);
    let localStatus = 200;
    let localJson: Json;
    try {
      const r = await l.handle(method, path, body);
      expect(r.matched, `no local handler for ${method} ${path}`).toBe(true);
      localJson = r.data;
    } catch (e: Json) {
      localStatus = e.status ?? 500;
      localJson = { error: e.code ?? String(e) };
    }
    expect(localStatus, `${method} ${path} status`).toBe(s.status);
    if (s.status >= 400) {
      expect(localJson.error, `${method} ${path} error code`).toBe(s.json.error);
    } else {
      expect(normalize(localJson), `${method} ${path} body`).toEqual(normalize(s.json));
    }
    return s.json;
  }

  return { cookie, server, local, expectSame };
}
