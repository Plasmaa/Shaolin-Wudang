import { Hono } from 'hono';
import type { AppEnv } from '../env';

// Admin shop orders: GET /orders, PUT /orders/:id.
const r = new Hono<AppEnv>();

export default r;
