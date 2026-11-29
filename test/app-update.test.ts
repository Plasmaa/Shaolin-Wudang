import { beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';

const LATEST_KEY = 'app/latest.json';
const APK_KEY = 'app/shaolin-wudang-admin.apk';

describe('app updates (public)', () => {
  beforeEach(async () => {
    await Promise.all([env.PHOTOS.delete(LATEST_KEY), env.PHOTOS.delete(APK_KEY)]);
  });

  it('returns 404 for both routes when R2 objects are missing (no cookie)', async () => {
    const latestRes = await SELF.fetch('https://example.com/api/app/latest');
    expect(latestRes.status).toBe(404);
    expect(await latestRes.json()).toEqual({ error: 'not_found' });

    const dlRes = await SELF.fetch('https://example.com/api/app/download');
    expect(dlRes.status).toBe(404);
    expect(await dlRes.json()).toEqual({ error: 'not_found' });
  });

  it('returns latest metadata and streams APK without a session cookie', async () => {
    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02, 0x03]);
    const latestMeta = {
      versionCode: 12,
      versionName: '1.2.3',
      builtAt: '2026-11-29T12:00:00.000Z',
      size: apkBytes.byteLength,
    };

    await env.PHOTOS.put(APK_KEY, apkBytes, {
      httpMetadata: { contentType: 'application/vnd.android.package-archive' },
    });
    await env.PHOTOS.put(LATEST_KEY, JSON.stringify(latestMeta), {
      httpMetadata: { contentType: 'application/json' },
    });

    const latestRes = await SELF.fetch('https://example.com/api/app/latest');
    expect(latestRes.status).toBe(200);
    expect(latestRes.headers.get('Cache-Control')).toBe('no-cache');
    expect(await latestRes.json()).toEqual({
      versionCode: 12,
      versionName: '1.2.3',
      size: apkBytes.byteLength,
      url: '/api/app/download',
    });

    const dlRes = await SELF.fetch('https://example.com/api/app/download');
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
    expect(dlRes.headers.get('Content-Disposition')).toBe(
      'attachment; filename="shaolin-wudang-admin-1.2.3.apk"',
    );
    expect(dlRes.headers.get('Content-Length')).toBe(String(apkBytes.byteLength));
    expect(dlRes.headers.get('Cache-Control')).toBe('no-cache');

    const bodyBytes = new Uint8Array(await dlRes.arrayBuffer());
    expect(Array.from(bodyBytes)).toEqual(Array.from(apkBytes));
  });

  it('sanitizes versionName in Content-Disposition filename', async () => {
    const apkBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    await env.PHOTOS.put(APK_KEY, apkBytes);
    await env.PHOTOS.put(
      LATEST_KEY,
      JSON.stringify({ versionCode: 13, versionName: '1.2.4";foo/\r\n', size: apkBytes.byteLength }),
    );

    const dlRes = await SELF.fetch('https://example.com/api/app/download');
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('Content-Disposition')).toBe(
      'attachment; filename="shaolin-wudang-admin-1.2.4foo.apk"',
    );
    await dlRes.arrayBuffer();
  });
});
