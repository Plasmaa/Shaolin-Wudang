import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { setupParity } from './helpers/parity';

let s: Awaited<ReturnType<typeof setupParity>>;

async function clearData() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM order_attempt'),
    env.DB.prepare('DELETE FROM shop_order_item'),
    env.DB.prepare('DELETE FROM shop_order'),
    env.DB.prepare('DELETE FROM sale_item'),
    env.DB.prepare('DELETE FROM stock_move'),
    env.DB.prepare('DELETE FROM charge'),
    env.DB.prepare('DELETE FROM txn'),
    env.DB.prepare('DELETE FROM sale'),
    env.DB.prepare('DELETE FROM product'),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('parity: admin orders', () => {
  beforeAll(async () => {
    s = await setupParity('parity-orders-admin');
  });

  beforeEach(async () => {
    await clearData();
  });

  it('matches server on GET /orders filters/counts and PUT /orders/:id transitions & validations', async () => {
    // Seed products and public orders via real API
    const p1 = (await s.server('POST', '/products', {
      name_en: 'Bo Staff',
      in_shop: true,
      cost_price: 200,
      sell_price: 500,
      stock_qty: 10,
    })).json.product as { id: number };
    const p2 = (await s.server('POST', '/products', {
      name_en: 'Sash',
      in_shop: true,
      cost_price: 100,
      sell_price: 250,
      stock_qty: 10,
    })).json.product as { id: number };

    const placeOrder = async (ip: string, customerName: string, fulfillment: 'pickup' | 'delivery') => {
      const res = await SELF.fetch('https://example.com/api/shop/orders', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'CF-Connecting-IP': ip,
        },
        body: JSON.stringify({
          customer_name: customerName,
          phone: '01712345678',
          fulfillment,
          delivery_zone: fulfillment === 'delivery' ? 'inside_dhaka' : undefined,
          address: fulfillment === 'delivery' ? 'Banani, Dhaka' : undefined,
          note: 'Order note',
          items: [
            { product_id: p1.id, qty: 2 },
            { product_id: p2.id, qty: 1 },
          ],
        }),
      });
      expect(res.status).toBe(201);
      return ((await res.json()) as { order: { id: number } }).order.id;
    };

    const o1 = await placeOrder('192.0.2.1', 'Nadia', 'pickup');
    const o2 = await placeOrder('192.0.2.2', 'Tariq', 'delivery');
    const o3 = await placeOrder('192.0.2.3', 'Rafi', 'pickup');

    // Move o2 to confirmed via server before pulling so counts span multiple statuses
    await s.server('PUT', `/orders/${o2}`, { status: 'confirmed' });

    const l = await s.local();

    await s.expectSame(l, 'GET', '/orders');
    await s.expectSame(l, 'GET', '/orders?status=all');
    await s.expectSame(l, 'GET', '/orders?status=new');
    await s.expectSame(l, 'GET', '/orders?status=confirmed');
    await s.expectSame(l, 'GET', '/orders?status=completed');
    await s.expectSame(l, 'GET', '/orders?status=cancelled');
    await s.expectSame(l, 'GET', '/orders?status=invalid');

    // Validation & 404 parity
    await s.expectSame(l, 'PUT', `/orders/${o1}`, { status: 'confirmed', sale_id: 123 });
    await s.expectSame(l, 'PUT', `/orders/${o1}`, { status: 'confirmed', delivery_txn_id: 456 });
    await s.expectSame(l, 'PUT', '/orders/bad', { status: 'confirmed' });
    await s.expectSame(l, 'PUT', '/orders/999999999', { status: 'confirmed' });

    // Valid updates on both server and local
    await s.expectSame(l, 'PUT', `/orders/${o1}`, { status: 'confirmed' });
    await s.expectSame(l, 'PUT', `/orders/${o3}`, {
      status: 'completed',
      sale_id: 888,
      delivery_txn_id: 999,
    });
    // Omitted sale_id / delivery_txn_id on completed keeps existing values
    await s.expectSame(l, 'PUT', `/orders/${o3}`, { status: 'completed' });
    await s.expectSame(l, 'PUT', `/orders/${o2}`, { status: 'cancelled', sale_id: null });

    // Verify _op tagging and outbox enqueue in Dexie
    const outbox = await l.db.outbox.toArray();
    expect(outbox).toHaveLength(4);
    expect(outbox[0]).toMatchObject({
      method: 'PUT',
      path: `/orders/${o1}`,
      body: { status: 'confirmed' },
    });
    const localO3 = await l.db.shop_order.get(o3);
    expect(localO3?._op).toBe(outbox[2].opId);

    // Re-check filtered listings after updates
    await s.expectSame(l, 'GET', '/orders');
    await s.expectSame(l, 'GET', '/orders?status=completed');
    await s.expectSame(l, 'GET', '/orders?status=cancelled');
  });
});
