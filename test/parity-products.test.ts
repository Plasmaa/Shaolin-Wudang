import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { setupParity } from './helpers/parity';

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
    env.DB.prepare('DELETE FROM attendance'),
    env.DB.prepare('DELETE FROM belt_promotion'),
    env.DB.prepare('DELETE FROM fee_pause'),
    env.DB.prepare('DELETE FROM party'),
    env.DB.prepare('DELETE FROM student'),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('parity: products & sales', () => {
  beforeAll(async () => {
    s = await setupParity('parity-products-admin');
  });

  beforeEach(async () => {
    await clearData();
  });

  it('handles products CRUD, soft delete, stock purchase/adjust, and moves', async () => {
    const l = await s.local();

    const p1 = {
      id: newId(),
      name_en: 'Staff',
      name_bn: 'লাঠি',
      description: 'Waxwood bo staff',
      in_shop: true,
      cost_price: 200,
      sell_price: 500,
      stock_qty: 4,
      low_stock_at: 5,
    };
    const p2 = {
      id: newId(),
      name_en: 'Belt Bag',
      cost_price: 100,
      sell_price: 250,
      stock_qty: 10,
      low_stock_at: 2,
    };

    await s.expectSame(l, 'POST', '/products', p1);
    await s.expectSame(l, 'POST', '/products', p1); // idempotent
    await s.expectSame(l, 'POST', '/products', p2);
    await s.expectSame(l, 'GET', '/products');
    await s.expectSame(l, 'GET', '/products?active=all');

    // Update product (including description & in_shop + validation) + 404 cases
    await s.expectSame(l, 'PUT', `/products/${p1.id}`, {
      sell_price: 550,
      name_bn: '',
      description: 'Updated staff description',
      in_shop: false,
    });
    await s.expectSame(l, 'PUT', `/products/${p2.id}`, {
      in_shop: true,
      description: '',
    });
    await s.expectSame(l, 'PUT', `/products/${p1.id}`, {
      description: 'x'.repeat(1001),
    });
    await s.expectSame(l, 'PUT', '/products/bad', { sell_price: 100 });
    await s.expectSame(l, 'PUT', '/products/999999999', { sell_price: 100 });

    // Stock purchase with txn_id + idempotent replay
    const purchaseBody = {
      txn_id: newId(),
      date: '2026-05-10',
      qty: 6,
      reason: 'purchase',
      unit_cost: 220,
      method: 'bkash',
      note: 'Restock',
    };
    await s.expectSame(l, 'POST', `/products/${p1.id}/stock`, purchaseBody);
    await s.expectSame(l, 'POST', `/products/${p1.id}/stock`, purchaseBody);

    // Stock adjust (negative) + validation errors
    await s.expectSame(l, 'POST', `/products/${p1.id}/stock`, {
      date: '2026-05-11',
      qty: -2,
      reason: 'adjust',
      note: 'Damaged',
    });
    await s.expectSame(l, 'POST', `/products/${p1.id}/stock`, {
      date: '2026-05-11',
      qty: 0,
      reason: 'adjust',
    });
    await s.expectSame(l, 'POST', `/products/${p1.id}/stock`, {
      date: '2026-05-11',
      qty: -1,
      reason: 'purchase',
    });

    // stock_move.id is generated independently by server and local ctx.newId() until pull;
    // compare move contents pre-pull, then verify exact parity (incl. id) on a pulled replica.
    const sMovesPre = await s.server('GET', `/products/${p1.id}/moves`);
    const lMovesPre = await l.handle('GET', `/products/${p1.id}/moves`);
    expect(sMovesPre.status).toBe(200);
    expect(lMovesPre.matched).toBe(true);
    const stripMoveId = (res: { items: Array<Record<string, unknown>> }) =>
      res.items.map(({ id: _id, ...rest }) => rest);
    expect(stripMoveId(lMovesPre.data)).toEqual(stripMoveId(sMovesPre.json));
    await s.expectSame(l, 'GET', '/products/999999999/moves');

    const pulledAfterMoves = await s.local();
    await s.expectSame(pulledAfterMoves, 'GET', `/products/${p1.id}/moves`);

    // Soft delete (p1 has moves -> active=0) vs hard delete (p2 has no moves/sales -> removed)
    await s.expectSame(l, 'DELETE', `/products/${p1.id}`);
    await s.expectSame(l, 'DELETE', `/products/${p2.id}`);
    await s.expectSame(l, 'DELETE', `/products/${p2.id}`); // 404
    await s.expectSame(l, 'GET', '/products?active=1');
    await s.expectSame(l, 'GET', '/products?active=0');
    await s.expectSame(l, 'GET', '/products?active=all');
  });

  it('handles sales create, validations, idempotency, listing, and delete stock restore', async () => {
    const custId = newId();
    const prodA = newId();
    const prodB = newId();

    await s.server('POST', '/parties', {
      id: custId,
      kind: 'customer',
      name: 'Walk Customer',
      phone: '01755555555',
    });
    await s.server('POST', '/products', {
      id: prodA,
      name_en: 'Uniform',
      name_bn: 'ইউনিফর্ম',
      cost_price: 800,
      sell_price: 1500,
      stock_qty: 5,
    });
    await s.server('POST', '/products', {
      id: prodB,
      name_en: 'Sash',
      cost_price: 100,
      sell_price: 300,
      stock_qty: 3,
    });

    const l = await s.local();

    // Error cases
    await s.expectSame(l, 'POST', '/sales', {
      date: '2026-05-12',
      party_id: null,
      items: [{ product_id: prodA, qty: 1, unit_price: 1500 }],
      paid: 500,
      method: 'cash',
    }); // walk_in_must_pay_full

    await s.expectSame(l, 'POST', '/sales', {
      date: '2026-05-12',
      party_id: custId,
      items: [{ product_id: prodA, qty: 1, unit_price: 1500 }],
      paid: 2000,
      method: 'cash',
    }); // paid > total

    await s.expectSame(l, 'POST', '/sales', {
      date: '2026-05-12',
      party_id: custId,
      items: [{ product_id: prodA, qty: 99, unit_price: 1500 }],
      paid: 0,
      method: 'cash',
    }); // insufficient_stock

    await s.expectSame(l, 'POST', '/sales', {
      date: '2026-05-12',
      party_id: 999999999,
      items: [{ product_id: prodA, qty: 1, unit_price: 1500 }],
      paid: 1500,
      method: 'cash',
    }); // party not_found

    // Partial-paid customer sale
    const sale1 = {
      id: newId(),
      charge_id: newId(),
      txn_id: newId(),
      date: '2026-05-12',
      party_id: custId,
      items: [
        { product_id: prodA, qty: 2, unit_price: 1500 },
        { product_id: prodB, qty: 3, unit_price: 300 },
      ],
      paid: 1000,
      method: 'bkash',
      note: 'Partial payment',
    };
    await s.expectSame(l, 'POST', '/sales', sale1);
    // Idempotent replay even though prodB stock is now 0
    await s.expectSame(l, 'POST', '/sales', sale1);

    // Check _op tagging on local sale_item and stock_move
    const outbox = await l.db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    const localItems = await l.db.sale_item.where('sale_id').equals(sale1.id).toArray();
    const localMoves = await l.db.stock_move.where('sale_id').equals(sale1.id).toArray();
    expect(localItems).toHaveLength(2);
    expect(localMoves).toHaveLength(2);
    expect(localItems.every((it) => it._op === outbox[0].opId)).toBe(true);
    expect(localMoves.every((mv) => mv._op === outbox[0].opId)).toBe(true);

    // Walk-in full-paid sale
    const sale2 = {
      id: newId(),
      charge_id: newId(),
      txn_id: newId(),
      date: '2026-05-14',
      party_id: null,
      items: [{ product_id: prodA, qty: 1, unit_price: 1500 }],
      paid: 1500,
      method: 'cash',
    };
    await s.expectSame(l, 'POST', '/sales', sale2);

    // List sales + date filters + product stock + moves
    await s.expectSame(l, 'GET', '/sales');
    await s.expectSame(l, 'GET', '/sales?from=2026-05-13&to=2026-05-15');
    await s.expectSame(l, 'GET', '/sales?from=bad');
    await s.expectSame(l, 'GET', '/products');
    const stripMoveId = (res: { items: Array<Record<string, unknown>> }) =>
      res.items.map(({ id: _id, ...rest }) => rest);
    expect(stripMoveId((await l.handle('GET', `/products/${prodA}/moves`)).data)).toEqual(
      stripMoveId((await s.server('GET', `/products/${prodA}/moves`)).json),
    );

    // Delete sale1 -> restores stock and removes charge/txn/items/moves
    await s.expectSame(l, 'DELETE', `/sales/${sale1.id}`);
    await s.expectSame(l, 'DELETE', `/sales/${sale1.id}`); // 404
    await s.expectSame(l, 'GET', '/sales');
    await s.expectSame(l, 'GET', '/products');
    expect(stripMoveId((await l.handle('GET', `/products/${prodA}/moves`)).data)).toEqual(
      stripMoveId((await s.server('GET', `/products/${prodA}/moves`)).json),
    );
    await s.expectSame(await s.local(), 'GET', `/products/${prodA}/moves`);
  });
});
