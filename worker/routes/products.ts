import { Hono } from 'hono';
import { z } from 'zod';
import { newId } from '../../shared/ids';
import type { AppEnv } from '../env';
import { isDate } from '../lib/dates';
import { clientIdSchema, err, parse } from '../lib/http';
import { buildTrashPayload, fmtTrashAmount, trashStatement } from '../lib/trash';

const r = new Hono<AppEnv>();

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_MIME_TO_EXT: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

const dateSchema = z.string().refine(isDate, 'Invalid date');
const methodSchema = z.enum(['cash', 'bkash', 'nagad', 'bank']);
const activeFilterSchema = z.enum(['1', '0', 'all']);

const createProductSchema = z.object({
  id: clientIdSchema.optional(),
  name_en: z.string().trim().min(1),
  name_bn: z.string().trim().nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  in_shop: z.boolean().default(false),
  cost_price: z.number().int().nonnegative(),
  sell_price: z.number().int().nonnegative(),
  stock_qty: z.number().int().nonnegative().default(0),
  low_stock_at: z.number().int().nonnegative().default(0),
});

const updateProductSchema = z.object({
  name_en: z.string().trim().min(1).optional(),
  name_bn: z.string().trim().nullable().optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  in_shop: z.boolean().optional(),
  cost_price: z.number().int().nonnegative().optional(),
  sell_price: z.number().int().nonnegative().optional(),
  low_stock_at: z.number().int().nonnegative().optional(),
  active: z.boolean().optional(),
});

const createProductImageSchema = z.object({
  id: clientIdSchema.optional(),
});

const reorderProductImagesSchema = z.object({
  ids: z.array(z.number().int().positive()),
});

const stockMoveSchema = z
  .object({
    txn_id: clientIdSchema.optional(),
    date: dateSchema,
    qty: z.number().int(),
    reason: z.enum(['purchase', 'adjust']),
    unit_cost: z.number().int().nonnegative().optional(),
    method: methodSchema.default('cash'),
    note: z.string().trim().nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.reason === 'purchase' && val.qty <= 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['qty'],
        message: 'Purchase qty must be positive',
      });
    }
    if (val.reason === 'adjust' && val.qty === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['qty'],
        message: 'Adjust qty cannot be zero',
      });
    }
  });

const createSaleSchema = z.object({
  id: clientIdSchema.optional(),
  charge_id: clientIdSchema.optional(),
  txn_id: clientIdSchema.optional(),
  date: dateSchema,
  party_id: z.number().int().positive().nullable().optional(),
  items: z
    .array(
      z.object({
        product_id: z.number().int().positive(),
        qty: z.number().int().positive(),
        unit_price: z.number().int().nonnegative(),
      }),
    )
    .min(1),
  paid: z.number().int().nonnegative(),
  method: methodSchema.default('cash'),
  note: z.string().trim().nullable().optional(),
});

interface ProductRow {
  id: number;
  name_en: string;
  name_bn: string | null;
  description: string | null;
  in_shop: number;
  cost_price: number;
  sell_price: number;
  stock_qty: number;
  low_stock_at: number;
  active: number;
}

interface ProductImageRow {
  id: number;
  product_id: number;
  file_key: string | null;
  sort_order: number;
}

interface SaleRow {
  id: number;
  date: string;
  party_id: number | null;
  party_name: string | null;
  total: number;
  paid: number;
  note: string | null;
}

interface SaleItemJoinedRow {
  sale_id: number;
  product_id: number;
  name_en: string;
  name_bn: string | null;
  qty: number;
  unit_price: number;
}

const CHUNK_SIZE = 90;

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeNullable(val: string | null | undefined): string | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function productImageUrl(fileKey: string | null): string | null {
  return fileKey ? `/api/shop/image/${fileKey}` : null;
}

function formatProductImage(row: ProductImageRow) {
  return {
    id: row.id,
    url: productImageUrl(row.file_key),
    sort_order: row.sort_order,
  };
}

