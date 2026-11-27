import { beforeAll, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

async function seedAdmin(username: string, password: string) {
  const { hash, salt, iterations } = await hashPassword(password);
  await env.DB
    .prepare(
      'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
    )
    .bind(username, hash, salt, iterations)
    .run();
}

describe('auth', () => {
  beforeAll(async () => {
    await seedAdmin('sifu', 'dragonfist88');
  });

  it('rejects unauthenticated GET /api/auth/me with 401', async () => {
    const res = await SELF.fetch('https://example.com/api/auth/me');
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('logs in seeded admin, sets sid cookie, and authenticates /api/auth/me', async () => {
    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.0.0.1',
      },
      body: JSON.stringify({ username: 'sifu', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as { user: { id: number; username: string } };
    expect(loginBody.user.username).toBe('sifu');

    const setCookie = loginRes.headers.get('set-cookie') || '';
    expect(setCookie).toContain('sid=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie.toLowerCase()).toContain('samesite=strict');

    const cookiePair = setCookie.split(';')[0];
    const meRes = await SELF.fetch('https://example.com/api/auth/me', {
      headers: { Cookie: cookiePair },
    });
    expect(meRes.status).toBe(200);
    expect(await meRes.json()).toEqual({
      user: { id: loginBody.user.id, username: 'sifu' },
    });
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
