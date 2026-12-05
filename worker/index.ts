import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { AppEnv, Env } from './env';
import { requireAuth, requireJsonForMutations } from './lib/auth';
import { currentMonthDhaka } from './lib/dates';
import { generateTuition } from './lib/dues';
import authRoutes from './routes/auth';
import studentsRoutes from './routes/students';
import beltsRoutes from './routes/belts';
import attendanceRoutes from './routes/attendance';
import ledgerRoutes from './routes/ledger';
import cashbookRoutes from './routes/cashbook';
import productsRoutes from './routes/products';
import duesRoutes from './routes/dues';
import analyticsRoutes from './routes/analytics';
import exportRoutes from './routes/export';
import settingsRoutes from './routes/settings';
import syncRoutes from './routes/sync';
import appRoutes from './routes/app';
import documentsRoutes from './routes/documents';
import shopRoutes from './routes/shop';
import ordersRoutes from './routes/orders';

const app = new Hono<AppEnv>().basePath('/api');

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return err.getResponse();
  }
  console.error(err);
  return c.json({ error: 'internal_error' }, 500);
});

app.notFound((c) => c.json({ error: 'not_found' }, 404));

app.use('*', requireJsonForMutations);
app.use('*', async (c, next) => {
  if (
    (c.req.method === 'POST' && c.req.path === '/api/auth/login') ||
    ((c.req.method === 'GET' || c.req.method === 'HEAD') &&
      (c.req.path === '/api/app/latest' ||
        c.req.path === '/api/app/download' ||
        c.req.path === '/api/shop/products' ||
        c.req.path.startsWith('/api/shop/image/'))) ||
    (c.req.method === 'POST' && c.req.path === '/api/shop/orders')
  ) {
    return next();
  }
  return requireAuth(c, next);
});

app.route('/', authRoutes);
app.route('/', studentsRoutes);
app.route('/', beltsRoutes);
app.route('/', attendanceRoutes);
app.route('/', ledgerRoutes);
app.route('/', cashbookRoutes);
app.route('/', productsRoutes);
app.route('/', duesRoutes);
app.route('/', analyticsRoutes);
app.route('/', exportRoutes);
app.route('/', settingsRoutes);
app.route('/', syncRoutes);
app.route('/', appRoutes);
app.route('/', documentsRoutes);
app.route('/', shopRoutes);
app.route('/', ordersRoutes);

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(generateTuition(env.DB, currentMonthDhaka()));
  },
};
