import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { hashPassword } from '../worker/lib/auth';

let authCookie = '';

async function adminApi(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', authCookie);
  const method = (init.method ?? 'GET').toUpperCase();
  if ((init.body || method === 'POST' || method === 'PUT' || method === 'DELETE') && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

async function publicApi(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  const method = (init.method ?? 'GET').toUpperCase();
  if ((init.body || method === 'POST') && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

describe('public shop routes', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('shop-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.3.0.1',
      },
      body: JSON.stringify({ username: 'shop-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM order_attempt'),
      env.DB.prepare('DELETE FROM shop_order_item'),
      env.DB.prepare('DELETE FROM shop_order'),
      env.DB.prepare('DELETE FROM sale_item'),
      env.DB.prepare('DELETE FROM stock_move'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM sale'),
      env.DB.prepare('DELETE FROM product_image'),
      env.DB.prepare('DELETE FROM product'),
      env.DB.prepare(
        "INSERT OR REPLACE INTO setting (key, value) VALUES ('delivery_charge_inside_dhaka', '80'), ('delivery_charge_outside_dhaka', '140')",
      ),
    ]);
  });

  it('lists only active in-shop products without sensitive fields and sets cache headers', async () => {
    await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Zebra Staff',
        name_bn: 'লাঠি',
        description: 'Oak staff',
        in_shop: true,
        cost_price: 200,
        sell_price: 600,
        stock_qty: 0,
        low_stock_at: 2,
      }),
    });
    const pAlphaRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Alpha Uniform',
        description: 'Cotton gi',
        in_shop: true,
        cost_price: 400,
        sell_price: 1200,
        stock_qty: 5,
        low_stock_at: 1,
      }),
    });
    const { product: pAlpha } = (await pAlphaRes.json()) as { product: { id: number } };
    const alphaImgRes = await adminApi(`/products/${pAlpha.id}/images`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const { image: alphaImg } = (await alphaImgRes.json()) as { image: { id: number } };
    await adminApi(`/product-images/${alphaImg.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]),
    });

    // Not in shop
    await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Private Gear',
        in_shop: false,
        cost_price: 100,
        sell_price: 300,
        stock_qty: 5,
      }),
    });

    // Inactive product even though in_shop = true
    const inactiveRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Retired Gear',
        in_shop: true,
        cost_price: 100,
        sell_price: 300,
        stock_qty: 5,
      }),
    });
    const { product: inactiveProd } = (await inactiveRes.json()) as { product: { id: number } };
    await adminApi(`/products/${inactiveProd.id}`, {
      method: 'PUT',
      body: JSON.stringify({ active: false }),
    });

    // Public list without session cookie
    const res = await publicApi('/shop/products');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    expect(body.items).toHaveLength(2);
    expect(body.items[0]).toMatchObject({
      id: pAlpha.id,
      name_en: 'Alpha Uniform',
      name_bn: null,
      description: 'Cotton gi',
      sell_price: 1200,
      in_stock: true,
    });
    expect(String(body.items[0].image_url)).toMatch(/^\/api\/shop\/image\/products\//);
    expect(body.items[1]).toMatchObject({
      name_en: 'Zebra Staff',
      in_stock: false,
      image_url: null,
    });

    for (const item of body.items) {
      expect(item).not.toHaveProperty('cost_price');
      expect(item).not.toHaveProperty('stock_qty');
      expect(item).not.toHaveProperty('low_stock_at');
    }

    // HEAD works on /shop/products
    const headRes = await publicApi('/shop/products', { method: 'HEAD' });
    expect(headRes.status).toBe(200);
  });

  it('serves product images publicly with headers and blocks non-products keys', async () => {
    const prodRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Sash',
        in_shop: true,
        cost_price: 50,
        sell_price: 150,
        stock_qty: 10,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };
    const imgRes = await adminApi(`/products/${product.id}/images`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const { image } = (await imgRes.json()) as { image: { id: number } };
    const upRes = await adminApi(`/product-images/${image.id}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7, 8]),
    });
    const { image: uploaded } = (await upRes.json()) as { image: { url: string } };

    // Put a non-product object directly in R2 to ensure prefix guard blocks it
    await env.PHOTOS.put('students/secret.png', new Uint8Array([1, 2, 3]), {
      httpMetadata: { contentType: 'image/png' },
    });

    const okGet = await SELF.fetch(`https://example.com${uploaded.url}`);
    expect(okGet.status).toBe(200);
    expect(okGet.headers.get('content-type')).toBe('image/png');
    expect(okGet.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(okGet.headers.get('x-content-type-options')).toBe('nosniff');

    const okHead = await SELF.fetch(`https://example.com${uploaded.url}`, { method: 'HEAD' });
    expect(okHead.status).toBe(200);
    expect(okHead.headers.get('content-type')).toBe('image/png');
    expect(okHead.headers.get('x-content-type-options')).toBe('nosniff');

    const blocked = await publicApi('/shop/image/students/secret.png');
    expect(blocked.status).toBe(404);

    const traversal = await publicApi('/shop/image/products/../students/secret.png');
    expect(traversal.status).toBe(404);
  });

  it('serves GET /shop/products/:id with ordered uploaded images, hides private/inactive, and leaks no cost/stock', async () => {
    const prodRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Kung-Fu Gi',
        name_bn: 'পোশাক',
        description: 'Line 1\nLine 2',
        in_shop: true,
        cost_price: 500,
        sell_price: 1200,
        stock_qty: 7,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    // Add 3 image slots: first has no file, second and third uploaded, then reorder [3rd, 1st, 2nd]
    const i1 = ((await (await adminApi(`/products/${product.id}/images`, { method: 'POST', body: '{}' })).json()) as { image: { id: number } }).image.id;
    const i2 = ((await (await adminApi(`/products/${product.id}/images`, { method: 'POST', body: '{}' })).json()) as { image: { id: number } }).image.id;
    const i3 = ((await (await adminApi(`/products/${product.id}/images`, { method: 'POST', body: '{}' })).json()) as { image: { id: number } }).image.id;

    const u2 = ((await (await adminApi(`/product-images/${i2}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]),
    })).json()) as { image: { url: string } }).image.url;
    const u3 = ((await (await adminApi(`/product-images/${i3}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    })).json()) as { image: { url: string } }).image.url;

    await adminApi(`/products/${product.id}/images/order`, {
      method: 'PUT',
      body: JSON.stringify({ ids: [i3, i1, i2] }),
    });

    const detailRes = await publicApi(`/shop/products/${product.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { product: Record<string, unknown> };
    expect(detail.product).toEqual({
      id: product.id,
      name_en: 'Kung-Fu Gi',
      name_bn: 'পোশাক',
      description: 'Line 1\nLine 2',
      sell_price: 1200,
      in_stock: true,
      image_url: u3,
      images: [u3, u2],
    });
    expect(detail.product).not.toHaveProperty('cost_price');
    expect(detail.product).not.toHaveProperty('stock_qty');
    expect(detail.product).not.toHaveProperty('low_stock_at');

    // Hidden product -> 404
    const hiddenRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Secret Gear',
        in_shop: false,
        cost_price: 100,
        sell_price: 200,
        stock_qty: 5,
      }),
    });
    const { product: hidden } = (await hiddenRes.json()) as { product: { id: number } };
    expect((await publicApi(`/shop/products/${hidden.id}`)).status).toBe(404);

    // Inactive product -> 404
    await adminApi(`/products/${product.id}`, {
      method: 'PUT',
      body: JSON.stringify({ active: false }),
    });
    expect((await publicApi(`/shop/products/${product.id}`)).status).toBe(404);
    expect((await publicApi('/shop/products/999999999')).status).toBe(404);
    expect((await publicApi('/shop/products/bad')).status).toBe(404);
  });

  it('serves GET /shop/config with delivery charges and Cache-Control header', async () => {
    const res1 = await publicApi('/shop/config');
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('public, max-age=60');
    expect(await res1.json()).toEqual({
      delivery: { inside_dhaka: 80, outside_dhaka: 140 },
    });

    await adminApi('/settings', {
      method: 'PUT',
      body: JSON.stringify({
        delivery_charge_inside_dhaka: '100',
        delivery_charge_outside_dhaka: '160',
      }),
    });

    const res2 = await publicApi('/shop/config');
    expect(res2.status).toBe(200);
    expect(await res2.json()).toEqual({
      delivery: { inside_dhaka: 100, outside_dhaka: 160 },
    });
  });

  it('creates pickup & delivery orders, normalizes phones, uses DB prices, merges duplicates, and leaves stock untouched', async () => {
    const p1Res = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Uniform',
        in_shop: true,
        cost_price: 400,
        sell_price: 1000,
        stock_qty: 5,
      }),
    });
    const p2Res = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Belt',
        in_shop: true,
        cost_price: 100,
        sell_price: 250,
        stock_qty: 3,
      }),
    });
    const { product: p1 } = (await p1Res.json()) as { product: { id: number } };
    const { product: p2 } = (await p2Res.json()) as { product: { id: number } };

    // Delivery requires non-empty address and valid delivery_zone
    const missingAddr = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.1' },
      body: JSON.stringify({
        customer_name: 'Tariq',
        phone: '01712345678',
        fulfillment: 'delivery',
        delivery_zone: 'inside_dhaka',
        address: '   ',
        items: [{ product_id: p1.id, qty: 1 }],
      }),
    });
    expect(missingAddr.status).toBe(400);

    const missingZone = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.1' },
      body: JSON.stringify({
        customer_name: 'Tariq',
        phone: '01712345678',
        fulfillment: 'delivery',
        address: 'Dhanmondi, Dhaka',
        items: [{ product_id: p1.id, qty: 1 }],
      }),
    });
    expect(missingZone.status).toBe(400);

    // Invalid BD phones rejected
    for (const badPhone of ['01212345678', '0171234567', '+881712345678', '12345']) {
      const bad = await publicApi('/shop/orders', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.1' },
        body: JSON.stringify({
          customer_name: 'Tariq',
          phone: badPhone,
          fulfillment: 'pickup',
          items: [{ product_id: p1.id, qty: 1 }],
        }),
      });
      expect(bad.status).toBe(400);
    }

    // Pickup ignores address & delivery_zone, accepts +880 with spaces/dashes, merges duplicate items, ignores client unit_price
    const pickupRes = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.2' },
      body: JSON.stringify({
        customer_name: '  Amina Rahman  ',
        phone: '+880 1812-345678',
        fulfillment: 'pickup',
        delivery_zone: 'outside_dhaka',
        delivery_charge: 9999,
        address: 'Should be ignored',
        note: ' Evening pickup ',
        items: [
          { product_id: p1.id, qty: 2, unit_price: 1, name: 'Hacked' },
          { product_id: p1.id, qty: 1 },
          { product_id: p2.id, qty: 2, unit_price: 0 },
        ],
      }),
    });
    expect(pickupRes.status).toBe(201);
    const pickupJson = (await pickupRes.json()) as {
      order: { id: number; subtotal: number; delivery_charge: number; total: number };
    };
    // 3 * 1000 + 2 * 250 = 3500, delivery 0
    expect(pickupJson.order).toMatchObject({
      subtotal: 3500,
      delivery_charge: 0,
      total: 3500,
    });
    expect(pickupJson.order.id).toBeGreaterThan(0);

    const savedOrder = await env.DB
      .prepare('SELECT * FROM shop_order WHERE id = ?')
      .bind(pickupJson.order.id)
      .first<Record<string, unknown>>();
    expect(savedOrder).toMatchObject({
      status: 'new',
      customer_name: 'Amina Rahman',
      phone: '01812345678',
      fulfillment: 'pickup',
      delivery_zone: null,
      delivery_charge: 0,
      subtotal: 3500,
      address: null,
      note: 'Evening pickup',
      total: 3500,
      sale_id: null,
      delivery_txn_id: null,
    });

    const savedItems = await env.DB
      .prepare('SELECT * FROM shop_order_item WHERE order_id = ? ORDER BY id ASC')
      .bind(pickupJson.order.id)
      .all<Record<string, unknown>>();
    expect(savedItems.results).toHaveLength(2);
    expect(savedItems.results[0]).toMatchObject({
      product_id: p1.id,
      name: 'Uniform',
      qty: 3,
      unit_price: 1000,
    });
    expect(savedItems.results[1]).toMatchObject({
      product_id: p2.id,
      name: 'Belt',
      qty: 2,
      unit_price: 250,
    });

    // Stock is untouched
    const p1Db = await env.DB
      .prepare('SELECT stock_qty FROM product WHERE id = ?')
      .bind(p1.id)
      .first<{ stock_qty: number }>();
    expect(p1Db?.stock_qty).toBe(5);

    // Delivery inside Dhaka with 8801XXXXXXXXX phone format; client cannot override delivery_charge
    const deliveryRes = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.3' },
      body: JSON.stringify({
        customer_name: 'Kamal',
        phone: '8801912345678',
        fulfillment: 'delivery',
        delivery_zone: 'inside_dhaka',
        delivery_charge: 0,
        subtotal: 1,
        total: 1,
        address: 'House 12, Road 4, Dhanmondi',
        items: [{ product_id: p2.id, qty: 1 }],
      }),
    });
    expect(deliveryRes.status).toBe(201);
    const deliveryJson = (await deliveryRes.json()) as {
      order: { id: number; subtotal: number; delivery_charge: number; total: number };
    };
    expect(deliveryJson.order).toMatchObject({
      subtotal: 250,
      delivery_charge: 80,
      total: 330,
    });
    const deliveryDb = await env.DB
      .prepare(
        'SELECT phone, fulfillment, delivery_zone, delivery_charge, subtotal, total, address FROM shop_order WHERE id = ?',
      )
      .bind(deliveryJson.order.id)
      .first<Record<string, unknown>>();
    expect(deliveryDb).toEqual({
      phone: '01912345678',
      fulfillment: 'delivery',
      delivery_zone: 'inside_dhaka',
      delivery_charge: 80,
      subtotal: 250,
      total: 330,
      address: 'House 12, Road 4, Dhanmondi',
    });

    // Delivery outside Dhaka uses setting
    const outsideRes = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.9' },
      body: JSON.stringify({
        customer_name: 'Jamal',
        phone: '01612345678',
        fulfillment: 'delivery',
        delivery_zone: 'outside_dhaka',
        address: 'Sylhet',
        items: [{ product_id: p2.id, qty: 2 }],
      }),
    });
    expect(outsideRes.status).toBe(201);
    expect(await outsideRes.json()).toMatchObject({
      order: { subtotal: 500, delivery_charge: 140, total: 640 },
    });
  });

  it('returns 409 unavailable for missing, inactive, non-shop, or out-of-stock products (including merged duplicate lines)', async () => {
    const okRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Gloves',
        in_shop: true,
        cost_price: 200,
        sell_price: 500,
        stock_qty: 3,
      }),
    });
    const privateRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Hidden',
        in_shop: false,
        cost_price: 200,
        sell_price: 500,
        stock_qty: 10,
      }),
    });
    const { product: okProd } = (await okRes.json()) as { product: { id: number } };
    const { product: privateProd } = (await privateRes.json()) as { product: { id: number } };

    // Duplicate lines summing to 4 > stock_qty 3, plus private product, plus missing product
    const res = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.4' },
      body: JSON.stringify({
        customer_name: 'Test',
        phone: '01711111111',
        fulfillment: 'pickup',
        items: [
          { product_id: okProd.id, qty: 2 },
          { product_id: okProd.id, qty: 2 },
          { product_id: privateProd.id, qty: 1 },
          { product_id: 999999999, qty: 1 },
        ],
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'unavailable',
      details: { product_ids: [okProd.id, privateProd.id, 999999999] },
    });
  });

  it('treats non-empty website honeypot as 201 fake order without writing anything', async () => {
    const prodRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Sword',
        in_shop: true,
        cost_price: 500,
        sell_price: 1500,
        stock_qty: 5,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    const res = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.5' },
      body: JSON.stringify({
        customer_name: 'Bot',
        phone: '01711111111',
        fulfillment: 'pickup',
        items: [{ product_id: product.id, qty: 1 }],
        website: 'https://spam.example.com',
      }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ order: { id: 0, subtotal: 0, delivery_charge: 0, total: 0 } });

    const orderCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM shop_order').first<{ cnt: number }>();
    const attemptCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM order_attempt').first<{ cnt: number }>();
    expect(orderCount?.cnt).toBe(0);
    expect(attemptCount?.cnt).toBe(0);
  });

  it('throttles 6th order from the same IP within an hour with 429 too_many_orders', async () => {
    const prodRes = await adminApi('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Focus Pad',
        in_shop: true,
        cost_price: 300,
        sell_price: 700,
        stock_qty: 20,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    const payload = JSON.stringify({
      customer_name: 'Buyer',
      phone: '01722222222',
      fulfillment: 'pickup',
      items: [{ product_id: product.id, qty: 1 }],
    });

    for (let i = 0; i < 5; i++) {
      const r = await publicApi('/shop/orders', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.10' },
        body: payload,
      });
      expect(r.status).toBe(201);
    }

    const sixth = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.10' },
      body: payload,
    });
    expect(sixth.status).toBe(429);
    expect(await sixth.json()).toEqual({ error: 'too_many_orders' });

    // Different IP still works
    const otherIp = await publicApi('/shop/orders', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.11' },
      body: payload,
    });
    expect(otherIp.status).toBe(201);
  });
});
