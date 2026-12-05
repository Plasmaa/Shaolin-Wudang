import { beforeAll, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

async function seedUser(username: string, password: string, role: 'admin' | 'owner') {
  const { hash, salt, iterations } = await hashPassword(password);
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations, role) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(username, hash, salt, iterations, role)
    .run();
  const row = await env.DB
    .prepare('SELECT id FROM admin_user WHERE username = ?')
    .bind(username)
    .first<{ id: number }>();
  return row!.id;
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
  const cookie = (res.headers.get('set-cookie') || '').split(';')[0];
  return { res, cookie };
}

describe('owner admin-users routes', () => {
  let ownerId = 0;
  let teacherId = 0;
  let ownerCookie = '';
  let teacherCookie = '';

  beforeAll(async () => {
    ownerId = await seedUser('dev-owner', 'owner-secret-1', 'owner');
    teacherId = await seedUser('teacher-admin', 'teacher-secret-1', 'admin');

    const ownerLogin = await login('dev-owner', 'owner-secret-1', '10.6.0.1');
    expect(ownerLogin.res.status).toBe(200);
    ownerCookie = ownerLogin.cookie;

    const teacherLogin = await login('teacher-admin', 'teacher-secret-1', '10.6.0.2');
    expect(teacherLogin.res.status).toBe(200);
    teacherCookie = teacherLogin.cookie;
  });

  it('rejects non-owner with 403 on both routes', async () => {
    const listRes = await SELF.fetch('https://example.com/api/admin-users', {
      headers: { Cookie: teacherCookie },
    });
    expect(listRes.status).toBe(403);
    expect(await listRes.json()).toEqual({ error: 'forbidden' });

    const resetRes = await SELF.fetch(`https://example.com/api/admin-users/${teacherId}/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: teacherCookie,
      },
      body: JSON.stringify({ next: 'newpassword123' }),
    });
    expect(resetRes.status).toBe(403);
    expect(await resetRes.json()).toEqual({ error: 'forbidden' });
  });

  it('lists users ordered by id without password hashes or salts', async () => {
    const res = await SELF.fetch('https://example.com/api/admin-users', {
      headers: { Cookie: ownerCookie },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(body.items.length).toBeGreaterThanOrEqual(2);

    const ownerItem = body.items.find((u) => u.id === ownerId);
    const teacherItem = body.items.find((u) => u.id === teacherId);
    expect(ownerItem).toMatchObject({ id: ownerId, username: 'dev-owner', role: 'owner' });
    expect(teacherItem).toMatchObject({ id: teacherId, username: 'teacher-admin', role: 'admin' });

    for (const item of body.items) {
      expect(Object.keys(item).sort()).toEqual(['created_at', 'id', 'role', 'username']);
      expect(item).not.toHaveProperty('pass_hash');
      expect(item).not.toHaveProperty('salt');
      expect(item).not.toHaveProperty('iterations');
    }
  });

  it('validates reset password body and returns 404 for unknown user id', async () => {
    const shortRes = await SELF.fetch(`https://example.com/api/admin-users/${teacherId}/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ next: 'short' }),
    });
    expect(shortRes.status).toBe(400);
    expect(await shortRes.json()).toMatchObject({ error: 'validation' });

    const missingBodyRes = await SELF.fetch(`https://example.com/api/admin-users/${teacherId}/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({}),
    });
    expect(missingBodyRes.status).toBe(400);
    expect(await missingBodyRes.json()).toMatchObject({ error: 'validation' });

    const notFoundRes = await SELF.fetch('https://example.com/api/admin-users/99999999/password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ next: 'validpassword1' }),
    });
    expect(notFoundRes.status).toBe(404);
    expect(await notFoundRes.json()).toEqual({ error: 'not_found' });

    const badIdRes = await SELF.fetch('https://example.com/api/admin-users/not-a-num/password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ next: 'validpassword1' }),
    });
    expect(badIdRes.status).toBe(404);
    expect(await badIdRes.json()).toEqual({ error: 'not_found' });
  });

  it('resets target user password, revokes their sessions, and keeps owner current session on self-reset', async () => {
    const targetSession = await login('teacher-admin', 'teacher-secret-1', '10.6.0.3');
    expect(targetSession.res.status).toBe(200);

    const resetRes = await SELF.fetch(`https://example.com/api/admin-users/${teacherId}/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ next: 'brand-new-pw-1' }),
    });
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toEqual({ ok: true });

    // Target's existing session is now invalid
    const meAfter = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: targetSession.cookie },
    });
    expect(meAfter.status).toBe(401);

    // Old password fails, new password succeeds
    const oldLogin = await login('teacher-admin', 'teacher-secret-1', '10.6.0.4');
    expect(oldLogin.res.status).toBe(401);

    const newLogin = await login('teacher-admin', 'brand-new-pw-1', '10.6.0.5');
    expect(newLogin.res.status).toBe(200);

    // Self-reset keeps owner's current session valid while invalidating a second owner session
    const secondOwnerSession = await login('dev-owner', 'owner-secret-1', '10.6.0.6');
    expect(secondOwnerSession.res.status).toBe(200);

    const selfReset = await SELF.fetch(`https://example.com/api/admin-users/${ownerId}/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ next: 'owner-secret-2' }),
    });
    expect(selfReset.status).toBe(200);

    const ownerMe1 = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: ownerCookie },
    });
    expect(ownerMe1.status).toBe(200);

    const ownerMe2 = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: secondOwnerSession.cookie },
    });
    expect(ownerMe2.status).toBe(401);
  });
});
