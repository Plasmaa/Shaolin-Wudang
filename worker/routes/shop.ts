import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { err, parse } from '../lib/http';

const ORDER_WINDOW_MS = 60 * 60 * 1000;
const MAX_ORDERS_PER_HOUR = 5;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function normalizeBdPhone(raw: string): string | null {
  const stripped = raw.replace(/[\s-]+/g, '');
  const match = /^(?:\+?88)?(01[3-9]\d{8})$/.exec(stripped);
  return match ? match[1] : null;
}

function normalizeNullable(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const DEFAULT_DELIVERY_INSIDE_DHAKA = 80;
const DEFAULT_DELIVERY_OUTSIDE_DHAKA = 140;

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseDeliveryCharge(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

async function loadDeliveryCharges(db: D1Database): Promise<{
  inside_dhaka: number;
  outside_dhaka: number;
}> {
  const { results } = await db
    .prepare(
      "SELECT key, value FROM setting WHERE key IN ('delivery_charge_inside_dhaka', 'delivery_charge_outside_dhaka')",
    )
    .all<{ key: string; value: string }>();
  const map = new Map(results.map((r) => [r.key, r.value]));
  return {
    inside_dhaka: parseDeliveryCharge(
      map.get('delivery_charge_inside_dhaka'),
      DEFAULT_DELIVERY_INSIDE_DHAKA,
    ),
    outside_dhaka: parseDeliveryCharge(
      map.get('delivery_charge_outside_dhaka'),
      DEFAULT_DELIVERY_OUTSIDE_DHAKA,
    ),
  };
}

const createOrderSchema = z
  .object({
    customer_name: z.string().trim().min(1).max(80),
    phone: z.string().transform((val, ctx) => {
      const normalized = normalizeBdPhone(val);
      if (!normalized) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Invalid Bangladeshi mobile number',
        });
        return z.NEVER;
      }
      return normalized;
    }),
    fulfillment: z.enum(['delivery', 'pickup']),
    delivery_zone: z.enum(['inside_dhaka', 'outside_dhaka']).nullable().optional(),
    address: z.string().nullable().optional(),
    note: z.string().trim().max(300).nullable().optional(),
    items: z
      .array(
        z.object({
          product_id: z.number().int().positive(),
          qty: z.number().int().min(1).max(20),
        }),
      )
      .min(1)
      .max(20),
    website: z.string().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.fulfillment === 'delivery') {
      const trimmed = (val.address ?? '').trim();
      if (trimmed.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['address'],
          message: 'Address is required for delivery',
        });
      } else if (trimmed.length > 300) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['address'],
          message: 'Address must be at most 300 characters',
        });
      }
      if (val.delivery_zone !== 'inside_dhaka' && val.delivery_zone !== 'outside_dhaka') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['delivery_zone'],
          message: 'Delivery zone is required for delivery',
        });
      }
    }
  });

function getClientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') || 'local';
}

async function isOrderThrottled(db: D1Database, ip: string): Promise<boolean> {
  const cutoff = Date.now() - ORDER_WINDOW_MS;
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM order_attempt WHERE ip = ? AND at >= ?')
    .bind(ip, cutoff)
    .first<{ cnt: number }>();
  return (row?.cnt ?? 0) >= MAX_ORDERS_PER_HOUR;
}

async function pruneOldOrderAttempts(db: D1Database): Promise<void> {
  if (Math.random() > 0.05) return;
  await db
    .prepare('DELETE FROM order_attempt WHERE at < ?')
    .bind(Date.now() - ONE_DAY_MS)
    .run();
}

interface ShopProductRow {
  id: number;
  name_en: string;
  name_bn: string | null;
  description: string | null;
  sell_price: number;
  stock_qty: number;
  file_key: string | null;
}

interface ShopProductDetailRow {
  id: number;
  name_en: string;
  name_bn: string | null;
  description: string | null;
  sell_price: number;
  stock_qty: number;
  active: number;
  in_shop: number;
}

interface OrderProductRow {
  id: number;
  name_en: string;
  sell_price: number;
  stock_qty: number;
  active: number;
  in_shop: number;
}

// Public shop (no auth; exempted in worker/index.ts): GET /shop/products, GET /shop/products/:id, GET /shop/config, GET /shop/image/:key, POST /shop/orders.
const r = new Hono<AppEnv>();

r.get('/shop/products', async (c) => {
  const { results } = await c.env.DB
    .prepare(
      `SELECT p.id, p.name_en, p.name_bn, p.description, p.sell_price, p.stock_qty,
              (SELECT pi.file_key
               FROM product_image pi
               WHERE pi.product_id = p.id AND pi.file_key IS NOT NULL
               ORDER BY pi.sort_order ASC, pi.id ASC
               LIMIT 1) AS file_key
       FROM product p
       WHERE p.active = 1 AND p.in_shop = 1
       ORDER BY p.name_en ASC, p.id ASC`,
    )
    .all<ShopProductRow>();

  const items = results.map((row) => ({
    id: row.id,
    name_en: row.name_en,
    name_bn: row.name_bn,
    description: row.description,
    sell_price: row.sell_price,
    in_stock: row.stock_qty > 0,
    image_url: row.file_key ? `/api/shop/image/${row.file_key}` : null,
  }));

  return c.json({ items }, 200, { 'Cache-Control': 'public, max-age=60' });
});

