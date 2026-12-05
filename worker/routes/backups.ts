import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireOwner } from '../lib/auth';
import { runBackup } from '../lib/backup';
import { err } from '../lib/http';

const BACKUP_PREFIX = 'backups/';
const BACKUP_NAME_RE = /^[0-9-]+\.json\.gz$/;

const r = new Hono<AppEnv>();

r.get('/backups', requireOwner, async (c) => {
  const objects: R2Object[] = [];
  let cursor: string | undefined;

  do {
    const page = await c.env.PHOTOS.list({
      prefix: BACKUP_PREFIX,
      cursor,
    });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  const items = objects
    .map((obj) => ({
      name: obj.key.slice(BACKUP_PREFIX.length),
      size: obj.size,
      uploaded: obj.uploaded,
    }))
    .filter((item) => BACKUP_NAME_RE.test(item.name))
    .sort((a, b) => {
      const timeDiff = b.uploaded.getTime() - a.uploaded.getTime();
      if (timeDiff !== 0) return timeDiff;
      const stemA = a.name.slice(0, -'.json.gz'.length);
      const stemB = b.name.slice(0, -'.json.gz'.length);
      return stemB.localeCompare(stemA);
    })
    .map((item) => ({
      name: item.name,
      size: item.size,
      uploaded: item.uploaded.toISOString(),
    }));

  return c.json({ items });
});

r.get('/backups/:name', requireOwner, async (c) => {
  const name = c.req.param('name');
  if (!BACKUP_NAME_RE.test(name)) {
    return err(c, 404, 'not_found');
  }

  const obj = await c.env.PHOTOS.get(`${BACKUP_PREFIX}${name}`);
  if (!obj) {
    return err(c, 404, 'not_found');
  }

  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Content-Length': String(obj.size),
      'Cache-Control': 'private, no-store',
    },
  });
});

r.post('/backups', requireOwner, async (c) => {
  const result = await runBackup(c.env);
  const name = result.key.slice(BACKUP_PREFIX.length);
  return c.json(
    {
      backup: {
        name,
        size: result.size,
        rows: result.rows,
      },
    },
    201,
  );
});

export default r;
