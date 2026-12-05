import { z } from 'zod';
import { ApiError } from '../errors.js';
import { clientIdSchema, nowSqlUtc, parseZod } from './_common.js';
import { loadProductWithImages } from './products.js';

const createProductImageSchema = z.object({
  id: clientIdSchema.optional(),
});

const reorderProductImagesSchema = z.object({
  ids: z.array(z.number().int().positive()),
});

function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function formatImageDetail(row) {
  return {
    id: row.id,
    product_id: row.product_id,
    url: row.file_key ? `/api/shop/image/${row.file_key}` : null,
    sort_order: row.sort_order,
  };
}

async function createProductImage({ params, body: rawBody, db, ctx }) {
  const productId = parseId(params.id);
  if (!productId) throw new ApiError(404, 'not_found');

  const body = parseZod(createProductImageSchema, rawBody);

  return db.transaction('rw', [db.product, db.product_image, db.outbox], async () => {
    if (body.id !== undefined) {
      const existing = await db.product_image.get(body.id);
      if (existing) {
        return { image: formatImageDetail(existing) };
      }
    }

    const product = await db.product.get(productId);
    if (!product) {
      throw new ApiError(404, 'not_found');
    }

    const existingImages = await db.product_image.where('product_id').equals(productId).toArray();
    if (existingImages.length >= 6) {
      throw new ApiError(409, 'too_many_images');
    }

    const maxOrder = existingImages.reduce((m, im) => Math.max(m, im.sort_order), -1);
    const imgId = body.id ?? ctx.newId();
    const sortOrder = maxOrder + 1;

    const row = {
      id: imgId,
      product_id: productId,
      file_key: null,
      sort_order: sortOrder,
      created_at: nowSqlUtc(),
      _op: ctx.opId,
    };

    await db.product_image.add(row);
    await ctx.enqueue('POST', `/products/${productId}/images`, { id: imgId });

    return { image: formatImageDetail(row) };
  });
}

async function deleteProductImage({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction('rw', [db.product_image, db.outbox], async () => {
    const existing = await db.product_image.get(id);
    if (!existing) {
      throw new ApiError(404, 'not_found');
    }

    await db.product_image.delete(id);
    await ctx.enqueue('DELETE', `/product-images/${id}`, null);
    return { ok: true };
  });
}

async function reorderProductImages({ params, body: rawBody, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const body = parseZod(reorderProductImagesSchema, rawBody);

  return db.transaction('rw', [db.product, db.product_image, db.outbox], async () => {
    const product = await db.product.get(id);
    if (!product) {
      throw new ApiError(404, 'not_found');
    }

    const rows = await db.product_image.where('product_id').equals(id).toArray();
    const existingIds = new Set(rows.map((r) => r.id));
    const uniqueIncoming = new Set(body.ids);

    if (
      body.ids.length !== rows.length ||
      uniqueIncoming.size !== body.ids.length ||
      body.ids.some((imgId) => !existingIds.has(imgId))
    ) {
      throw new ApiError(400, 'validation');
    }

    for (let idx = 0; idx < body.ids.length; idx++) {
      await db.product_image.update(body.ids[idx], { sort_order: idx });
    }

    await ctx.enqueue('PUT', `/products/${id}/images/order`, { ids: body.ids });
    const updated = await loadProductWithImages(db, id);
    return { product: updated };
  });
}

export default [
  ['POST', '/products/:id/images', createProductImage],
  ['DELETE', '/product-images/:id', deleteProductImage],
  ['PUT', '/products/:id/images/order', reorderProductImages],
];
