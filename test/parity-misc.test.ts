import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { todayDhaka } from '../shared/dates';
import { normalize, setupParity } from './helpers/parity';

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
    env.DB.prepare(
      "DELETE FROM category WHERE system = 0 AND key NOT IN ('rent', 'salary', 'utilities', 'equipment', 'transport')",
    ),
    env.DB.prepare('DELETE FROM change_log'),
  ]);
}

describe('parity: attendance, settings & categories', () => {
  beforeAll(async () => {
    s = await setupParity('parity-misc-admin');
  });

  beforeEach(async () => {
    await clearData();
  });

  it('handles attendance day view, put marks/deletes, and student history', async () => {
    const s1 = newId();
    const s2 = newId();
    const sLeft = newId();

    await s.server('POST', '/students', {
      id: s1,
      party_id: newId(),
      name: 'Zayd',
      admission_date: '2026-01-01',
    });
    await s.server('POST', '/students', {
      id: s2,
      party_id: newId(),
      name: 'aisha',
      admission_date: '2026-01-01',
    });
    await s.server('POST', '/students', {
      id: sLeft,
      party_id: newId(),
      name: 'Former Student',
      admission_date: '2026-01-01',
    });
    // Mark sLeft before marking them left, so they appear only on that date
    await s.server('PUT', '/attendance', {
      date: '2026-05-01',
      marks: [{ student_id: sLeft, status: 'P' }],
    });
    await s.server('PUT', `/students/${sLeft}`, { status: 'left' });

    const l = await s.local();
    const today = todayDhaka();
    await s.expectSame(l, 'GET', '/attendance');
    await s.expectSame(l, 'GET', `/attendance?date=${today}`);
    await s.expectSame(l, 'GET', '/attendance?date=2026-05-01');

    // Mark and unmark attendance
    await s.expectSame(l, 'PUT', '/attendance', {
      date: '2026-05-01',
      marks: [
        { student_id: s1, status: 'P' },
        { student_id: s2, status: 'A' },
      ],
    });
    await s.expectSame(l, 'GET', '/attendance?date=2026-05-01');

    await s.expectSame(l, 'PUT', '/attendance', {
      date: '2026-05-01',
      marks: [
        { student_id: s2, status: null },
        { student_id: s1, status: 'A' },
      ],
    });
    await s.expectSame(l, 'GET', '/attendance?date=2026-05-01');

    await s.expectSame(l, 'PUT', '/attendance', {
      date: '2026-05-02',
      marks: [
        { student_id: s1, status: 'P' },
        { student_id: s2, status: 'P' },
      ],
    });

    // Missing student -> 404
    await s.expectSame(l, 'PUT', '/attendance', {
      date: '2026-05-02',
      marks: [{ student_id: 999999999, status: 'P' }],
    });

    // Student attendance history
    await s.expectSame(l, 'GET', `/attendance/student/${s1}?from=2026-04-01&to=2026-05-31`);
    await s.expectSame(l, 'GET', `/attendance/student/${s1}?from=2026-06-01&to=2026-05-01`); // 400
    await s.expectSame(l, 'GET', '/attendance/student/999999999'); // 404

    // Outbox recorded the 3 valid PUTs
    const outbox = await l.db.outbox.toArray();
    expect(outbox).toHaveLength(3);
  });

  it('handles settings get/put and categories CRUD with error codes', async () => {
    const l = await s.local();

    await s.expectSame(l, 'GET', '/settings');
    await s.expectSame(l, 'PUT', '/settings', {
      school_name: 'Shaolin Offline',
      school_address: 'House 12, Road 4, Dhanmondi, Dhaka',
      school_phone: '01711000000',
      default_monthly_fee: 1500,
      delivery_charge_inside_dhaka: 90,
      delivery_charge_outside_dhaka: '150',
      whatsapp_country_code: 880,
    });
    await s.expectSame(l, 'GET', '/settings');
    // Unknown key, over-length receipt header fields, and out-of-range delivery charges rejected by strict schema
    await s.expectSame(l, 'PUT', '/settings', { unknown_key: 'x' });
    await s.expectSame(l, 'PUT', '/settings', { school_address: 'a'.repeat(201) });
    await s.expectSame(l, 'PUT', '/settings', { school_phone: '1'.repeat(41) });
    await s.expectSame(l, 'PUT', '/settings', { delivery_charge_inside_dhaka: 10001 });
    await s.expectSame(l, 'PUT', '/settings', { delivery_charge_outside_dhaka: -1 });

    await s.expectSame(l, 'GET', '/categories');
    await s.expectSame(l, 'GET', '/categories?direction=in');
    await s.expectSame(l, 'GET', '/categories?direction=out');

    const catBody = {
      id: newId(),
      direction: 'out',
      key: 'uniform_wash',
      name_en: 'Laundry',
      name_bn: 'ধোলাই',
    };
    const serverCreate = await s.server('POST', '/categories', catBody);
    expect(serverCreate.status).toBe(200);
    const localCreate = await l.handle('POST', '/categories', catBody);
    expect(localCreate.matched).toBe(true);
    expect(normalize(localCreate.data)).toEqual(normalize(serverCreate.json));

    // Idempotent replay returns 200 on both server and local
    await s.expectSame(l, 'POST', '/categories', catBody);

    // Duplicate key -> 409 key_taken
    await s.expectSame(l, 'POST', '/categories', {
      id: newId(),
      direction: 'out',
      key: 'uniform_wash',
      name_en: 'Dup',
      name_bn: 'ডুপ',
    });

    // Update category
    await s.expectSame(l, 'PUT', `/categories/${catBody.id}`, {
      name_en: 'Dojo Laundry',
    });
    await s.expectSame(l, 'GET', '/categories');

    // System category delete -> 409 system
    const cats = (await l.handle('GET', '/categories')).data.items;
    const sysCat = cats.find((c: { system: boolean }) => c.system);
    await s.expectSame(l, 'DELETE', `/categories/${sysCat.id}`);

    // Seed txn using 'rent' (non-system) -> 409 in_use
    const rentCat = cats.find((c: { key: string }) => c.key === 'rent');
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-05-01',
      direction: 'out',
      amount: 5000,
      category: 'rent',
      method: 'cash',
    });
    const l2 = await s.local();
    await s.expectSame(l2, 'DELETE', `/categories/${rentCat.id}`);

    // Delete unused custom category -> 200 ok
    await s.expectSame(l, 'DELETE', `/categories/${catBody.id}`);
    await s.expectSame(l, 'DELETE', `/categories/${catBody.id}`); // 404
    await s.expectSame(l, 'GET', '/categories');
  });
});
