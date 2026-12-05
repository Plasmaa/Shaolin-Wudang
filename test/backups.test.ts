import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { hashPassword } from '../worker/lib/auth';

async function seedUser(username: string, password: string, role: 'admin' | 'owner') {
  const { hash, salt, iterations } = await hashPassword(password);
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations, role) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(username, hash, salt, iterations, role)
    .run();
}

async function login(username: string, password: string, ip: string) {
  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
    },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(200);
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

async function gunzipJson(bytes: ArrayBuffer) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const text = await new Response(stream).text();
  return JSON.parse(text) as {
    version: number;
    created_at: string;
    tables: Record<string, Array<Record<string, unknown>>>;
  };
}

async function clearBackups() {
  let cursor: string | undefined;
  do {
    const page = await env.PHOTOS.list({ prefix: 'backups/', cursor });
    if (page.objects.length > 0) {
      await Promise.all(page.objects.map((o) => env.PHOTOS.delete(o.key)));
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

describe('owner backups routes', () => {
  let ownerCookie = '';
  let adminCookie = '';

  beforeAll(async () => {
    await seedUser('backup-owner', 'owner-secret-1', 'owner');
    await seedUser('backup-admin', 'admin-secret-1', 'admin');
    ownerCookie = await login('backup-owner', 'owner-secret-1', '10.7.0.1');
    adminCookie = await login('backup-admin', 'admin-secret-1', '10.7.0.2');
  });

  beforeEach(async () => {
    await clearBackups();
  });

  it('rejects non-owner with 403 on list, create, and download', async () => {
    const listRes = await SELF.fetch('https://example.com/api/backups', {
      headers: { Cookie: adminCookie },
    });
    expect(listRes.status).toBe(403);
    expect(await listRes.json()).toEqual({ error: 'forbidden' });

    const createRes = await SELF.fetch('https://example.com/api/backups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({}),
    });
    expect(createRes.status).toBe(403);
    expect(await createRes.json()).toEqual({ error: 'forbidden' });

    const dlRes = await SELF.fetch('https://example.com/api/backups/2026-01-01.json.gz', {
      headers: { Cookie: adminCookie },
    });
    expect(dlRes.status).toBe(403);
    expect(await dlRes.json()).toEqual({ error: 'forbidden' });
  });

  it('creates non-overwriting gzipped backups, lists newest first, downloads bytes, and rejects bad names', async () => {
    // Seed a student row so student table has content in backup
    const studentId = newId();
    await env.DB
      .prepare('INSERT INTO student (id, sn, name, admission_date) VALUES (?, ?, ?, ?)')
      .bind(studentId, 9001, 'Backup Student', '2026-05-01')
      .run();

    // First POST creates backups/<date>.json.gz
    const post1 = await SELF.fetch('https://example.com/api/backups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({}),
    });
    expect(post1.status).toBe(201);
    const body1 = (await post1.json()) as {
      backup: { name: string; size: number; rows: number };
    };
    expect(body1.backup.name).toMatch(/^\d{4}-\d{2}-\d{2}\.json\.gz$/);
    expect(body1.backup.size).toBeGreaterThan(0);
    expect(body1.backup.rows).toBeGreaterThan(0);

    const obj1 = await env.PHOTOS.get(`backups/${body1.backup.name}`);
    expect(obj1).not.toBeNull();
    const rawBytes1 = await obj1!.arrayBuffer();
    const parsed1 = await gunzipJson(rawBytes1);
    expect(parsed1.version).toBe(1);
    expect(typeof parsed1.created_at).toBe('string');
    expect(Array.isArray(parsed1.tables.student)).toBe(true);
    expect(parsed1.tables.student.some((r) => r.name === 'Backup Student')).toBe(true);
    expect(Array.isArray(parsed1.tables.setting)).toBe(true);
    expect(parsed1.tables.setting.length).toBeGreaterThan(0);
    expect(parsed1.tables).not.toHaveProperty('session');
    expect(parsed1.tables).not.toHaveProperty('login_attempt');
    expect(parsed1.tables).not.toHaveProperty('order_attempt');
    expect(parsed1.tables).not.toHaveProperty('change_log');
    expect(parsed1.tables).not.toHaveProperty('d1_migrations');

    // Second POST on the same day creates a different key and does not overwrite the first
    const post2 = await SELF.fetch('https://example.com/api/backups', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
      body: JSON.stringify({}),
    });
    expect(post2.status).toBe(201);
    const body2 = (await post2.json()) as {
      backup: { name: string; size: number; rows: number };
    };
    expect(body2.backup.name).not.toBe(body1.backup.name);
    expect(body2.backup.name).toMatch(/^[0-9-]+\.json\.gz$/);

    const listRes = await SELF.fetch('https://example.com/api/backups', {
      headers: { Cookie: ownerCookie },
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      items: Array<{ name: string; size: number; uploaded: string }>;
    };
    expect(listBody.items.map((i) => i.name)).toEqual([body2.backup.name, body1.backup.name]);

    // Download returns exact bytes with attachment disposition
    const dlRes = await SELF.fetch(`https://example.com/api/backups/${body1.backup.name}`, {
      headers: { Cookie: ownerCookie },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('Content-Disposition')).toBe(
      `attachment; filename="${body1.backup.name}"`,
    );
    expect(dlRes.headers.get('Content-Type')).toBe('application/gzip');
    const dlBytes = new Uint8Array(await dlRes.arrayBuffer());
    expect(Array.from(dlBytes)).toEqual(Array.from(new Uint8Array(rawBytes1)));

    // Bad names and missing backups -> 404
    for (const bad of ['bad.txt', '2026-01-01.sql', 'foo..json.gz', '2099-01-01.json.gz']) {
      const badRes = await SELF.fetch(`https://example.com/api/backups/${bad}`, {
        headers: { Cookie: ownerCookie },
      });
      expect(badRes.status).toBe(404);
      expect(await badRes.json()).toEqual({ error: 'not_found' });
    }
  });
});
