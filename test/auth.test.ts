import { beforeAll, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

async function seedUser(username: string, password: string, role: 'admin' | 'owner' = 'admin') {
  const { hash, salt, iterations } = await hashPassword(password);
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations, role) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(username, hash, salt, iterations, role)
    .run();
}

async function login(username: string, password: string, ip = '10.0.0.1') {
  const res = await SELF.fetch('https://example.com/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': ip,
    },
    body: JSON.stringify({ username, password }),
  });
  const setCookie = res.headers.get('set-cookie') || '';
  return {
    res,
    cookie: setCookie.split(';')[0],
  };
}

describe('auth', () => {
  beforeAll(async () => {
    await seedUser('sifu', 'dragonfist88', 'admin');
    await seedUser('founder', 'ownerpass99', 'owner');
  });

  it('rejects unauthenticated GET /api/auth/me with 401', async () => {
    const res = await SELF.fetch('https://example.com/api/auth/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('logs in seeded admin, sets sid cookie, and returns role in /api/auth/me', async () => {
    const { res: loginRes, cookie } = await login('sifu', 'dragonfist88', '10.0.0.1');
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      user: { id: number; username: string; role: string };
    };
    expect(loginBody.user.username).toBe('sifu');
    expect(loginBody.user.role).toBe('admin');

    const setCookie = loginRes.headers.get('set-cookie') || '';
    expect(setCookie).toContain('sid=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie.toLowerCase()).toContain('samesite=strict');

    const meRes = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: cookie },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({
      user: { id: loginBody.user.id, username: 'sifu', role: 'admin' },
    });
  });

  it('returns owner role on /api/auth/me for owner accounts', async () => {
    const { res: loginRes, cookie } = await login('founder', 'ownerpass99', '10.0.0.2');
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as {
      user: { id: number; username: string; role: string };
    };
    expect(loginBody.user.role).toBe('owner');

    const meRes = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: cookie },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({
      user: { id: loginBody.user.id, username: 'founder', role: 'owner' },
    });
  });

  it('keeps the current session valid and invalidates other sessions on password change', async () => {
    await seedUser('pwchanger', 'oldpass123', 'admin');
    const session1 = await login('pwchanger', 'oldpass123', '10.0.0.3');
    const session2 = await login('pwchanger', 'oldpass123', '10.0.0.4');
    expect(session1.res.status).toBe(200);
    expect(session2.res.status).toBe(200);

    const changeRes = await SELF.fetch('https://example.com/api/auth/password', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: session1.cookie,
      },
      body: JSON.stringify({ current: 'oldpass123', next: 'newpass456' }),
    });
    expect(changeRes.status).toBe(200);
    expect(await changeRes.json()).toEqual({ ok: true });

    const me1 = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: session1.cookie },
    });
    expect(me1.status).toBe(200);

    const me2 = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: session2.cookie },
    });
    expect(me2.status).toBe(401);

    const oldLogin = await login('pwchanger', 'oldpass123', '10.0.0.5');
    expect(oldLogin.res.status).toBe(401);

    const newLogin = await login('pwchanger', 'newpass456', '10.0.0.6');
    expect(newLogin.res.status).toBe(200);
  });

  it('returns 401 on wrong password and 429 on 6th failed attempt', async () => {
    const ip = '10.0.0.99';
    for (let i = 0; i < 5; i++) {
      const res = await SELF.fetch('https://example.com/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify({ username: 'sifu', password: 'wrong-password' }),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'invalid_credentials' });
    }

    const sixth = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': ip,
      },
      body: JSON.stringify({ username: 'sifu', password: 'dragonfist88' }),
    });
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ error: 'too_many_attempts' });
  });

  it('returns 415 on POST without application/json Content-Type', async () => {
    const res = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{"username":"sifu","password":"dragonfist88"}',
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ error: 'unsupported_media_type' });
  });
});
