import { z } from 'zod';
import { ApiError } from '../errors.js';
import { clientIdSchema, compareAsc, nowSqlUtc, parseZod } from './_common.js';

const ORDER_STATUSES = ['new', 'confirmed', 'completed', 'cancelled'];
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

function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function toOrder(row, items) {
  return {
    id: row.id,
    status: row.status,
    customer_name: row.customer_name,
    phone: row.phone,
    fulfillment: row.fulfillment,
    delivery_zone: row.delivery_zone ?? null,
    delivery_charge: row.delivery_charge ?? 0,
    subtotal: row.subtotal ?? 0,
    address: row.address ?? null,
    note: row.note ?? null,
    total: row.total,
    sale_id: row.sale_id ?? null,
    delivery_txn_id: row.delivery_txn_id ?? null,
    created_at: row.created_at,
    items,
  };
}

async function listOrders({ query, db }) {
  const rawStatus = (query.status ?? 'all').trim() || 'all';
  const statusFilter = parseZod(statusFilterSchema, rawStatus);

  const allOrders = await db.shop_order.toArray();
  const counts = {
    new: 0,
    confirmed: 0,
    completed: 0,
    cancelled: 0,
  };
  for (const o of allOrders) {
    if (o.status in counts) {
      counts[o.status] += 1;
    }
  }

  const filtered =
    statusFilter === 'all' ? allOrders : allOrders.filter((o) => o.status === statusFilter);
  filtered.sort((a, b) => compareAsc(b.created_at, a.created_at) || b.id - a.id);

  const orderIds = filtered.map((o) => o.id);
  const orderItems =
    orderIds.length > 0 ? await db.shop_order_item.where('order_id').anyOf(orderIds).toArray() : [];
  orderItems.sort((a, b) => a.id - b.id);

  const itemsByOrder = new Map();
  for (const it of orderItems) {
    let list = itemsByOrder.get(it.order_id);
    if (!list) {
      list = [];
      itemsByOrder.set(it.order_id, list);
    }
    list.push({
      id: it.id,
      product_id: it.product_id,
      name: it.name,
      qty: it.qty,
      unit_price: it.unit_price,
    });
  }

  return {
    items: filtered.map((o) => toOrder(o, itemsByOrder.get(o.id) ?? [])),
    counts,
  };
}

async function updateOrder({ params, body: rawBody, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'order_not_found');

  const body = parseZod(updateOrderSchema, rawBody);

  return db.transaction('rw', [db.shop_order, db.shop_order_item, db.outbox], async () => {
    const existing = await db.shop_order.get(id);
    if (!existing) throw new ApiError(404, 'order_not_found');

    const nextSaleId =
      body.status === 'completed'
        ? body.sale_id !== undefined
          ? body.sale_id
          : (existing.sale_id ?? null)
        : null;

    const nextDeliveryTxnId =
      body.status === 'completed'
        ? body.delivery_txn_id !== undefined
          ? body.delivery_txn_id
          : (existing.delivery_txn_id ?? null)
        : null;

    const updated = {
      ...existing,
      status: body.status,
      sale_id: nextSaleId,
      delivery_txn_id: nextDeliveryTxnId,
      updated_at: nowSqlUtc(),
      _op: ctx.opId,
    };
    await db.shop_order.put(updated);
    await ctx.enqueue('PUT', `/orders/${id}`, body);

    const orderItems = await db.shop_order_item.where('order_id').equals(id).toArray();
    orderItems.sort((a, b) => a.id - b.id);
    const items = orderItems.map((it) => ({
      id: it.id,
      product_id: it.product_id,
      name: it.name,
      qty: it.qty,
      unit_price: it.unit_price,
    }));

    return { order: toOrder(updated, items) };
  });
}

export default [
  ['GET', '/orders', listOrders],
  ['PUT', '/orders/:id', updateOrder],
];
