import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { normalize, setupParity } from './helpers/parity';

let s: Awaited<ReturnType<typeof setupParity>>;

async function clearData() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sale_item'),
    env.DB.prepare('DELETE FROM stock_move'),
    env.DB.prepare('DELETE FROM charge'),
    env.DB.prepare('DELETE FROM txn'),
    env.DB.prepare('DELETE FROM sale'),
    env.DB.prepare('DELETE FROM product_image'),
    env.DB.prepare('DELETE FROM product'),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('parity: product gallery images', () => {
  beforeAll(async () => {
    s = await setupParity('parity-product-images-admin');
  });

  beforeEach(async () => {
    await clearData();
  });

  it('matches server on create, idempotency, 6-limit, reorder, delete, and product shape', async () => {
    const prodId = newId();
    await s.server('POST', '/products', {
      id: prodId,
      name_en: 'Nunchaku',
      in_shop: true,
      cost_price: 200,
      sell_price: 500,
      stock_qty: 5,
    });

    const l = await s.local();

    // File upload is network-only
    expect((await l.handle('PUT', '/product-images/1/file', {})).matched).toBe(false);

    // Missing product -> 404 on both
    await s.expectSame(l, 'POST', '/products/999999999/images', { id: newId() });
    await s.expectSame(l, 'PUT', '/products/999999999/images/order', { ids: [] });

    // Create 6 images (201 on server vs local handler directly)
    const imgIds: number[] = [];
    for (let i = 0; i < 6; i++) {
      const id = newId();
      imgIds.push(id);
      const srvRes = await s.server('POST', `/products/${prodId}/images`, { id });
      expect(srvRes.status).toBe(201);
      const locRes = await l.handle('POST', `/products/${prodId}/images`, { id });
      expect(locRes.matched).toBe(true);
      expect(normalize(locRes.data)).toEqual(normalize(srvRes.json));
    }

    // 7th image -> 409 too_many_images on both
    await s.expectSame(l, 'POST', `/products/${prodId}/images`, { id: newId() });

    // Pulled replica: idempotent 200 replay, reorder, validation, delete
    const pulled = await s.local();
    await s.expectSame(pulled, 'POST', `/products/${prodId}/images`, { id: imgIds[0] });
    await s.expectSame(pulled, 'GET', '/products');

    // Invalid reorder (subset / duplicate)
    await s.expectSame(pulled, 'PUT', `/products/${prodId}/images/order`, {
      ids: imgIds.slice(0, 5),
    });
    await s.expectSame(pulled, 'PUT', `/products/${prodId}/images/order`, {
      ids: [imgIds[0], imgIds[0], imgIds[2], imgIds[3], imgIds[4], imgIds[5]],
    });

    // Valid reorder (reverse order)
    const reversed = imgIds.slice().reverse();
    await s.expectSame(pulled, 'PUT', `/products/${prodId}/images/order`, { ids: reversed });
    await s.expectSame(pulled, 'GET', '/products');

    // Delete one image + 404 repeat
    await s.expectSame(pulled, 'DELETE', `/product-images/${imgIds[2]}`);
    await s.expectSame(pulled, 'DELETE', `/product-images/${imgIds[2]}`);
    await s.expectSame(pulled, 'GET', '/products');

    // Hard-delete product removes remaining product_image rows locally too
    await s.expectSame(pulled, 'DELETE', `/products/${prodId}`);
    expect(await pulled.db.product_image.where('product_id').equals(prodId).count()).toBe(0);
  });
});
