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

describe('products and sales routes', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('products-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.2.0.1',
      },
      body: JSON.stringify({ username: 'products-admin', password: 'dragonfist88' }),
    });
    expect(loginRes.status).toBe(200);
    authCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];
  });

  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM sale_item'),
      env.DB.prepare('DELETE FROM stock_move'),
      env.DB.prepare('DELETE FROM charge'),
      env.DB.prepare('DELETE FROM txn'),
      env.DB.prepare('DELETE FROM sale'),
      env.DB.prepare('DELETE FROM product'),
      env.DB.prepare('DELETE FROM fee_pause'),
      env.DB.prepare('DELETE FROM party'),
      env.DB.prepare('DELETE FROM student'),
    ]);
  });

  it('handles purchase stock-in posting txn out, partial-paid sale, and delete sale restoring stock', async () => {
    const prodRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Uniform',
        name_bn: 'পোশাক',
        cost_price: 500,
        sell_price: 900,
        stock_qty: 2,
        low_stock_at: 3,
      }),
    });
    expect(prodRes.status).toBe(200);
    const { product: createdProd } = (await prodRes.json()) as {
      product: { id: number; stock_qty: number; low_stock: boolean };
    };
    expect(createdProd.low_stock).toBe(true);

    // Purchase 5 more @ 550 => stock becomes 7, cost_price becomes 550, txn out 2750 category stock_purchase
    const purchaseRes = await api(`/products/${createdProd.id}/stock`, {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-02',
        qty: 5,
        reason: 'purchase',
        unit_cost: 550,
        method: 'cash',
        note: 'Restock uniforms',
      }),
    });
    expect(purchaseRes.status).toBe(200);
    const { product: afterPurchase } = (await purchaseRes.json()) as {
      product: { stock_qty: number; cost_price: number; low_stock: boolean };
    };
    expect(afterPurchase.stock_qty).toBe(7);
    expect(afterPurchase.cost_price).toBe(550);
    expect(afterPurchase.low_stock).toBe(false);

    const txnsRes = await api('/txns?category=stock_purchase');
    const txnsBody = (await txnsRes.json()) as {
      items: Array<{ direction: string; amount: number; category: string }>;
    };
    expect(txnsBody.items).toHaveLength(1);
    expect(txnsBody.items[0]).toMatchObject({
      direction: 'out',
      amount: 2750,
      category: 'stock_purchase',
    });

    // Create customer party
    const partyRes = await api('/parties', {
      method: 'POST',
      body: JSON.stringify({ kind: 'customer', name: 'Rafi' }),
    });
    const { party } = (await partyRes.json()) as { party: { id: number; balance: number } };

    // Sale of 3 uniforms @ 900 = 2700, paid 1000 => stock drops to 4, party balance becomes 1700
    const saleRes = await api('/sales', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-05',
        party_id: party.id,
        items: [{ product_id: createdProd.id, qty: 3, unit_price: 900 }],
        paid: 1000,
        method: 'bkash',
        note: 'Partial payment',
      }),
    });
    expect(saleRes.status).toBe(200);
    const { sale } = (await saleRes.json()) as {
      sale: { id: number; total: number; paid: number; items: Array<{ qty: number }> };
    };
    expect(sale.total).toBe(2700);
    expect(sale.paid).toBe(1000);
    expect(sale.items[0].qty).toBe(3);

    const partyAfterSale = await (await api(`/parties/${party.id}/statement`)).json() as {
      party: { balance: number };
      entries: Array<{ type: string; id: number; sale_id: number | null }>;
    };
    expect(partyAfterSale.party.balance).toBe(1700);

    // Linked charge and txn cannot be deleted directly (409 linked_to_sale)
    const chargeEntry = partyAfterSale.entries.find((e) => e.type === 'charge')!;
    const txnEntry = partyAfterSale.entries.find((e) => e.type === 'txn')!;
    expect((await api(`/charges/${chargeEntry.id}`, { method: 'DELETE' })).status).toBe(409);
    expect((await api(`/txns/${txnEntry.id}`, { method: 'DELETE' })).status).toBe(409);

    // Delete sale -> restores stock to 7 and cascades charge & txn
    const delSaleRes = await api(`/sales/${sale.id}`, { method: 'DELETE' });
    expect(delSaleRes.status).toBe(200);

    const prodsAfterDel = (await (await api('/products')).json()) as {
      items: Array<{ id: number; stock_qty: number }>;
    };
    expect(prodsAfterDel.items[0].stock_qty).toBe(7);

    const partyAfterDel = (await (await api(`/parties/${party.id}/statement`)).json()) as {
      party: { balance: number };
      entries: unknown[];
    };
    expect(partyAfterDel.party.balance).toBe(0);
    expect(partyAfterDel.entries).toHaveLength(0);
  });

  it('rejects insufficient_stock and walk_in_must_pay_full', async () => {
    const prodRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Belt',
        cost_price: 100,
        sell_price: 250,
        stock_qty: 2,
      }),
    });
    const { product } = (await prodRes.json()) as { product: { id: number } };

    // Insufficient stock
    const lowRes = await api('/sales', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-05',
        party_id: null,
        items: [{ product_id: product.id, qty: 5, unit_price: 250 }],
        paid: 1250,
        method: 'cash',
      }),
    });
    expect(lowRes.status).toBe(400);
    expect(await lowRes.json()).toEqual({
      error: 'insufficient_stock',
      details: [product.id],
    });

    // Walk-in must pay full
    const walkInRes = await api('/sales', {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-05-05',
        party_id: null,
        items: [{ product_id: product.id, qty: 1, unit_price: 250 }],
        paid: 100,
        method: 'cash',
      }),
    });
    expect(walkInRes.status).toBe(400);
    expect(await walkInRes.json()).toEqual({ error: 'walk_in_must_pay_full' });

    // Soft-delete product that has stock moves vs hard-delete product without moves
    await api(`/products/${product.id}/stock`, {
      method: 'POST',
      body: JSON.stringify({ date: '2026-05-05', qty: 1, reason: 'adjust' }),
    });
    const delWithMoves = await api(`/products/${product.id}`, { method: 'DELETE' });
    expect(delWithMoves.status).toBe(200);

    const inactiveList = (await (await api('/products?active=0')).json()) as {
      items: Array<{ id: number; active: boolean }>;
    };
    expect(inactiveList.items).toHaveLength(1);
    expect(inactiveList.items[0]).toMatchObject({ id: product.id, active: false });
  });

  it('handles description, in_shop, image upload/replace/validation, and R2 cleanup on delete vs archive', async () => {
    const createRes = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Nunchaku',
        description: '  Foam practice nunchaku  ',
        in_shop: true,
        cost_price: 200,
        sell_price: 450,
        stock_qty: 5,
      }),
    });
    expect(createRes.status).toBe(200);
    const { product } = (await createRes.json()) as {
      product: {
        id: number;
        description: string | null;
        in_shop: boolean;
        image_url: string | null;
      };
    };
    expect(product.description).toBe('Foam practice nunchaku');
    expect(product.in_shop).toBe(true);
    expect(product.image_url).toBeNull();

    // PNG upload ok
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const up1 = await api(`/products/${product.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    });
    expect(up1.status).toBe(200);
    const up1Body = (await up1.json()) as { product: { image_url: string | null } };
    expect(up1Body.product.image_url).toMatch(/^\/api\/shop\/image\/products\//);
    const key1 = up1Body.product.image_url!.replace('/api/shop/image/', '');
    expect(await env.PHOTOS.get(key1)).not.toBeNull();

    // Replace with JPEG deletes old object
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8]);
    const up2 = await api(`/products/${product.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: jpgBytes,
    });
    expect(up2.status).toBe(200);
    const up2Body = (await up2.json()) as { product: { image_url: string | null } };
    expect(up2Body.product.image_url).not.toBe(up1Body.product.image_url);
    const key2 = up2Body.product.image_url!.replace('/api/shop/image/', '');
    expect(await env.PHOTOS.get(key1)).toBeNull();
    expect(await env.PHOTOS.get(key2)).not.toBeNull();

    // Unsupported image type (gif) -> 415
    const badType = await api(`/products/${product.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/gif' },
      body: jpgBytes,
    });
    expect(badType.status).toBe(415);
    expect(await badType.json()).toEqual({ error: 'unsupported_media_type' });

    // Empty body -> 400 validation
    const emptyRes = await api(`/products/${product.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array(0),
    });
    expect(emptyRes.status).toBe(400);
    expect(await emptyRes.json()).toMatchObject({ error: 'validation' });

    // > 2 MB -> 400 file_too_large
    const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
    const tooBig = await api(`/products/${product.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: oversized,
    });
    expect(tooBig.status).toBe(400);
    expect(await tooBig.json()).toEqual({ error: 'file_too_large' });

    // Missing product -> 404
    const missing = await api('/products/999999999/image', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    });
    expect(missing.status).toBe(404);

    // Hard-delete removes R2 image
    const delHard = await api(`/products/${product.id}`, { method: 'DELETE' });
    expect(delHard.status).toBe(200);
    expect(await env.PHOTOS.get(key2)).toBeNull();

    // Archive (product with stock move) keeps R2 image
    const p2Res = await api('/products', {
      method: 'POST',
      body: JSON.stringify({
        name_en: 'Archived Sword',
        cost_price: 500,
        sell_price: 1000,
        stock_qty: 1,
      }),
    });
    const { product: p2 } = (await p2Res.json()) as { product: { id: number } };
    const p2Up = await api(`/products/${p2.id}/image`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/webp' },
      body: pngBytes,
    });
    const p2Body = (await p2Up.json()) as { product: { image_url: string } };
    const p2Key = p2Body.product.image_url.replace('/api/shop/image/', '');
    await api(`/products/${p2.id}/stock`, {
      method: 'POST',
      body: JSON.stringify({ date: '2026-05-05', qty: 1, reason: 'adjust' }),
    });
    await api(`/products/${p2.id}`, { method: 'DELETE' });
    expect(await env.PHOTOS.get(p2Key)).not.toBeNull();
  });
});
