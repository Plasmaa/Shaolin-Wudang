import { Hono } from 'hono';
import type { AppEnv } from '../env';

// Owner-only backups: GET /backups, GET /backups/:name, POST /backups (Unit F). Use requireOwner.
const r = new Hono<AppEnv>();

export default r;
