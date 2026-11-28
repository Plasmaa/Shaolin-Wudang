import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';

/** Positive safe integer ID schema for client-generated IDs. */
export const clientIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Parse data with a Zod schema or throw HTTP 400 { error: 'validation', details }. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new HTTPException(400, {
      res: Response.json(
        { error: 'validation', details: result.error.flatten() },
        { status: 400 },
      ),
    });
  }
  return result.data;
}

/** Return a standard JSON error response. */
export function err(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  details?: unknown,
) {
  return c.json(
    details !== undefined ? { error: code, details } : { error: code },
    status,
  );
}
