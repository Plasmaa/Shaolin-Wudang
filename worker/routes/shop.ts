import { Hono } from 'hono';
import type { AppEnv } from '../env';

// Public shop (no auth; exempted in worker/index.ts): GET /shop/products, GET /shop/image/:key, POST /shop/orders.
const r = new Hono<AppEnv>();

export default r;
