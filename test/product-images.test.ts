import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SELF, env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { hashPassword } from '../worker/lib/auth';

let authCookie = '';

async function api(path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('Cookie', authCookie);
  const method = (init.method ?? 'GET').toUpperCase();
  if (
    (init.body || method === 'POST' || method === 'PUT' || method === 'DELETE') &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  return SELF.fetch(`https://example.com/api${path}`, { ...init, headers });
}

async function createProduct(name = 'Gallery Product') {
  const res = await api('/products', {
    method: 'POST',
    body: JSON.stringify({
      id: newId(),
      name_en: name,
      in_shop: true,
      cost_price: 200,
      sell_price: 500,
      stock_qty: 10,
    }),
  });
  expect(res.status).toBe(200);
  const { product } = (await res.json()) as { product: { id: number } };
  return product;
}

describe('product gallery routes', () => {
  beforeAll(async () => {
    const { hash, salt, iterations } = await hashPassword('dragonfist88');
    await env.DB
      .prepare(
        'INSERT OR REPLACE INTO admin_user (username, pass_hash, salt, iterations) VALUES (?, ?, ?, ?)',
      )
      .bind('gallery-admin', hash, salt, iterations)
      .run();

    const loginRes = await SELF.fetch('https://example.com/api/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'CF-Connecting-IP': '10.6.0.1',
      },
      body: JSON.stringify({ username: 'gallery-admin', password: 'dragonfist88' }),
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
      env.DB.prepare('DELETE FROM product_image'),
      env.DB.prepare('DELETE FROM product'),
    ]);
  });

  it('creates images idempotently, enforces 6-image limit, and returns 404 on missing product', async () => {
    const missing = await api('/products/999999999/images', {
      method: 'POST',
      body: JSON.stringify({ id: newId() }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'not_found' });

    const product = await createProduct('Bo Staff');

    const imgIds: number[] = [];
    for (let i = 0; i < 6; i++) {
      const id = newId();
      imgIds.push(id);
      const res = await api(`/products/${product.id}/images`, {
        method: 'POST',
        body: JSON.stringify({ id }),
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toEqual({
        image: {
          id,
          product_id: product.id,
          url: null,
          sort_order: i,
        },
      });
    }

    // Idempotent replay -> 200 same shape
    const replay = await api(`/products/${product.id}/images`, {
      method: 'POST',
      body: JSON.stringify({ id: imgIds[0] }),
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({
      image: {
        id: imgIds[0],
        product_id: product.id,
        url: null,
        sort_order: 0,
      },
    });

    // 7th image -> 409 too_many_images
    const seventh = await api(`/products/${product.id}/images`, {
      method: 'POST',
      body: JSON.stringify({ id: newId() }),
    });
    expect(seventh.status).toBe(409);
    expect(await seventh.json()).toEqual({ error: 'too_many_images' });
  });

  it('uploads PNG/JPEG/WebP, validates gif/empty/>2MB/404, keeps old R2 objects on replace & delete, and reorders', async () => {
    const product = await createProduct('Kung-Fu Uniform');
    const id1 = newId();
    const id2 = newId();
    const id3 = newId();

    await api(`/products/${product.id}/images`, { method: 'POST', body: JSON.stringify({ id: id1 }) });
    await api(`/products/${product.id}/images`, { method: 'POST', body: JSON.stringify({ id: id2 }) });
    await api(`/products/${product.id}/images`, { method: 'POST', body: JSON.stringify({ id: id3 }) });

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 8]);

    // Upload PNG to id1 -> ok
    const up1 = await api(`/product-images/${id1}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    });
    expect(up1.status).toBe(200);
    const up1Json = (await up1.json()) as {
      image: { id: number; product_id: number; url: string; sort_order: number };
    };
    expect(up1Json.image.url).toMatch(new RegExp(`^/api/shop/image/products/${product.id}-.+\\.png$`));
    const key1 = up1Json.image.url.replace('/api/shop/image/', '');
    expect(await env.PHOTOS.get(key1)).not.toBeNull();

    // Replace id1 with JPEG -> old R2 object NOT deleted
    const up1Replace = await api(`/product-images/${id1}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: jpgBytes,
    });
    expect(up1Replace.status).toBe(200);
    const up1ReplaceJson = (await up1Replace.json()) as { image: { url: string } };
    const key1New = up1ReplaceJson.image.url.replace('/api/shop/image/', '');
    expect(key1New).not.toBe(key1);
    expect(await env.PHOTOS.get(key1)).not.toBeNull();
    expect(await env.PHOTOS.get(key1New)).not.toBeNull();

    // Upload JPEG to id3 (id2 intentionally has no file yet)
    const up3 = await api(`/product-images/${id3}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/jpeg' },
      body: jpgBytes,
    });
    expect(up3.status).toBe(200);
    const up3Json = (await up3.json()) as { image: { url: string } };

    // Unsupported type (gif) -> 415
    const badType = await api(`/product-images/${id2}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/gif' },
      body: pngBytes,
    });
    expect(badType.status).toBe(415);
    expect(await badType.json()).toEqual({ error: 'unsupported_media_type' });

    // Empty body -> 400 validation
    const emptyBody = await api(`/product-images/${id2}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: new Uint8Array(0),
    });
    expect(emptyBody.status).toBe(400);
    expect(await emptyBody.json()).toMatchObject({ error: 'validation' });

    // > 2 MB -> 400 file_too_large
    const oversized = new Uint8Array(2 * 1024 * 1024 + 1);
    const tooBig = await api(`/product-images/${id2}/file`, {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: oversized,
    });
    expect(tooBig.status).toBe(400);
    expect(await tooBig.json()).toEqual({ error: 'file_too_large' });

    // Missing row -> 404
    const missingImg = await api('/product-images/999999999/file', {
      method: 'PUT',
      headers: { 'Content-Type': 'image/png' },
      body: pngBytes,
    });
    expect(missingImg.status).toBe(404);

    // Reorder: reject mismatched/duplicate IDs
    const badOrder = await api(`/products/${product.id}/images/order`, {
      method: 'PUT',
      body: JSON.stringify({ ids: [id1, id2] }),
    });
    expect(badOrder.status).toBe(400);

    const dupOrder = await api(`/products/${product.id}/images/order`, {
      method: 'PUT',
      body: JSON.stringify({ ids: [id1, id1, id2] }),
    });
    expect(dupOrder.status).toBe(400);

    // Reorder [id2, id3, id1] -> image_url skips null id2 and uses id3's url
    const orderRes = await api(`/products/${product.id}/images/order`, {
      method: 'PUT',
      body: JSON.stringify({ ids: [id2, id3, id1] }),
    });
    expect(orderRes.status).toBe(200);
    const orderJson = (await orderRes.json()) as {
      product: {
        image_url: string | null;
        images: Array<{ id: number; url: string | null; sort_order: number }>;
      };
    };
    expect(orderJson.product.image_url).toBe(up3Json.image.url);
    expect(orderJson.product.images).toEqual([
      { id: id2, url: null, sort_order: 0 },
      { id: id3, url: up3Json.image.url, sort_order: 1 },
      { id: id1, url: up1ReplaceJson.image.url, sort_order: 2 },
    ]);

    // Delete image row -> {ok:true}, keeps R2 object
    const delRes = await api(`/product-images/${id1}`, { method: 'DELETE' });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ ok: true });
    expect(await env.PHOTOS.get(key1New)).not.toBeNull();

    // Deleting again -> 404
    expect((await api(`/product-images/${id1}`, { method: 'DELETE' })).status).toBe(404);

    // Hard-delete product removes remaining image rows but keeps R2 objects
    const delProd = await api(`/products/${product.id}`, { method: 'DELETE' });
    expect(delProd.status).toBe(200);
    const leftRows = await env.DB
      .prepare('SELECT id FROM product_image WHERE product_id = ?')
      .bind(product.id)
      .all();
    expect(leftRows.results).toHaveLength(0);
    const key3 = up3Json.image.url.replace('/api/shop/image/', '');
    expect(await env.PHOTOS.get(key3)).not.toBeNull();
  });
});