function formatProductImageDetail(row: ProductImageRow) {
  return {
    id: row.id,
    product_id: row.product_id,
    url: productImageUrl(row.file_key),
    sort_order: row.sort_order,
  };
}

function toProduct(row: ProductRow, imageRows: ProductImageRow[] = []) {
  const images = imageRows.map(formatProductImage);
  const imageUrl = images.find((im) => im.url !== null)?.url ?? null;
  return {
    id: row.id,
    name_en: row.name_en,
    name_bn: row.name_bn,
    description: row.description,
    in_shop: Boolean(row.in_shop),
    image_url: imageUrl,
    images,
    cost_price: row.cost_price,
    sell_price: row.sell_price,
    stock_qty: row.stock_qty,
    low_stock_at: row.low_stock_at,
    active: Boolean(row.active),
    low_stock: row.stock_qty <= row.low_stock_at,
  };
}

async function loadProduct(db: D1Database, id: number): Promise<ProductRow | null> {
  return db
    .prepare(
      `SELECT id, name_en, name_bn, description, in_shop, cost_price, sell_price, stock_qty, low_stock_at, active
       FROM product
       WHERE id = ?`,
    )
    .bind(id)
    .first<ProductRow>();
}

async function loadProductImagesMap(
  db: D1Database,
  productIds: number[],
): Promise<Map<number, ProductImageRow[]>> {
  const map = new Map<number, ProductImageRow[]>();
  for (let i = 0; i < productIds.length; i += CHUNK_SIZE) {
    const chunk = productIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(
        `SELECT id, product_id, file_key, sort_order
         FROM product_image
         WHERE product_id IN (${placeholders})
         ORDER BY sort_order ASC, id ASC`,
      )
      .bind(...chunk)
      .all<ProductImageRow>();
    for (const row of results) {
      const list = map.get(row.product_id) ?? [];
      list.push(row);
      map.set(row.product_id, list);
    }
  }
  return map;
}

async function loadProductWithImages(db: D1Database, id: number) {
  const row = await loadProduct(db, id);
  if (!row) return null;
  const imagesMap = await loadProductImagesMap(db, [id]);
  return toProduct(row, imagesMap.get(id) ?? []);
}

async function loadSaleItemsMap(
  db: D1Database,
  saleIds: number[],
): Promise<Map<number, Array<Omit<SaleItemJoinedRow, 'sale_id'>>>> {
  const map = new Map<number, Array<Omit<SaleItemJoinedRow, 'sale_id'>>>();
  for (let i = 0; i < saleIds.length; i += CHUNK_SIZE) {
    const chunk = saleIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(
        `SELECT si.sale_id, si.product_id, pr.name_en, pr.name_bn, si.qty, si.unit_price
         FROM sale_item si
         JOIN product pr ON pr.id = si.product_id
         WHERE si.sale_id IN (${placeholders})
         ORDER BY si.id ASC`,
      )
      .bind(...chunk)
      .all<SaleItemJoinedRow>();
    for (const row of results) {
      const list = map.get(row.sale_id) ?? [];
      list.push({
        product_id: row.product_id,
        name_en: row.name_en,
        name_bn: row.name_bn,
        qty: row.qty,
        unit_price: row.unit_price,
      });
      map.set(row.sale_id, list);
    }
  }
  return map;
}

async function loadSale(db: D1Database, saleId: number) {
  const saleRow = await db
    .prepare(
      `SELECT
         s.id,
         s.date,
         s.party_id,
         p.name AS party_name,
         s.total,
         COALESCE((SELECT SUM(t.amount) FROM txn t WHERE t.sale_id = s.id AND t.direction = 'in'), 0) AS paid,
         s.note
       FROM sale s
       LEFT JOIN party p ON p.id = s.party_id
       WHERE s.id = ?`,
    )
    .bind(saleId)
    .first<SaleRow>();
  if (!saleRow) return null;
  const itemsMap = await loadSaleItemsMap(db, [saleId]);
  return {
    id: saleRow.id,
    date: saleRow.date,
    party_id: saleRow.party_id,
    party_name: saleRow.party_name,
    total: saleRow.total,
    paid: Number(saleRow.paid) || 0,
    note: saleRow.note,
    items: itemsMap.get(saleId) ?? [],
  };
}

