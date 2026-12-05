import { z } from 'zod';
import { isDate } from '../../../../shared/dates';
import { ApiError } from '../errors.js';
import { clientIdSchema, compareAsc, nowSqlUtc, parseZod } from './_common.js';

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

function parseId(raw) {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizeNullable(val) {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatProductImage(row) {
  return {
    id: row.id,
    url: row.file_key ? `/api/shop/image/${row.file_key}` : null,
    sort_order: row.sort_order,
  };
}

export function toProduct(row, imageRows = []) {
  const sorted = imageRows
    .slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.id - b.id);
  const images = sorted.map(formatProductImage);
  const imageUrl = images.find((im) => im.url !== null)?.url ?? null;
  return {
    id: row.id,
    name_en: row.name_en,
    name_bn: row.name_bn ?? null,
    description: row.description ?? null,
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

export async function loadProductWithImages(db, id) {
  const row = await db.product.get(id);
  if (!row) return null;
  const imageRows = await db.product_image.where('product_id').equals(id).toArray();
  return toProduct(row, imageRows);
}

async function hydrateSales(db, sales) {
  if (sales.length === 0) return [];
  const saleIds = sales.map((s) => s.id);
  const partyIds = Array.from(
    new Set(sales.map((s) => s.party_id).filter((id) => id != null)),
  );

  const [saleItems, txns, parties] = await Promise.all([
    db.sale_item.where('sale_id').anyOf(saleIds).toArray(),
    db.txn.where('sale_id').anyOf(saleIds).toArray(),
    partyIds.length > 0 ? db.party.where('id').anyOf(partyIds).toArray() : Promise.resolve([]),
  ]);

  const productIds = Array.from(new Set(saleItems.map((si) => si.product_id)));
  const products =
    productIds.length > 0 ? await db.product.where('id').anyOf(productIds).toArray() : [];
  const productMap = new Map(products.map((p) => [p.id, p]));
  const partyMap = new Map(parties.map((p) => [p.id, p]));

  const paidBySale = new Map();
  for (const t of txns) {
    if (t.direction === 'in' && t.sale_id != null) {
      paidBySale.set(t.sale_id, (paidBySale.get(t.sale_id) ?? 0) + t.amount);
    }
  }

  saleItems.sort((a, b) => a.id - b.id);
  const itemsBySale = new Map();
  for (const si of saleItems) {
    const prod = productMap.get(si.product_id);
    let list = itemsBySale.get(si.sale_id);
    if (!list) {
      list = [];
      itemsBySale.set(si.sale_id, list);
    }
    list.push({
      product_id: si.product_id,
      name_en: prod?.name_en ?? '',
      name_bn: prod?.name_bn ?? null,
      qty: si.qty,
      unit_price: si.unit_price,
    });
  }

  return sales.map((s) => ({
    id: s.id,
    date: s.date,
    party_id: s.party_id ?? null,
    party_name: s.party_id != null ? (partyMap.get(s.party_id)?.name ?? null) : null,
    total: s.total,
    paid: paidBySale.get(s.id) ?? 0,
    note: s.note ?? null,
    items: itemsBySale.get(s.id) ?? [],
  }));
}

async function loadSale(db, saleId) {
  const sale = await db.sale.get(saleId);
  if (!sale) return null;
  const list = await hydrateSales(db, [sale]);
  return list[0] ?? null;
}

async function listProducts({ query, db }) {
  const rawActive = (query.active ?? '1').trim() || '1';
  const activeFilter = parseZod(activeFilterSchema, rawActive);

  let rows = await db.product.toArray();
  if (activeFilter === '1') rows = rows.filter((p) => p.active === 1);
  else if (activeFilter === '0') rows = rows.filter((p) => p.active === 0);

  rows.sort((a, b) => compareAsc(a.name_en, b.name_en) || a.id - b.id);
  const productIds = rows.map((p) => p.id);
  const imageRows =
    productIds.length > 0 ? await db.product_image.where('product_id').anyOf(productIds).toArray() : [];
  const imagesByProduct = new Map();
  for (const im of imageRows) {
    let list = imagesByProduct.get(im.product_id);
    if (!list) {
      list = [];
      imagesByProduct.set(im.product_id, list);
    }
    list.push(im);
  }
  return { items: rows.map((p) => toProduct(p, imagesByProduct.get(p.id) ?? [])) };
}

async function createProduct({ body: rawBody, db, ctx }) {
  const body = parseZod(createProductSchema, rawBody);

  return db.transaction('rw', [db.product, db.product_image, db.outbox], async () => {
    if (body.id !== undefined) {
      const existing = await loadProductWithImages(db, body.id);
      if (existing) {
        return { product: existing };
      }
    }

    const id = body.id ?? ctx.newId();
    const row = {
      id,
      name_en: body.name_en,
      name_bn: normalizeNullable(body.name_bn),
      description: normalizeNullable(body.description),
      image_key: null,
      in_shop: body.in_shop ? 1 : 0,
      cost_price: body.cost_price,
      sell_price: body.sell_price,
      stock_qty: body.stock_qty,
      low_stock_at: body.low_stock_at,
      active: 1,
      _op: ctx.opId,
    };
    await db.product.add(row);
    await ctx.enqueue('POST', '/products', { ...body, id });
    return { product: toProduct(row, []) };
  });
}

async function updateProduct({ params, body: rawBody, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const body = parseZod(updateProductSchema, rawBody);

  return db.transaction('rw', [db.product, db.product_image, db.outbox], async () => {
    const existing = await db.product.get(id);
    if (!existing) throw new ApiError(404, 'not_found');

    const updated = {
      ...existing,
      name_en: body.name_en ?? existing.name_en,
      name_bn: body.name_bn !== undefined ? normalizeNullable(body.name_bn) : (existing.name_bn ?? null),
      description:
        body.description !== undefined
          ? normalizeNullable(body.description)
          : (existing.description ?? null),
      in_shop: body.in_shop !== undefined ? (body.in_shop ? 1 : 0) : (existing.in_shop ?? 0),
      cost_price: body.cost_price ?? existing.cost_price,
      sell_price: body.sell_price ?? existing.sell_price,
      low_stock_at: body.low_stock_at ?? existing.low_stock_at,
      active: body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
    };
    await db.product.put(updated);
    await ctx.enqueue('PUT', `/products/${id}`, body);
    const product = await loadProductWithImages(db, id);
    return { product };
  });
}

async function deleteProduct({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction(
    'rw',
    [db.product, db.product_image, db.stock_move, db.sale_item, db.outbox],
    async () => {
      const existing = await db.product.get(id);
      if (!existing) throw new ApiError(404, 'not_found');

      const [hasMoves, hasSales] = await Promise.all([
        db.stock_move.where('product_id').equals(id).count().then((n) => n > 0),
        db.sale_item.where('product_id').equals(id).count().then((n) => n > 0),
      ]);

      if (hasMoves || hasSales) {
        await db.product.update(id, { active: 0 });
      } else {
        await db.product_image.where('product_id').equals(id).delete();
        await db.product.delete(id);
      }
      await ctx.enqueue('DELETE', `/products/${id}`, null);
      return { ok: true };
    },
  );
}

async function adjustStock({ params, body: rawBody, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const body = parseZod(stockMoveSchema, rawBody);

  return db.transaction(
    'rw',
    [db.product, db.product_image, db.stock_move, db.txn, db.outbox],
    async () => {
      const existing = await db.product.get(id);
      if (!existing) throw new ApiError(404, 'not_found');

      if (body.reason === 'purchase' && body.txn_id !== undefined) {
        const existingTxn = await db.txn.get(body.txn_id);
        if (existingTxn) {
          const product = await loadProductWithImages(db, id);
          return { product };
        }
      }

    const note = normalizeNullable(body.note);
    const moveId = ctx.newId();
    let outboxBody = body;

    if (body.reason === 'purchase') {
      const unitCost = body.unit_cost ?? existing.cost_price;
      const totalCost = body.qty * unitCost;
      const txnId = body.txn_id ?? ctx.newId();

      await db.product.update(id, {
        stock_qty: existing.stock_qty + body.qty,
        cost_price: unitCost,
      });
      await db.stock_move.add({
        id: moveId,
        product_id: id,
        date: body.date,
        qty_delta: body.qty,
        reason: 'purchase',
        unit_cost: unitCost,
        sale_id: null,
        note,
        _op: ctx.opId,
      });

      if (totalCost > 0) {
        await db.txn.add({
          id: txnId,
          date: body.date,
          direction: 'out',
          amount: totalCost,
          category: 'stock_purchase',
          method: body.method,
          party_id: null,
          sale_id: null,
          note,
          created_at: nowSqlUtc(),
          _op: ctx.opId,
        });
      }
      outboxBody = { ...body, txn_id: txnId };
    } else {
      await db.product.update(id, {
        stock_qty: existing.stock_qty + body.qty,
      });
      await db.stock_move.add({
        id: moveId,
        product_id: id,
        date: body.date,
        qty_delta: body.qty,
        reason: 'adjust',
        unit_cost: 0,
        sale_id: null,
        note,
        _op: ctx.opId,
      });
    }

    await ctx.enqueue('POST', `/products/${id}/stock`, outboxBody);
    const product = await loadProductWithImages(db, id);
    return { product };
  });
}

async function listMoves({ params, db }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  const existing = await db.product.get(id);
  if (!existing) throw new ApiError(404, 'not_found');

  const moves = await db.stock_move.where('product_id').equals(id).toArray();
  moves.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  return {
    items: moves.map((m) => ({
      id: m.id,
      date: m.date,
      qty_delta: m.qty_delta,
      reason: m.reason,
      unit_cost: m.unit_cost,
      sale_id: m.sale_id ?? null,
      note: m.note ?? null,
    })),
  };
}

async function listSales({ query, db }) {
  const rawFrom = (query.from ?? '').trim();
  const rawTo = (query.to ?? '').trim();

  const from = rawFrom !== '' ? parseZod(dateSchema, rawFrom) : '';
  const to = rawTo !== '' ? parseZod(dateSchema, rawTo) : '';

  let sales = await db.sale.toArray();
  if (from) sales = sales.filter((s) => s.date >= from);
  if (to) sales = sales.filter((s) => s.date <= to);
  sales.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);

  const items = await hydrateSales(db, sales);
  return { items };
}

async function createSale({ body: rawBody, db, ctx }) {
  const body = parseZod(createSaleSchema, rawBody);

  return db.transaction(
    'rw',
    [db.sale, db.sale_item, db.stock_move, db.product, db.party, db.charge, db.txn, db.outbox],
    async () => {
      if (body.id !== undefined) {
        const existingSale = await loadSale(db, body.id);
        if (existingSale) {
          return { sale: existingSale };
        }
      }

      const partyId = body.party_id ?? null;
      const note = normalizeNullable(body.note);
      const total = body.items.reduce((sum, item) => sum + item.qty * item.unit_price, 0);

      if (body.paid > total) {
        throw new ApiError(400, 'validation', { paid: ['Paid amount cannot exceed total'] });
      }
      if (partyId === null && body.paid !== total) {
        throw new ApiError(400, 'walk_in_must_pay_full');
      }

      if (partyId !== null) {
        const party = await db.party.get(partyId);
        if (!party) throw new ApiError(404, 'not_found');
      }

      const qtyByProduct = new Map();
      for (const item of body.items) {
        qtyByProduct.set(item.product_id, (qtyByProduct.get(item.product_id) ?? 0) + item.qty);
      }

      const uniqueProductIds = Array.from(qtyByProduct.keys());
      const productRows = await db.product.bulkGet(uniqueProductIds);
      const productMap = new Map();
      const missingIds = [];
      for (let i = 0; i < uniqueProductIds.length; i++) {
        if (!productRows[i]) missingIds.push(uniqueProductIds[i]);
        else productMap.set(uniqueProductIds[i], productRows[i]);
      }
      if (missingIds.length > 0) {
        throw new ApiError(404, 'not_found', { missing_product_ids: missingIds });
      }

      const insufficientIds = uniqueProductIds.filter(
        (pid) => productMap.get(pid).stock_qty < qtyByProduct.get(pid),
      );
      if (insufficientIds.length > 0) {
        throw new ApiError(400, 'insufficient_stock', insufficientIds);
      }

      const saleId = body.id ?? ctx.newId();
      const chargeId = body.charge_id ?? ctx.newId();
      const txnId = body.txn_id ?? ctx.newId();
      const createdAt = nowSqlUtc();

      await db.sale.add({
        id: saleId,
        party_id: partyId,
        date: body.date,
        total,
        note,
        _op: ctx.opId,
      });

      for (const item of body.items) {
        const prod = productMap.get(item.product_id);
        await db.sale_item.add({
          id: ctx.newId(),
          sale_id: saleId,
          product_id: item.product_id,
          qty: item.qty,
          unit_price: item.unit_price,
          unit_cost: prod.cost_price,
          _op: ctx.opId,
        });
      }

      for (const [productId, reqQty] of qtyByProduct.entries()) {
        const prod = productMap.get(productId);
        await db.stock_move.add({
          id: ctx.newId(),
          product_id: productId,
          date: body.date,
          qty_delta: -reqQty,
          reason: 'sale',
          unit_cost: prod.cost_price,
          sale_id: saleId,
          note,
          _op: ctx.opId,
        });
        await db.product.update(productId, {
          stock_qty: prod.stock_qty - reqQty,
        });
      }

      if (partyId !== null) {
        await db.charge.add({
          id: chargeId,
          party_id: partyId,
          date: body.date,
          amount: total,
          category: 'product',
          month: null,
          sale_id: saleId,
          waived: 0,
          note,
          created_at: createdAt,
          _op: ctx.opId,
        });
      }

      if (body.paid > 0) {
        await db.txn.add({
          id: txnId,
          date: body.date,
          direction: 'in',
          amount: body.paid,
          category: 'product',
          method: body.method,
          party_id: partyId,
          sale_id: saleId,
          note,
          created_at: createdAt,
          _op: ctx.opId,
        });
      }

      await ctx.enqueue('POST', '/sales', {
        ...body,
        id: saleId,
        charge_id: chargeId,
        txn_id: txnId,
      });

      const sale = await loadSale(db, saleId);
      return { sale };
    },
  );
}

async function deleteSale({ params, db, ctx }) {
  const id = parseId(params.id);
  if (!id) throw new ApiError(404, 'not_found');

  return db.transaction(
    'rw',
    [db.sale, db.sale_item, db.stock_move, db.product, db.charge, db.txn, db.outbox],
    async () => {
      const existing = await db.sale.get(id);
      if (!existing) throw new ApiError(404, 'not_found');

      const saleItems = await db.sale_item.where('sale_id').equals(id).toArray();
      const restoreByProduct = new Map();
      for (const it of saleItems) {
        restoreByProduct.set(it.product_id, (restoreByProduct.get(it.product_id) ?? 0) + it.qty);
      }

      for (const [productId, qty] of restoreByProduct.entries()) {
        const prod = await db.product.get(productId);
        if (prod) {
          await db.product.update(productId, { stock_qty: prod.stock_qty + qty });
        }
      }

      await Promise.all([
        db.sale.delete(id),
        db.sale_item.where('sale_id').equals(id).delete(),
        db.stock_move.where('sale_id').equals(id).delete(),
        db.charge.where('sale_id').equals(id).delete(),
        db.txn.where('sale_id').equals(id).delete(),
      ]);

      await ctx.enqueue('DELETE', `/sales/${id}`, null);
      return { ok: true };
    },
  );
}

export default [
  ['GET', '/products', listProducts],
  ['POST', '/products', createProduct],
  ['PUT', '/products/:id', updateProduct],
  ['DELETE', '/products/:id', deleteProduct],
  ['POST', '/products/:id/stock', adjustStock],
  ['GET', '/products/:id/moves', listMoves],
  ['GET', '/sales', listSales],
  ['POST', '/sales', createSale],
  ['DELETE', '/sales/:id', deleteSale],
];
