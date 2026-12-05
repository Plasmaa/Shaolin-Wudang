import { Hono } from 'hono';
import type { AppEnv } from '../env';

// Owner-only admin users: GET /admin-users, POST /admin-users/:id/password (Unit F). Use requireOwner.
const r = new Hono<AppEnv>();

export default r;
