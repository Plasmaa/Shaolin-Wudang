import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { currentMonthDhaka } from '../shared/dates';
import { setupParity } from './helpers/parity';

let s: Awaited<ReturnType<typeof setupParity>>;

async function clearData() {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sale_item'),
    env.DB.prepare('DELETE FROM stock_move'),
    env.DB.prepare('DELETE FROM charge'),
    env.DB.prepare('DELETE FROM txn'),
    env.DB.prepare('DELETE FROM sale'),
    env.DB.prepare('DELETE FROM product'),
    env.DB.prepare('DELETE FROM attendance'),
    env.DB.prepare('DELETE FROM belt_promotion'),
    env.DB.prepare('DELETE FROM fee_pause'),
    env.DB.prepare('DELETE FROM party'),
    env.DB.prepare('DELETE FROM student'),
    env.DB.prepare('DELETE FROM belt WHERE id > 9'),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('parity: students, belts & promotions', () => {
  beforeAll(async () => {
    s = await setupParity('parity-students-admin');
  });

  beforeEach(async () => {
    await clearData();
  });

  it('lists and gets students with filters, sorting, belts, pauses, and balances', async () => {
    const s1 = newId();
    const p1 = newId();
    const s2 = newId();
    const p2 = newId();
    const s3 = newId();
    const p3 = newId();

    await s.server('POST', '/students', {
      id: s1,
      party_id: p1,
      admission_charge_id: newId(),
      promotion_id: newId(),
      sn: 10,
      reg_no: 'REG-010',
      name: 'alice Rahman',
      phone: '01711111111',
      guardian_phone: '01822222222',
      admission_date: '2026-01-10',
      monthly_fee: 1500,
      admission_fee: 1000,
      belt_id: 2,
    });
    await s.server('POST', '/students', {
      id: s2,
      party_id: p2,
      admission_charge_id: newId(),
      promotion_id: newId(),
      sn: 2,
      reg_no: 'REG-002',
      name: 'Bob Karim',
      admission_date: '2026-02-01',
      monthly_fee: 1200,
      belt_id: 3,
    });
    await s.server('POST', '/students', {
      id: s3,
      party_id: p3,
      sn: 3,
      name: 'Zara Left',
      admission_date: '2025-11-01',
      monthly_fee: 1000,
    });
    await s.server('PUT', `/students/${s3}`, { status: 'left' });

    // Pause s2 in current month and promote s1 to belt 3
    const curMonth = currentMonthDhaka();
    await s.server('POST', `/students/${s2}/pause`, {
      id: newId(),
      from_month: curMonth,
      reason: 'Exam',
    });
    await s.server('POST', `/students/${s1}/promote`, {
      id: newId(),
      charge_id: newId(),
      belt_id: 3,
      date: '2026-03-01',
      charge_fee: true,
      fee_amount: 400,
    });
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-03-05',
      direction: 'in',
      amount: 600,
      category: 'admission',
      method: 'cash',
      party_id: p1,
    });

    const l = await s.local();
    await s.expectSame(l, 'GET', '/students');
    await s.expectSame(l, 'GET', '/students?status=left');
    await s.expectSame(l, 'GET', '/students?status=all');
    await s.expectSame(l, 'GET', '/students?q=ALICE');
    await s.expectSame(l, 'GET', '/students?q=018222');
    await s.expectSame(l, 'GET', '/students?q=10');
    await s.expectSame(l, 'GET', '/students?belt_id=3');
    await s.expectSame(l, 'GET', `/students/${s1}`);
    await s.expectSame(l, 'GET', `/students/${s2}`);
    await s.expectSame(l, 'GET', '/students/999999999');
    await s.expectSame(l, 'GET', '/students/not-an-id');

    // Photo routes are NOT local
    expect((await l.handle('PUT', `/students/${s1}/photo`, {})).matched).toBe(false);
    expect((await l.handle('GET', '/photos/students/abc.png')).matched).toBe(false);
  });

  it('creates, updates, deletes students with side effects, outbox, and error codes', async () => {
    const l = await s.local();

    const createBody = {
      id: newId(),
      party_id: newId(),
      admission_charge_id: newId(),
      promotion_id: newId(),
      name: 'Tariq Hasan',
      admission_date: '2026-04-01',
      phone: '01700000001',
      guardian_phone: '01700000002',
      monthly_fee: 1500,
      admission_fee: 2000,
      belt_id: 1,
    };
    await s.expectSame(l, 'POST', '/students', createBody);
    await s.expectSame(l, 'GET', '/students');
    await s.expectSame(l, 'GET', `/students/${createBody.id}`);

    // Verify local outbox & _op tagging
    const outbox = await l.db.outbox.toArray();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].method).toBe('POST');
    expect(outbox[0].path).toBe('/students');
    const localStu = await l.db.student.get(createBody.id);
    expect(localStu._op).toBe(outbox[0].opId);

    // Idempotent replay
    await s.expectSame(l, 'POST', '/students', createBody);

    // sn_taken conflict on create
    await s.expectSame(l, 'POST', '/students', {
      id: newId(),
      party_id: newId(),
      sn: 1,
      name: 'Dup SN',
      admission_date: '2026-04-02',
    });

    // Missing belt_id -> 404
    await s.expectSame(l, 'POST', '/students', {
      id: newId(),
      party_id: newId(),
      name: 'No Belt',
      admission_date: '2026-04-02',
      belt_id: 999999,
    });

    // Validation error -> 400
    await s.expectSame(l, 'POST', '/students', {
      name: '',
      admission_date: 'bad-date',
    });

    // Create a clean student without records (admission_fee=0, no belt) for update + delete
    const cleanBody = {
      id: newId(),
      party_id: newId(),
      name: 'Clean Student',
      admission_date: '2026-04-03',
      sn: 5,
    };
    await s.expectSame(l, 'POST', '/students', cleanBody);

    // Update student + party sync
    await s.expectSame(l, 'PUT', `/students/${cleanBody.id}`, {
      name: 'Clean Renamed',
      phone: '01911111111',
      notes: 'Updated note',
    });
    await s.expectSame(l, 'GET', `/students/${cleanBody.id}`);

    // sn_taken on update
    await s.expectSame(l, 'PUT', `/students/${cleanBody.id}`, { sn: 1 });
    // 404 on update
    await s.expectSame(l, 'PUT', '/students/999999999', { name: 'Ghost' });

    // DELETE student with charge -> 409 has_records
    await s.expectSame(l, 'DELETE', `/students/${createBody.id}`);

    // DELETE clean student -> 200 ok
    await s.expectSame(l, 'DELETE', `/students/${cleanBody.id}`);
    await s.expectSame(l, 'DELETE', `/students/${cleanBody.id}`); // 404 after delete
    await s.expectSame(l, 'GET', '/students?status=all');
  });

  it('handles belts CRUD, ordering, counts, promotions, and promotion deletion', async () => {
    const stuA = newId();
    const stuB = newId();
    await s.server('POST', '/students', {
      id: stuA,
      party_id: newId(),
      promotion_id: newId(),
      name: 'Belt Stu A',
      admission_date: '2026-01-01',
      belt_id: 1,
    });
    await s.server('POST', '/students', {
      id: stuB,
      party_id: newId(),
      promotion_id: newId(),
      name: 'Belt Stu B',
      admission_date: '2026-01-01',
      belt_id: 1,
    });
    await s.server('PUT', `/students/${stuB}`, { status: 'left' });

    const l = await s.local();
    await s.expectSame(l, 'GET', '/belts');

    // Create belt + idempotent replay
    const customBelt = {
      id: newId(),
      name_en: 'Gold',
      name_bn: 'সোনালি',
      color_hex: '#ffd700',
      grading_fee: 800,
    };
    await s.expectSame(l, 'POST', '/belts', customBelt);
    await s.expectSame(l, 'POST', '/belts', customBelt);
    await s.expectSame(l, 'GET', '/belts');

    // Update belt
    await s.expectSame(l, 'PUT', `/belts/${customBelt.id}`, {
      name_en: 'Gold Star',
      grading_fee: 900,
    });
    await s.expectSame(l, 'PUT', '/belts/999999999', { name_en: 'Missing' });

    // Reorder belts
    await s.expectSame(l, 'PUT', '/belts/order', {
      ids: [customBelt.id, 1, 2, 3],
    });
    await s.expectSame(l, 'GET', '/belts');

    // Promote student (with fee) + replay + verify counts and balance
    const promo1 = {
      id: newId(),
      charge_id: newId(),
      belt_id: customBelt.id,
      date: '2026-05-01',
      note: 'Great form',
      charge_fee: true,
    };
    await s.expectSame(l, 'POST', `/students/${stuA}/promote`, promo1);
    await s.expectSame(l, 'POST', `/students/${stuA}/promote`, promo1);
    await s.expectSame(l, 'GET', `/students/${stuA}`);
    await s.expectSame(l, 'GET', '/belts');

    // Promote 404 on unknown student/belt
    await s.expectSame(l, 'POST', '/students/999999999/promote', {
      belt_id: 1,
      date: '2026-05-02',
    });
    await s.expectSame(l, 'POST', `/students/${stuA}/promote`, {
      belt_id: 999999999,
      date: '2026-05-02',
    });

    // Delete belt in use -> 409 in_use
    await s.expectSame(l, 'DELETE', `/belts/${customBelt.id}`);

    // Delete promotion, then delete belt
    await s.expectSame(l, 'DELETE', `/promotions/${promo1.id}`);
    await s.expectSame(l, 'DELETE', `/promotions/${promo1.id}`); // 404
    await s.expectSame(l, 'GET', `/students/${stuA}`);
    await s.expectSame(l, 'DELETE', `/belts/${customBelt.id}`);
    await s.expectSame(l, 'DELETE', `/belts/${customBelt.id}`); // 404
    await s.expectSame(l, 'GET', '/belts');
  });
});
