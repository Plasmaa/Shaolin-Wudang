import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

let authCookie = '';

async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', authCookie);
  const method = (init.method ?? 'GET').toUpperCase();
  if ((init.body || method === 'POST' || method === 'PUT' || method === 'DELETE') && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

describe('admin orders routes', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('orders-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.4.0.1',
      },
      body: JSON.stringify({ username: 'orders-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM order_attempt'),
      env.DB.prepare('DELETE FROM shop_order_item'),
      env.DB.prepare('DELETE FROM shop_order'),
      env.DB.prepare('DELETE FROM product'),
    ]);
  });

  it('requires authentication on /orders endpoints', async () => {
    const listRes = await SELF.fetch('https://example.com/api/orders');
    expect(listRes.status).toBe(401);
    const putRes = await SELF.fetch('https://example.com/api/orders/1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'confirmed' }),
    });
    expect(putRes.status).toBe(401);
  });

  it('lists orders with status filter and global counts, updates status/sale_id, and omits updated_at', async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO shop_order (id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(101, 'new', 'First', '01711111111', 'pickup', null, 0, 500, null, null, 500, null, null, '2026-06-01 10:00:00', '2026-06-01 10:00:00'),
      env.DB.prepare(
        `INSERT INTO shop_order (id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(102, 'confirmed', 'Second', '01822222222', 'delivery', 'inside_dhaka', 80, 1200, 'Mirpur', 'Call first', 1280, null, null, '2026-06-02 10:00:00', '2026-06-02 10:00:00'),
      env.DB.prepare(
        `INSERT INTO shop_order (id, status, customer_name, phone, fulfillment, delivery_zone, delivery_charge, subtotal, address, note, total, sale_id, delivery_txn_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(103, 'cancelled', 'Third', '01933333333', 'pickup', null, 0, 300, null, null, 300, null, null, '2026-06-02 10:00:00', '2026-06-02 10:00:00'),
      env.DB.prepare(
        `INSERT INTO shop_order_item (id, order_id, product_id, name, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(202, 102, 2, 'Belt', 2, 100),
      env.DB.prepare(
        `INSERT INTO shop_order_item (id, order_id, product_id, name, qty, unit_price) VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(201, 102, 1, 'Uniform', 1, 1000),
    ]);

    // List all: newest first (103, 102, 101)
    const allRes = await api('/orders');
    expect(allRes.status).toBe(200);
    const allJson = (await allRes.json()) as {
      items: Array<Record<string, unknown>>;
      counts: Record<string, number>;
    };
    expect(allJson.counts).toEqual({ new: 1, confirmed: 1, completed: 0, cancelled: 1 });
    expect(allJson.items.map((o) => o.id)).toEqual([103, 102, 101]);
    expect(allJson.items[1]).not.toHaveProperty('updated_at');
    expect(allJson.items[1]).toMatchObject({
      delivery_zone: 'inside_dhaka',
      delivery_charge: 80,
      subtotal: 1200,
      total: 1280,
      delivery_txn_id: null,
    });
    expect(allJson.items[1].items).toEqual([
      { id: 201, product_id: 1, name: 'Uniform', qty: 1, unit_price: 1000 },
      { id: 202, product_id: 2, name: 'Belt', qty: 2, unit_price: 100 },
    ]);

    // Filter by status keeps counts across all orders
    const confirmedRes = await api('/orders?status=confirmed');
    expect(confirmedRes.status).toBe(200);
    const confirmedJson = (await confirmedRes.json()) as {
      items: Array<{ id: number }>;
      counts: Record<string, number>;
    };
    expect(confirmedJson.items.map((o) => o.id)).toEqual([102]);
    expect(confirmedJson.counts).toEqual({ new: 1, confirmed: 1, completed: 0, cancelled: 1 });

    // Invalid filter -> 400
    expect((await api('/orders?status=bogus')).status).toBe(400);

    // sale_id and delivery_txn_id disallowed unless status === 'completed'
    const badSaleId = await api('/orders/101', {
      method: 'PUT',
      body: JSON.stringify({ status: 'confirmed', sale_id: 555 }),
    });
    expect(badSaleId.status).toBe(400);
    expect(await badSaleId.json()).toMatchObject({ error: 'validation' });

    const badDeliveryTxnId = await api('/orders/101', {
      method: 'PUT',
      body: JSON.stringify({ status: 'confirmed', delivery_txn_id: 666 }),
    });
    expect(badDeliveryTxnId.status).toBe(400);
    expect(await badDeliveryTxnId.json()).toMatchObject({ error: 'validation' });

    // 404 order_not_found
    const missing = await api('/orders/999999999', {
      method: 'PUT',
      body: JSON.stringify({ status: 'confirmed' }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'order_not_found' });

    // Complete order with sale_id + delivery_txn_id sets updated_at and returns order without updated_at
    const completeRes = await api('/orders/102', {
      method: 'PUT',
      body: JSON.stringify({ status: 'completed', sale_id: 777, delivery_txn_id: 888 }),
    });
    expect(completeRes.status).toBe(200);
    const completeJson = (await completeRes.json()) as { order: Record<string, unknown> };
    expect(completeJson.order).toMatchObject({
      id: 102,
      status: 'completed',
      sale_id: 777,
      delivery_txn_id: 888,
    });
    expect(completeJson.order).not.toHaveProperty('updated_at');

    // Omitting sale_id / delivery_txn_id on completed keeps existing values
    const keepRes = await api('/orders/102', {
      method: 'PUT',
      body: JSON.stringify({ status: 'completed' }),
    });
    expect(keepRes.status).toBe(200);
    expect((await keepRes.json()) as { order: Record<string, unknown> }).toMatchObject({
      order: { sale_id: 777, delivery_txn_id: 888 },
    });

    const dbUpdated = await env.DB
      .prepare('SELECT status, sale_id, delivery_txn_id, updated_at FROM shop_order WHERE id = 102')
      .first<{ status: string; sale_id: number; delivery_txn_id: number; updated_at: string }>();
    expect(dbUpdated?.status).toBe('completed');
    expect(dbUpdated?.sale_id).toBe(777);
    expect(dbUpdated?.delivery_txn_id).toBe(888);
    expect(dbUpdated?.updated_at).not.toBe('2026-06-02 10:00:00');
  });
});