r.get('/shop/products/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const row = await c.env.DB
    .prepare(
      `SELECT id, name_en, name_bn, description, sell_price, stock_qty, active, in_shop
       FROM product
       WHERE id = ?`,
    )
    .bind(id)
    .first<ShopProductDetailRow>();

  if (!row || row.active !== 1 || row.in_shop !== 1) {
    return err(c, 404, 'not_found');
  }

  const { results: imageRows } = await c.env.DB
    .prepare(
      `SELECT file_key
       FROM product_image
       WHERE product_id = ? AND file_key IS NOT NULL
       ORDER BY sort_order ASC, id ASC`,
    )
    .bind(id)
    .all<{ file_key: string }>();

  const images = imageRows.map((im) => `/api/shop/image/${im.file_key}`);
  return c.json(
    {
      product: {
        id: row.id,
        name_en: row.name_en,
        name_bn: row.name_bn,
        description: row.description,
        sell_price: row.sell_price,
        in_stock: row.stock_qty > 0,
        image_url: images[0] ?? null,
        images,
      },
    },
    200,
    { 'Cache-Control': 'public, max-age=60' },
  );
});

r.get('/shop/config', async (c) => {
  const delivery = await loadDeliveryCharges(c.env.DB);
  return c.json({ delivery }, 200, { 'Cache-Control': 'public, max-age=60' });
});

r.get('/shop/image/:key{.+}', async (c) => {
  const key = c.req.param('key');
  if (!key.startsWith('products/') || key.includes('..')) {
    return err(c, 404, 'not_found');
  }

  const isHead = c.req.method.toUpperCase() === 'HEAD';
  const obj = isHead ? await c.env.PHOTOS.head(key) : await c.env.PHOTOS.get(key);
  if (!obj) {
    return err(c, 404, 'not_found');
  }

  const body = isHead ? null : (obj as R2ObjectBody).body;
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

r.post('/shop/orders', async (c) => {
  const body = parse(createOrderSchema, await c.req.json().catch(() => null));

  if (typeof body.website === 'string' && body.website.trim().length > 0) {
    return c.json({ order: { id: 0, subtotal: 0, delivery_charge: 0, total: 0 } }, 201);
  }

  const db = c.env.DB;
  const ip = getClientIp(c);
  if (await isOrderThrottled(db, ip)) {
    return err(c, 429, 'too_many_orders');
  }

  const mergedQty = new Map<number, number>();
  for (const item of body.items) {
    mergedQty.set(item.product_id, (mergedQty.get(item.product_id) ?? 0) + item.qty);
  }

  const productIds = Array.from(mergedQty.keys());
  const placeholders = productIds.map(() => '?').join(', ');
  const { results } = await db
    .prepare(
      `SELECT id, name_en, sell_price, stock_qty, active, in_shop
       FROM product
       WHERE id IN (${placeholders})`,
    )
    .bind(...productIds)
    .all<OrderProductRow>();

  const productMap = new Map(results.map((row) => [row.id, row]));
  const unavailableIds: number[] = [];
  for (const [productId, qty] of mergedQty.entries()) {
    const prod = productMap.get(productId);
    if (!prod || prod.active !== 1 || prod.in_shop !== 1 || qty > prod.stock_qty) {
      unavailableIds.push(productId);
    }
  }
  if (unavailableIds.length > 0) {
    return err(c, 409, 'unavailable', { product_ids: unavailableIds });
  }

  const orderId = newId();
  const address = body.fulfillment === 'delivery' ? body.address!.trim() : null;
  const note = normalizeNullable(body.note);
  const deliveryZone = body.fulfillment === 'delivery' ? body.delivery_zone! : null;

  let deliveryCharge = 0;
  if (body.fulfillment === 'delivery' && deliveryZone) {
    const charges = await loadDeliveryCharges(db);
    deliveryCharge =
      deliveryZone === 'inside_dhaka' ? charges.inside_dhaka : charges.outside_dhaka;
  }

  let subtotal = 0;
  const itemStmts: D1PreparedStatement[] = [];
  for (const [productId, qty] of mergedQty.entries()) {
    const prod = productMap.get(productId)!;
    subtotal += qty * prod.sell_price;
    itemStmts.push(
      db
        .prepare(
          `INSERT INTO shop_order_item (id, order_id, product_id, name, qty, unit_price)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(newId(), orderId, productId, prod.name_en, qty, prod.sell_price),
    );
  }

  const total = subtotal + deliveryCharge;

  const orderStmt = db
    .prepare(
      `INSERT INTO shop_order (id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id)
       VALUES (?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .bind(
      orderId,
      body.customer_name,
      body.phone,
      body.fulfillment,
      deliveryZone,
      deliveryCharge,
      subtotal,
      address,
      note,
      total,
    );

  const attemptStmt = db
    .prepare('INSERT INTO order_attempt (id, ip, at) VALUES (?, ?, ?)')
    .bind(newId(), ip, Date.now());

  await db.batch([orderStmt, ...itemStmts, attemptStmt]);
  await pruneOldOrderAttempts(db);

  return c.json({ order: { id: orderId, subtotal, delivery_charge: deliveryCharge, total } }, 201);
});

export default r;
