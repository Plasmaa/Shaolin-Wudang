import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { setupParity } from './helpers/parity';

async function cleanDb() {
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
}

describe('parity: ledger & cashbook handlers', () => {
  beforeEach(cleanDb);

  it('matches GET /parties filtering, sorting, balances, last_activity, and totals', async () => {
    const s = await setupParity('parity-ledger-1');

    const st1Id = newId();
    const st1PartyId = newId();
    await s.server('POST', '/students', {
      id: st1Id,
      party_id: st1PartyId,
      name: 'Arif Khan',
      admission_date: '2026-01-01',
      phone: '01711111111',
      monthly_fee: 1500,
    });

    const custId = newId();
    await s.server('POST', '/parties', {
      id: custId,
      kind: 'customer',
      name: 'Bashir Ahmed',
      phone: '01822222222',
    });

    const otherId = newId();
    await s.server('POST', '/parties', {
      id: otherId,
      kind: 'other',
      name: 'chacha landlord',
    });

    // Charges: Arif +1500 tuition, +300 waived (date 2026-05-10 -> affects last_activity!)
    await s.server('POST', '/charges', {
      id: newId(),
      party_id: st1PartyId,
      date: '2026-05-01',
      amount: 1500,
      category: 'tuition',
      month: '2026-05',
    });
    const waivedId = newId();
    await s.server('POST', '/charges', {
      id: waivedId,
      party_id: st1PartyId,
      date: '2026-05-10',
      amount: 300,
      category: 'other',
    });
    await s.server('PUT', `/charges/${waivedId}`, { waived: true });

    // Txns: Arif pays 500 -> balance 1000; Bashir pays 400 -> balance -400
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-05-05',
      direction: 'in',
      amount: 500,
      category: 'tuition',
      method: 'bkash',
      party_id: st1PartyId,
    });
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-05-06',
      direction: 'in',
      amount: 400,
      category: 'payment',
      method: 'cash',
      party_id: custId,
    });

    const l = await s.local();
    await s.expectSame(l, 'GET', '/parties');
    await s.expectSame(l, 'GET', '/parties?kind=student');
    await s.expectSame(l, 'GET', '/parties?kind=customer');
    await s.expectSame(l, 'GET', '/parties?kind=other');
    await s.expectSame(l, 'GET', '/parties?q=arif');
    await s.expectSame(l, 'GET', '/parties?q=01822');
    await s.expectSame(l, 'GET', '/parties?kind=invalid');
  });

  it('matches POST/PUT/DELETE /parties and error guards', async () => {
    const s = await setupParity('parity-ledger-2');

    const stPartyId = newId();
    await s.server('POST', '/students', {
      id: newId(),
      party_id: stPartyId,
      name: 'Nadia',
      admission_date: '2026-01-01',
    });

    const usedPartyId = newId();
    await s.server('POST', '/parties', {
      id: usedPartyId,
      kind: 'other',
      name: 'Vendor',
    });
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-05-01',
      direction: 'out',
      amount: 200,
      category: 'other_out',
      method: 'cash',
      party_id: usedPartyId,
    });

    const l = await s.local();

    // Create with client id
    const newPartyId = newId();
    await s.expectSame(l, 'POST', '/parties', {
      id: newPartyId,
      kind: 'customer',
      name: 'Tariq',
      phone: '  01900000000  ',
    });
    // Idempotent replay with same id
    await s.expectSame(l, 'POST', '/parties', {
      id: newPartyId,
      kind: 'customer',
      name: 'Tariq',
      phone: '01900000000',
    });

    // Update name and clear phone
    await s.expectSame(l, 'PUT', `/parties/${newPartyId}`, {
      name: 'Tariqul',
      phone: '   ',
    });
    await s.expectSame(l, 'GET', '/parties');

    // Validation & error codes
    await s.expectSame(l, 'POST', '/parties', { kind: 'student', name: 'Bad' });
    await s.expectSame(l, 'POST', '/parties', { kind: 'customer', name: '   ' });
    await s.expectSame(l, 'PUT', `/parties/${newPartyId}`, { name: '' });
    await s.expectSame(l, 'PUT', '/parties/999999999999999', { name: 'Ghost' });
    await s.expectSame(l, 'PUT', '/parties/abc', { name: 'Ghost' });

    await s.expectSame(l, 'DELETE', `/parties/${stPartyId}`);
    await s.expectSame(l, 'DELETE', `/parties/${usedPartyId}`);
    await s.expectSame(l, 'DELETE', `/parties/${newPartyId}`);
    await s.expectSame(l, 'DELETE', `/parties/${newPartyId}`);
    await s.expectSame(l, 'GET', '/parties');

    // Verify outbox has pending ops from local writes
    const outbox = await l.db.outbox.toArray();
    expect(outbox.map((o: { method: string; path: string }) => `${o.method} ${o.path}`)).toEqual([
      'POST /parties',
      `PUT /parties/${newPartyId}`,
      `DELETE /parties/${newPartyId}`,
    ]);
  });

  it('matches GET /parties/:id/statement FIFO, ordering, running_balance, and waived handling', async () => {
    const s = await setupParity('parity-ledger-3');

    const partyId = newId();
    await s.server('POST', '/students', {
      id: newId(),
      party_id: partyId,
      name: 'Kamal',
      admission_date: '2026-01-01',
      monthly_fee: 1000,
    });

    // Same date charge + txn: charge must precede txn
    await s.server('POST', '/charges', {
      id: newId(),
      party_id: partyId,
      date: '2026-05-01',
      amount: 1000,
      category: 'tuition',
      month: '2026-05',
    });
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-05-01',
      direction: 'in',
      amount: 1200,
      category: 'payment',
      method: 'cash',
      party_id: partyId,
    });
    // Refund / out txn reduces net credit (1200 - 100 = 1100 credit)
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-05-05',
      direction: 'out',
      amount: 100,
      category: 'given',
      method: 'cash',
      party_id: partyId,
    });
    // Charge 2: 500 -> partial (100 remaining credit)
    await s.server('POST', '/charges', {
      id: newId(),
      party_id: partyId,
      date: '2026-05-10',
      amount: 500,
      category: 'grading',
    });
    // Waived charge: 300 -> no paid_status, no running_balance change
    const chWaivedId = newId();
    await s.server('POST', '/charges', {
      id: chWaivedId,
      party_id: partyId,
      date: '2026-05-12',
      amount: 300,
      category: 'other',
    });
    await s.server('PUT', `/charges/${chWaivedId}`, { waived: true });
    // Charge 4: 400 -> unpaid
    await s.server('POST', '/charges', {
      id: newId(),
      party_id: partyId,
      date: '2026-05-15',
      amount: 400,
      category: 'other',
    });

    const l = await s.local();
    await s.expectSame(l, 'GET', `/parties/${partyId}/statement`);
    await s.expectSame(l, 'GET', '/parties/999999999999999/statement');
    await s.expectSame(l, 'GET', '/parties/bad-id/statement');
  });

  it('matches POST/PUT/DELETE /charges and linked_to_sale / duplicate_tuition_month', async () => {
    const s = await setupParity('parity-ledger-4');

    const partyId = newId();
    await s.server('POST', '/parties', {
      id: partyId,
      kind: 'customer',
      name: 'Rafi',
    });

    // Seed a product and sale so we have a sale-linked charge & txn
    const prodId = newId();
    await s.server('POST', '/products', {
      id: prodId,
      name_en: 'Belt',
      cost_price: 100,
      sell_price: 250,
      stock_qty: 10,
    });
    const saleChargeId = newId();
    const saleTxnId = newId();
    await s.server('POST', '/sales', {
      id: newId(),
      date: '2026-05-02',
      party_id: partyId,
      items: [{ product_id: prodId, qty: 1, unit_price: 250 }],
      paid: 100,
      method: 'cash',
      charge_id: saleChargeId,
      txn_id: saleTxnId,
    });

    const l = await s.local();

    const chId = newId();
    await s.expectSame(l, 'POST', '/charges', {
      id: chId,
      party_id: partyId,
      date: '2026-05-03',
      amount: 1000,
      category: 'tuition',
      month: '2026-05',
      note: '  May tuition  ',
    });
    // Idempotent replay
    await s.expectSame(l, 'POST', '/charges', {
      id: chId,
      party_id: partyId,
      date: '2026-05-03',
      amount: 1000,
      category: 'tuition',
      month: '2026-05',
    });
    // Duplicate tuition month 409
    await s.expectSame(l, 'POST', '/charges', {
      id: newId(),
      party_id: partyId,
      date: '2026-05-04',
      amount: 1000,
      category: 'tuition',
      month: '2026-05',
    });
    // Validation & 404
    await s.expectSame(l, 'POST', '/charges', {
      party_id: partyId,
      date: '2026-05-04',
      amount: 500,
      category: 'tuition',
    });
    await s.expectSame(l, 'POST', '/charges', {
      id: newId(),
      party_id: 999999999999999,
      date: '2026-05-04',
      amount: 500,
      category: 'other',
    });

    // Update charge
    await s.expectSame(l, 'PUT', `/charges/${chId}`, {
      amount: 1200,
      date: '2026-05-05',
      note: '   ',
      waived: true,
    });
    await s.expectSame(l, 'GET', `/parties/${partyId}/statement`);

    // Delete linked vs unlinked
    await s.expectSame(l, 'DELETE', `/charges/${saleChargeId}`);
    await s.expectSame(l, 'DELETE', `/charges/${chId}`);
    await s.expectSame(l, 'DELETE', `/charges/${chId}`);
    await s.expectSame(l, 'GET', `/parties/${partyId}/statement`);
  });

  it('matches GET/POST/PUT/DELETE /txns, filters, and opening_balance', async () => {
    const s = await setupParity('parity-ledger-5');

    const p1 = newId();
    const p2 = newId();
    await s.server('POST', '/parties', { id: p1, kind: 'customer', name: 'Sadia' });
    await s.server('POST', '/parties', { id: p2, kind: 'other', name: 'Electric Co' });

    const prodId = newId();
    await s.server('POST', '/products', {
      id: prodId,
      name_en: 'Gloves',
      cost_price: 200,
      sell_price: 400,
      stock_qty: 5,
    });
    const saleTxnId = newId();
    await s.server('POST', '/sales', {
      id: newId(),
      date: '2026-05-04',
      party_id: p1,
      items: [{ product_id: prodId, qty: 1, unit_price: 400 }],
      paid: 400,
      method: 'bkash',
      txn_id: saleTxnId,
    });

    // April txns (contribute to opening_balance for from=2026-05-01)
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-04-10',
      direction: 'in',
      amount: 3000,
      category: 'other_in',
      method: 'bank',
    });
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-04-20',
      direction: 'out',
      amount: 700,
      category: 'utilities',
      method: 'cash',
      party_id: p2,
    });

    const l = await s.local();

    // Create txn with client id
    const txnId = newId();
    await s.expectSame(l, 'POST', '/txns', {
      id: txnId,
      date: '2026-05-02',
      direction: 'in',
      amount: 800,
      category: 'payment',
      party_id: p1,
      note: '  Partial  ',
    });
    // Idempotent replay
    await s.expectSame(l, 'POST', '/txns', {
      id: txnId,
      date: '2026-05-02',
      direction: 'in',
      amount: 800,
      category: 'payment',
      party_id: p1,
    });

    // Reads with filters & opening_balance
    await s.expectSame(l, 'GET', '/txns');
    await s.expectSame(l, 'GET', '/txns?from=2026-05-01&to=2026-05-31');
    await s.expectSame(l, 'GET', `/txns?from=2026-05-01&direction=in&method=bkash&party_id=${p1}`);
    await s.expectSame(l, 'GET', '/txns?category=utilities');
    await s.expectSame(l, 'GET', '/txns?from=bad-date');
    await s.expectSame(l, 'GET', '/txns?method=crypto');

    // Update txn (change party, method, amount, clear note)
    await s.expectSame(l, 'PUT', `/txns/${txnId}`, {
      amount: 950,
      method: 'nagad',
      party_id: null,
      note: '',
    });
    await s.expectSame(l, 'GET', '/txns?from=2026-05-01');

    // Error cases
    await s.expectSame(l, 'POST', '/txns', {
      id: newId(),
      date: '2026-05-02',
      direction: 'in',
      amount: 100,
      category: 'payment',
      party_id: 999999999999999,
    });
    await s.expectSame(l, 'PUT', `/txns/${txnId}`, { party_id: 999999999999999 });
    await s.expectSame(l, 'POST', '/txns', {
      date: '2026-05-02',
      direction: 'in',
      amount: 0,
      category: 'payment',
    });

    // Delete linked vs unlinked
    await s.expectSame(l, 'DELETE', `/txns/${saleTxnId}`);
    await s.expectSame(l, 'DELETE', `/txns/${txnId}`);
    await s.expectSame(l, 'DELETE', `/txns/${txnId}`);
    await s.expectSame(l, 'GET', '/txns');
  });
});