r.get('/products', async (c) => {
  const rawActive = (c.req.query('active') ?? '1').trim() || '1';
  const activeFilter = parse(activeFilterSchema, rawActive);

  let where = '';
  if (activeFilter === '1') where = 'WHERE active = 1';
  else if (activeFilter === '0') where = 'WHERE active = 0';

  const { results } = await c.env.DB
    .prepare(
      `SELECT id, name_en, name_bn, description, in_shop, cost_price, sell_price, stock_qty, low_stock_at, active
       FROM product
       ${where}
       ORDER BY name_en ASC, id ASC`,
    )
    .all<ProductRow>();

  const imagesMap = await loadProductImagesMap(
    c.env.DB,
    results.map((p) => p.id),
  );
  return c.json({ items: results.map((p) => toProduct(p, imagesMap.get(p.id) ?? [])) });
});

r.post('/products', async (c) => {
  const body = parse(createProductSchema, await c.req.json().catch(() => null));
  if (body.id !== undefined) {
    const existing = await loadProductWithImages(c.env.DB, body.id);
    if (existing) {
      return c.json({ product: existing });
    }
  }

  const id = body.id ?? newId();
  const nameBn = normalizeNullable(body.name_bn);
  const description = normalizeNullable(body.description);
  const inShop = body.in_shop ? 1 : 0;

  await c.env.DB
    .prepare(
      `INSERT INTO product (id, name_en, name_bn, description, image_key, in_shop, cost_price, sell_price, stock_qty, low_stock_at, active)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 1)`,
    )
    .bind(
      id,
      body.name_en,
      nameBn,
      description,
      inShop,
      body.cost_price,
      body.sell_price,
      body.stock_qty,
      body.low_stock_at,
    )
    .run();

  const product = await loadProductWithImages(c.env.DB, id);
  return c.json({ product: product! });
});

r.put('/products/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const body = parse(updateProductSchema, await c.req.json().catch(() => null));
  const existing = await loadProduct(c.env.DB, id);
  if (!existing) return err(c, 404, 'not_found');

  const nameEn = body.name_en ?? existing.name_en;
  const nameBn = body.name_bn !== undefined ? normalizeNullable(body.name_bn) : existing.name_bn;
  const description =
    body.description !== undefined ? normalizeNullable(body.description) : existing.description;
  const inShop = body.in_shop !== undefined ? (body.in_shop ? 1 : 0) : existing.in_shop;
  const costPrice = body.cost_price ?? existing.cost_price;
  const sellPrice = body.sell_price ?? existing.sell_price;
  const lowStockAt = body.low_stock_at ?? existing.low_stock_at;
  const active = body.active !== undefined ? (body.active ? 1 : 0) : existing.active;

  await c.env.DB
    .prepare(
      `UPDATE product
       SET name_en = ?, name_bn = ?, description = ?, in_shop = ?, cost_price = ?, sell_price = ?, low_stock_at = ?, active = ?
       WHERE id = ?`,
    )
    .bind(nameEn, nameBn, description, inShop, costPrice, sellPrice, lowStockAt, active, id)
    .run();

  const updated = await loadProductWithImages(c.env.DB, id);
  return c.json({ product: updated! });
});

