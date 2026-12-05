import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { clientIdSchema, err, parse } from '../lib/http';

const ORDER_STATUSES = ['new', 'confirmed', 'completed', 'cancelled'] as const;
type OrderStatus = (typeof ORDER_STATUSES)[number];

const statusFilterSchema = z.enum(['new', 'confirmed', 'completed', 'cancelled', 'all']);

const updateOrderSchema = z
  .object({
    status: z.enum(ORDER_STATUSES),
    sale_id: clientIdSchema.nullable().optional(),
    delivery_txn_id: clientIdSchema.nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.sale_id != null && val.status !== 'completed') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sale_id'],
        message: 'sale_id is only allowed when status is completed',
      });
    }
    if (val.delivery_txn_id != null && val.status !== 'completed') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['delivery_txn_id'],
        message: 'delivery_txn_id is only allowed when status is completed',
      });
    }
  });

interface ShopOrderRow {
  id: number;
  status: OrderStatus;
  customer_name: string;
  phone: string;
  fulfillment: 'delivery' | 'pickup';
  delivery_zone: 'inside_dhaka' | 'outside_dhaka' | null;
  delivery_charge: number;
  subtotal: number;
  address: string | null;
  note: string | null;
  total: number;
  sale_id: number | null;
  delivery_txn_id: number | null;
  created_at: string;
}

interface ShopOrderItemRow {
  id: number;
  order_id: number;
  product_id: number;
  name: string;
  qty: number;
  unit_price: number;
}

const CHUNK_SIZE = 90;

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function loadOrderItemsMap(
  db: D1Database,
  orderIds: number[],
): Promise<Map<number, Array<Omit<ShopOrderItemRow, 'order_id'>>>> {
  const map = new Map<number, Array<Omit<ShopOrderItemRow, 'order_id'>>>();
  for (let i = 0; i < orderIds.length; i += CHUNK_SIZE) {
    const chunk = orderIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(
        `SELECT id, order_id, product_id, name, qty, unit_price
         FROM shop_order_item
         WHERE order_id IN (${placeholders})
         ORDER BY id ASC`,
      )
      .bind(...chunk)
      .all<ShopOrderItemRow>();
    for (const row of results) {
      const list = map.get(row.order_id) ?? [];
      list.push({
        id: row.id,
        product_id: row.product_id,
        name: row.name,
        qty: row.qty,
        unit_price: row.unit_price,
      });
      map.set(row.order_id, list);
    }
  }
  return map;
}

function toOrder(
  row: ShopOrderRow,
  items: Array<Omit<ShopOrderItemRow, 'order_id'>>,
) {
  return {
    id: row.id,
    status: row.status,
    customer_name: row.customer_name,
    phone: row.phone,
    fulfillment: row.fulfillment,
    delivery_zone: row.delivery_zone,
    delivery_charge: row.delivery_charge,
    subtotal: row.subtotal,
    address: row.address,
    note: row.note,
    total: row.total,
    sale_id: row.sale_id,
    delivery_txn_id: row.delivery_txn_id,
    created_at: row.created_at,
    items,
  };
}

// Admin shop orders: GET /orders, PUT /orders/:id.
const r = new Hono<AppEnv>();

r.get('/orders', async (c) => {
  const rawStatus = (c.req.query('status') ?? 'all').trim() || 'all';
  const statusFilter = parse(statusFilterSchema, rawStatus);
  const db = c.env.DB;

  const where = statusFilter === 'all' ? '' : 'WHERE status = ?';
  const params = statusFilter === 'all' ? [] : [statusFilter];

  const [{ results: orders }, { results: countRows }] = await Promise.all([
    db
      .prepare(
        `SELECT id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id, created_at
         FROM shop_order
         ${where}
         ORDER BY created_at DESC, id DESC`,
      )
      .bind(...params)
      .all<ShopOrderRow>(),
    db
      .prepare('SELECT status, COUNT(*) AS cnt FROM shop_order GROUP BY status')
      .all<{ status: OrderStatus; cnt: number }>(),
  ]);

  const counts: Record<OrderStatus, number> = {
    new: 0,
    confirmed: 0,
    completed: 0,
    cancelled: 0,
  };
  for (const row of countRows) {
    if (row.status in counts) {
      counts[row.status] = Number(row.cnt) || 0;
    }
  }

  const itemsMap = await loadOrderItemsMap(
    db,
    orders.map((o) => o.id),
  );
  const items = orders.map((o) => toOrder(o, itemsMap.get(o.id) ?? []));

  return c.json({ items, counts });
});

r.put('/orders/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'order_not_found');

  const body = parse(updateOrderSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const existing = await db
    .prepare(
      `SELECT id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id, created_at
       FROM shop_order
       WHERE id = ?`,
    )
    .bind(id)
    .first<ShopOrderRow>();
  if (!existing) return err(c, 404, 'order_not_found');

  const nextSaleId =
    body.status === 'completed'
      ? body.sale_id !== undefined
        ? body.sale_id
        : existing.sale_id
      : null;

  const nextDeliveryTxnId =
    body.status === 'completed'
      ? body.delivery_txn_id !== undefined
        ? body.delivery_txn_id
        : existing.delivery_txn_id
      : null;

  await db
    .prepare(
      `UPDATE shop_order
       SET status = ?, sale_id = ?, delivery_txn_id = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )
    .bind(body.status, nextSaleId, nextDeliveryTxnId, id)
    .run();

  const updated = await db
    .prepare(
      `SELECT id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id, created_at
       FROM shop_order
       WHERE id = ?`,
    )
    .bind(id)
    .first<ShopOrderRow>();

  const itemsMap = await loadOrderItemsMap(db, [id]);
  return c.json({ order: toOrder(updated!, itemsMap.get(id) ?? []) });
});

export default r;
