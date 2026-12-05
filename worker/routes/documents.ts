import { Hono } from 'hono';
import type { AppEnv } from '../env';

// Student documents (NID / birth certificate): see plan Unit A.
const r = new Hono<AppEnv>();

export default r;