r.post('/products/:id/images', async (c) => {
  const productId = parseId(c.req.param('id'));
  if (!productId) return err(c, 404, 'not_found');

  const body = parse(createProductImageSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  if (body.id !== undefined) {
    const existing = await db
      .prepare('SELECT id, product_id, file_key, sort_order FROM product_image WHERE id = ?')
      .bind(body.id)
      .first<ProductImageRow>();
    if (existing) {
      return c.json({ image: formatProductImageDetail(existing) }, 200);
    }
  }

  const product = await db
    .prepare('SELECT id FROM product WHERE id = ?')
    .bind(productId)
    .first<{ id: number }>();
  if (!product) return err(c, 404, 'not_found');

  const stats = await db
    .prepare(
      'SELECT COUNT(*) AS cnt, COALESCE(MAX(sort_order), -1) AS max_order FROM product_image WHERE product_id = ?',
    )
    .bind(productId)
    .first<{ cnt: number; max_order: number }>();

  const count = Number(stats?.cnt ?? 0);
  if (count >= 6) {
    return err(c, 409, 'too_many_images');
  }

  const imgId = body.id ?? newId();
  const sortOrder = Number(stats?.max_order ?? -1) + 1;

  await db
    .prepare('INSERT INTO product_image (id, product_id, file_key, sort_order) VALUES (?, ?, NULL, ?)')
    .bind(imgId, productId, sortOrder)
    .run();

  return c.json(
    {
      image: {
        id: imgId,
        product_id: productId,
        url: null,
        sort_order: sortOrder,
      },
    },
    201,
  );
});

r.put('/product-images/:id/file', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const contentType = (c.req.header('Content-Type') || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = IMAGE_MIME_TO_EXT[contentType];
  if (!ext) {
    return err(c, 415, 'unsupported_media_type');
  }

  const existing = await c.env.DB
    .prepare('SELECT id, product_id, file_key, sort_order FROM product_image WHERE id = ?')
    .bind(id)
    .first<ProductImageRow>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const buf = await c.req.arrayBuffer();
  if (buf.byteLength === 0) {
    return err(c, 400, 'validation');
  }
  if (buf.byteLength > MAX_IMAGE_BYTES) {
    return err(c, 400, 'file_too_large');
  }

  const key = `products/${existing.product_id}-${crypto.randomUUID()}.${ext}`;
  await c.env.PHOTOS.put(key, buf, {
    httpMetadata: { contentType },
  });
  await c.env.DB.prepare('UPDATE product_image SET file_key = ? WHERE id = ?').bind(key, id).run();

  return c.json({
    image: formatProductImageDetail({
      ...existing,
      file_key: key,
    }),
  });
});

r.delete('/product-images/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM product_image WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; product_id: number }>();
  if (!existing) {
    return err(c, 404, 'not_found');
  }

  const product = await c.env.DB
    .prepare('SELECT name_en FROM product WHERE id = ?')
    .bind(existing.product_id)
    .first<{ name_en: string }>();
  const label = product ? `Product photo - ${product.name_en}` : `Product photo #${existing.id}`;

  await c.env.DB.batch([
    trashStatement(c.env.DB, {
      kind: 'product_image',
      label,
      payload: buildTrashPayload({ product_image: [existing] }),
    }),
    c.env.DB.prepare('DELETE FROM product_image WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

r.put('/products/:id/images/order', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const body = parse(reorderProductImagesSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  const product = await loadProduct(db, id);
  if (!product) return err(c, 404, 'not_found');

  const { results: rows } = await db
    .prepare('SELECT id FROM product_image WHERE product_id = ?')
    .bind(id)
    .all<{ id: number }>();

  const existingIds = new Set(rows.map((r) => r.id));
  const uniqueIncoming = new Set(body.ids);
  if (
    body.ids.length !== rows.length ||
    uniqueIncoming.size !== body.ids.length ||
    body.ids.some((imgId) => !existingIds.has(imgId))
  ) {
    return err(c, 400, 'validation');
  }

  if (body.ids.length > 0) {
    await db.batch(
      body.ids.map((imgId, idx) =>
        db
          .prepare('UPDATE product_image SET sort_order = ? WHERE id = ? AND product_id = ?')
          .bind(idx, imgId, id),
      ),
    );
  }

  const updated = await loadProductWithImages(db, id);
  return c.json({ product: updated! });
});

r.delete('/products/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM product WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; name_en: string }>();
  if (!existing) return err(c, 404, 'not_found');

  const refs = await c.env.DB
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM stock_move WHERE product_id = ?) AS has_moves,
         EXISTS(SELECT 1 FROM sale_item WHERE product_id = ?) AS has_sales`,
    )
    .bind(id, id)
    .first<{ has_moves: number; has_sales: number }>();

  if (refs && (refs.has_moves || refs.has_sales)) {
    await c.env.DB.prepare('UPDATE product SET active = 0 WHERE id = ?').bind(id).run();
  } else {
    const { results: imageRows } = await c.env.DB
      .prepare('SELECT * FROM product_image WHERE product_id = ?')
      .bind(id)
      .all<Record<string, unknown>>();

    const payload = buildTrashPayload({
      product: [existing],
      product_image: imageRows,
    });

    await c.env.DB.batch([
      trashStatement(c.env.DB, {
        kind: 'product',
        label: `Product ${existing.name_en}`,
        payload,
      }),
      c.env.DB.prepare('DELETE FROM product_image WHERE product_id = ?').bind(id),
      c.env.DB.prepare('DELETE FROM product WHERE id = ?').bind(id),
    ]);
  }

  return c.json({ ok: true });
});

r.post('/products/:id/stock', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const body = parse(stockMoveSchema, await c.req.json().catch(() => null));
  const existing = await loadProduct(c.env.DB, id);
  if (!existing) return err(c, 404, 'not_found');

  if (body.reason === 'purchase' && body.txn_id !== undefined) {
    const existingTxn = await c.env.DB
      .prepare('SELECT id FROM txn WHERE id = ?')
      .bind(body.txn_id)
      .first<{ id: number }>();
    if (existingTxn) {
      const current = await loadProductWithImages(c.env.DB, id);
      return c.json({ product: current! });
    }
  }

  const note = normalizeNullable(body.note);
  const stmts: D1PreparedStatement[] = [];

  if (body.reason === 'purchase') {
    const unitCost = body.unit_cost ?? existing.cost_price;
    const totalCost = body.qty * unitCost;
    stmts.push(
      c.env.DB
        .prepare('UPDATE product SET stock_qty = stock_qty + ?, cost_price = ? WHERE id = ?')
        .bind(body.qty, unitCost, id),
      c.env.DB
        .prepare(
          `INSERT INTO stock_move (id, product_id, date, qty_delta, reason, unit_cost, sale_id, note)
           VALUES (?, ?, ?, ?, 'purchase', ?, NULL, ?)`,
        )
        .bind(newId(), id, body.date, body.qty, unitCost, note),
    );
    if (totalCost > 0) {
      stmts.push(
        c.env.DB
          .prepare(
            `INSERT INTO txn (id, date, direction, amount, category, method, party_id, sale_id, note)
             VALUES (?, ?, 'out', ?, 'stock_purchase', ?, NULL, NULL, ?)`,
          )
          .bind(body.txn_id ?? newId(), body.date, totalCost, body.method, note),
      );
    }
  } else {
    stmts.push(
      c.env.DB
        .prepare('UPDATE product SET stock_qty = stock_qty + ? WHERE id = ?')
        .bind(body.qty, id),
      c.env.DB
        .prepare(
          `INSERT INTO stock_move (id, product_id, date, qty_delta, reason, unit_cost, sale_id, note)
           VALUES (?, ?, ?, ?, 'adjust', 0, NULL, ?)`,
        )
        .bind(newId(), id, body.date, body.qty, note),
    );
  }

  await c.env.DB.batch(stmts);
  const updated = await loadProductWithImages(c.env.DB, id);
  return c.json({ product: updated! });
});

r.get('/products/:id/moves', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await loadProduct(c.env.DB, id);
  if (!existing) return err(c, 404, 'not_found');

  const { results } = await c.env.DB
    .prepare(
      `SELECT id, date, qty_delta, reason, unit_cost, sale_id, note
       FROM stock_move
       WHERE product_id = ?
       ORDER BY date DESC, id DESC`,
    )
    .bind(id)
    .all<{
      id: number;
      date: string;
      qty_delta: number;
      reason: 'purchase' | 'sale' | 'adjust';
      unit_cost: number;
      sale_id: number | null;
      note: string | null;
    }>();

  return c.json({ items: results });
});

r.get('/sales', async (c) => {
  const rawFrom = (c.req.query('from') ?? '').trim();
  const rawTo = (c.req.query('to') ?? '').trim();

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (rawFrom !== '') {
    conditions.push('s.date >= ?');
    params.push(parse(dateSchema, rawFrom));
  }
  if (rawTo !== '') {
    conditions.push('s.date <= ?');
    params.push(parse(dateSchema, rawTo));
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const { results: sales } = await c.env.DB
    .prepare(
      `SELECT
         s.id,
         s.date,
         s.party_id,
         p.name AS party_name,
         s.total,
         COALESCE((SELECT SUM(t.amount) FROM txn t WHERE t.sale_id = s.id AND t.direction = 'in'), 0) AS paid,
         s.note
       FROM sale s
       LEFT JOIN party p ON p.id = s.party_id
       ${where}
       ORDER BY s.date DESC, s.id DESC`,
    )
    .bind(...params)
    .all<SaleRow>();

  const itemsMap = await loadSaleItemsMap(
    c.env.DB,
    sales.map((s) => s.id),
  );

  const items = sales.map((s) => ({
    id: s.id,
    date: s.date,
    party_id: s.party_id,
    party_name: s.party_name,
    total: s.total,
    paid: Number(s.paid) || 0,
    note: s.note,
    items: itemsMap.get(s.id) ?? [],
  }));

  return c.json({ items });
});

r.post('/sales', async (c) => {
  const body = parse(createSaleSchema, await c.req.json().catch(() => null));
  const db = c.env.DB;

  if (body.id !== undefined) {
    const existingSale = await loadSale(db, body.id);
    if (existingSale) {
      return c.json({ sale: existingSale });
    }
  }

  const partyId = body.party_id ?? null;
  const note = normalizeNullable(body.note);

  const total = body.items.reduce((sum, item) => sum + item.qty * item.unit_price, 0);
  if (body.paid > total) {
    return err(c, 400, 'validation', { paid: ['Paid amount cannot exceed total'] });
  }
  if (partyId === null && body.paid !== total) {
    return err(c, 400, 'walk_in_must_pay_full');
  }

  if (partyId !== null) {
    const party = await db
      .prepare('SELECT id FROM party WHERE id = ?')
      .bind(partyId)
      .first<{ id: number }>();
    if (!party) return err(c, 404, 'not_found');
  }

  const qtyByProduct = new Map<number, number>();
  for (const item of body.items) {
    qtyByProduct.set(item.product_id, (qtyByProduct.get(item.product_id) ?? 0) + item.qty);
  }

  const uniqueProductIds = Array.from(qtyByProduct.keys());
  const productMap = new Map<number, ProductRow>();
  for (let i = 0; i < uniqueProductIds.length; i += CHUNK_SIZE) {
    const chunk = uniqueProductIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const { results } = await db
      .prepare(
        `SELECT id, name_en, name_bn, description, in_shop, cost_price, sell_price, stock_qty, low_stock_at, active
         FROM product
         WHERE id IN (${placeholders})`,
      )
      .bind(...chunk)
      .all<ProductRow>();
    for (const row of results) {
      productMap.set(row.id, row);
    }
  }

  const missingIds = uniqueProductIds.filter((id) => !productMap.has(id));
  if (missingIds.length > 0) {
    return err(c, 404, 'not_found', { missing_product_ids: missingIds });
  }

  const insufficientIds = uniqueProductIds.filter(
    (id) => productMap.get(id)!.stock_qty < qtyByProduct.get(id)!,
  );
  if (insufficientIds.length > 0) {
    return err(c, 400, 'insufficient_stock', insufficientIds);
  }

  const saleId = body.id ?? newId();
  const chargeId = body.charge_id ?? newId();
  const txnId = body.txn_id ?? newId();

  const stmts: D1PreparedStatement[] = [
    db
      .prepare('INSERT INTO sale (id, party_id, date, total, note) VALUES (?, ?, ?, ?, ?)')
      .bind(saleId, partyId, body.date, total, note),
  ];

  for (const item of body.items) {
    const prod = productMap.get(item.product_id)!;
    stmts.push(
      db
        .prepare(
          `INSERT INTO sale_item (id, sale_id, product_id, qty, unit_price, unit_cost)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(newId(), saleId, item.product_id, item.qty, item.unit_price, prod.cost_price),
    );
  }

  for (const [productId, reqQty] of qtyByProduct.entries()) {
    const prod = productMap.get(productId)!;
    stmts.push(
      db
        .prepare(
          `INSERT INTO stock_move (id, product_id, date, qty_delta, reason, unit_cost, sale_id, note)
           VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)`,
        )
        .bind(newId(), productId, body.date, -reqQty, prod.cost_price, saleId, note),
      db
        .prepare(
          'UPDATE product SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty >= ?',
        )
        .bind(reqQty, productId, reqQty),
    );
  }

  if (partyId !== null) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO charge (id, party_id, date, amount, category, month, sale_id, waived, note)
           VALUES (?, ?, ?, ?, 'product', NULL, ?, 0, ?)`,
        )
        .bind(chargeId, partyId, body.date, total, saleId, note),
    );
  }

  if (body.paid > 0) {
    stmts.push(
      db
        .prepare(
          `INSERT INTO txn (id, date, direction, amount, category, method, party_id, sale_id, note)
           VALUES (?, ?, 'in', ?, 'product', ?, ?, ?, ?)`,
        )
        .bind(txnId, body.date, body.paid, body.method, partyId, saleId, note),
    );
  }

  await db.batch(stmts);
  const sale = await loadSale(db, saleId);

  return c.json({ sale });
});

r.delete('/sales/:id', async (c) => {
  const id = parseId(c.req.param('id'));
  if (!id) return err(c, 404, 'not_found');

  const existing = await c.env.DB
    .prepare('SELECT * FROM sale WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown> & { id: number; date: string; total: number }>();
  if (!existing) return err(c, 404, 'not_found');

  const [saleItemsRes, stockMovesRes, chargesRes, txnsRes] = await Promise.all([
    c.env.DB
      .prepare('SELECT * FROM sale_item WHERE sale_id = ?')
      .bind(id)
      .all<Record<string, unknown> & { product_id: number; qty: number }>(),
    c.env.DB
      .prepare('SELECT * FROM stock_move WHERE sale_id = ?')
      .bind(id)
      .all<Record<string, unknown>>(),
    c.env.DB
      .prepare('SELECT * FROM charge WHERE sale_id = ?')
      .bind(id)
      .all<Record<string, unknown>>(),
    c.env.DB
      .prepare('SELECT * FROM txn WHERE sale_id = ?')
      .bind(id)
      .all<Record<string, unknown>>(),
  ]);

  const qtyByProduct = new Map<number, number>();
  let totalQty = 0;
  for (const it of saleItemsRes.results) {
    const qty = Number(it.qty) || 0;
    totalQty += qty;
    qtyByProduct.set(it.product_id, (qtyByProduct.get(it.product_id) ?? 0) + qty);
  }

  const stockRestoreUpdates = Array.from(qtyByProduct.entries()).map(([productId, qty]) =>
    c.env.DB.prepare('UPDATE product SET stock_qty = stock_qty + ? WHERE id = ?').bind(qty, productId),
  );

  const stockEffects = Array.from(qtyByProduct.entries()).map(([productId, qty]) => ({
    product_id: productId,
    delta: -qty,
  }));

  const payload = buildTrashPayload(
    {
      sale: [existing],
      sale_item: saleItemsRes.results,
      stock_move: stockMovesRes.results,
      charge: chargesRes.results,
      txn: txnsRes.results,
    },
    stockEffects.length > 0 ? { stock: stockEffects } : undefined,
  );

  const label = `Sale ৳${fmtTrashAmount(existing.total)} (${totalQty} ${totalQty === 1 ? 'item' : 'items'}, ${existing.date})`;

  await c.env.DB.batch([
    ...stockRestoreUpdates,
    trashStatement(c.env.DB, { kind: 'sale', label, payload }),
    c.env.DB.prepare('DELETE FROM sale WHERE id = ?').bind(id),
  ]);
  return c.json({ ok: true });
});

export default r;
