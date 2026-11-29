import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { err } from '../lib/http';

const LATEST_KEY = 'app/latest.json';
const APK_KEY = 'app/shaolin-wudang-admin.apk';

interface LatestMeta {
  versionCode: number;
  versionName: string;
  size?: number;
}

function sanitizeVersionName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9._-]/g, '');
}

const r = new Hono<AppEnv>();

r.get('/app/latest', async (c) => {
  const obj = await c.env.PHOTOS.get(LATEST_KEY);
  if (!obj) {
    return err(c, 404, 'not_found');
  }

  let data: Partial<LatestMeta>;
  try {
    data = await obj.json<Partial<LatestMeta>>();
  } catch {
    return err(c, 404, 'not_found');
  }

  if (typeof data?.versionCode !== 'number' || typeof data?.versionName !== 'string') {
    return err(c, 404, 'not_found');
  }

  return c.json(
    {
      versionCode: data.versionCode,
      versionName: data.versionName,
      size: typeof data.size === 'number' ? data.size : 0,
      url: '/api/app/download',
    },
    200,
    { 'Cache-Control': 'no-cache' },
  );
});

r.get('/app/download', async (c) => {
  const [apkObj, metaObj] = await Promise.all([
    c.env.PHOTOS.get(APK_KEY),
    c.env.PHOTOS.get(LATEST_KEY),
  ]);
  if (!apkObj) {
    return err(c, 404, 'not_found');
  }

  let safeVersion = '';
  if (metaObj) {
    try {
      const meta = await metaObj.json<{ versionName?: unknown }>();
      safeVersion = sanitizeVersionName(meta?.versionName);
    } catch {
      safeVersion = '';
    }
  }

  const filename = safeVersion
    ? `shaolin-wudang-admin-${safeVersion}.apk`
    : 'shaolin-wudang-admin.apk';

  return new Response(apkObj.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(apkObj.size),
      'Cache-Control': 'no-cache',
    },
  });
});

export default r;
