import { Hono } from 'hono';
import type { AppEnv } from '../env';

// Recycle bin: GET /trash, POST /trash/:id/restore (see plan Unit D).
const r = new Hono<AppEnv>();

export default r;
