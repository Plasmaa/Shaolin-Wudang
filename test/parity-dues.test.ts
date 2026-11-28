import { beforeEach, describe, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { newId } from '../shared/ids';
import { normalize, setupParity } from './helpers/parity';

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

describe('parity: dues & pauses handlers', () => {
  beforeEach(cleanDb);

  it('matches GET /dues across all statuses, FIFO totals, left students, and sorting', async () => {
    const s = await setupParity('parity-dues-1');

    const seedStudent = async (opts: {
      sn: number;
      name: string;
      monthly_fee: number;
      admission_date?: string;
    }) => {
      const id = newId();
      const partyId = newId();
      await s.server('POST', '/students', {
        id,
        party_id: partyId,
        sn: opts.sn,
        name: opts.name,
        admission_date: opts.admission_date ?? '2026-01-01',
        monthly_fee: opts.monthly_fee,
        phone: '01700000001',
        guardian_phone: '01800000002',
      });
      return { id, partyId };
    };

    const sPaid = await seedStudent({ sn: 1, name: 'Amina', monthly_fee: 1000 });
    const sPartial = await seedStudent({ sn: 2, name: 'Bilal', monthly_fee: 1000 });
    const sWaived = await seedStudent({ sn: 3, name: 'Champa', monthly_fee: 1000 });
    const sPaused = await seedStudent({ sn: 4, name: 'Danish', monthly_fee: 1000 });
    await seedStudent({
      sn: 5,
      name: 'Emon',
      monthly_fee: 1000,
      admission_date: '2026-07-01',
    });
    const sUnpaid = await seedStudent({ sn: 6, name: 'Farida', monthly_fee: 1200 });
    const sLeftWithCharge = await seedStudent({ sn: 7, name: 'Gazi', monthly_fee: 800 });
    const sLeftNoCharge = await seedStudent({ sn: 8, name: 'Hasan', monthly_fee: 800 });

    // Pause Danish from 2026-05
    await s.server('POST', `/students/${sPaused.id}/pause`, {
      id: newId(),
      from_month: '2026-05',
      reason: 'Exam',
    });

    // Bilal has a prior May charge (1000) so paying 1400 leaves 400 for June
    await s.server('POST', '/charges', {
      id: newId(),
      party_id: sPartial.partyId,
      date: '2026-05-01',
      amount: 1000,
      category: 'tuition',
      month: '2026-05',
    });

    // Generate June 2026 (Amina, Bilal, Champa, Farida, Gazi, Hasan get charges)
    await s.server('POST', '/dues/generate', { month: '2026-06' });

    // Mark Gazi and Hasan as left; remove Hasan's June charge so only Gazi stays in June dues
    await s.server('PUT', `/students/${sLeftWithCharge.id}`, { status: 'left' });
    await s.server('PUT', `/students/${sLeftNoCharge.id}`, { status: 'left' });
    const preDues = (await s.server('GET', '/dues?month=2026-06')).json as {
      items: Array<{ student_id: number; charge_id: number | null }>;
    };
    const champaChargeId = preDues.items.find((i) => i.student_id === sWaived.id)!.charge_id!;
    const hasanChargeId = preDues.items.find((i) => i.student_id === sLeftNoCharge.id)!.charge_id!;
    await s.server('PUT', `/charges/${champaChargeId}`, { waived: true });
    await s.server('DELETE', `/charges/${hasanChargeId}`);

    // Payments
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-06-05',
      direction: 'in',
      amount: 1000,
      category: 'tuition',
      method: 'cash',
      party_id: sPaid.partyId,
    });
    await s.server('POST', '/txns', {
      id: newId(),
      date: '2026-06-06',
      direction: 'in',
      amount: 1400,
      category: 'tuition',
      method: 'bkash',
      party_id: sPartial.partyId,
    });

    const l = await s.local();
    await s.expectSame(l, 'GET', '/dues?month=2026-06');
    await s.expectSame(l, 'GET', '/dues');
    await s.expectSame(l, 'GET', '/dues?month=2026-13');
  });

  it('matches POST /dues/generate eligibility and idempotency', async () => {
    const s = await setupParity('parity-dues-2');

    const s1 = newId();
    const p1 = newId();
    await s.server('POST', '/students', {
      id: s1,
      party_id: p1,
      sn: 1,
      name: 'Nabil',
      admission_date: '2026-03-15',
      monthly_fee: 1500,
    });
    // Zero fee student -> skipped
    await s.server('POST', '/students', {
      id: newId(),
      party_id: newId(),
      sn: 2,
      name: 'Scholarship',
      admission_date: '2026-01-01',
      monthly_fee: 0,
    });
    // Admitted after month -> skipped
    await s.server('POST', '/students', {
      id: newId(),
      party_id: newId(),
      sn: 3,
      name: 'Future',
      admission_date: '2026-07-01',
      monthly_fee: 1500,
    });
    // Paused student -> skipped
    const sPaused = newId();
    await s.server('POST', '/students', {
      id: sPaused,
      party_id: newId(),
      sn: 4,
      name: 'Paused',
      admission_date: '2026-01-01',
      monthly_fee: 1500,
    });
    await s.server('POST', `/students/${sPaused}/pause`, {
      id: newId(),
      from_month: '2026-05',
    });

    const l = await s.local();
    await s.expectSame(l, 'POST', '/dues/generate', { month: '2026-06' });
    // Second run is idempotent -> created: 0
    await s.expectSame(l, 'POST', '/dues/generate', { month: '2026-06' });
    // Validation error
    await s.expectSame(l, 'POST', '/dues/generate', { month: 'bad' });

    // Local replica has the exact same dues output modulo optimistic server-generated charge_id
    const serverDues = (await s.server('GET', '/dues?month=2026-06')).json as {
      month: string;
      items: Array<Record<string, unknown>>;
      totals: Record<string, number>;
    };
    const localDues = (await l.handle('GET', '/dues?month=2026-06')).data as {
      month: string;
      items: Array<Record<string, unknown>>;
      totals: Record<string, number>;
    };
    const stripChargeId = (d: typeof serverDues) => ({
      ...d,
      items: d.items.map(({ charge_id: _c, ...rest }) => rest),
    });
    expect(normalize(stripChargeId(localDues))).toEqual(normalize(stripChargeId(serverDues)));
    expect(localDues.items.find((i) => i.student_id === s1)?.charge_id).toBeTypeOf('number');

    // And after a pull, charge_id itself matches
    const synced = await s.local();
    await s.expectSame(synced, 'GET', '/dues?month=2026-06');
  });

  it('matches POST /students/:id/pause, POST /students/:id/resume, and DELETE /pauses/:id', async () => {
    const s = await setupParity('parity-dues-3');

    const studentId = newId();
    await s.server('POST', '/students', {
      id: studentId,
      party_id: newId(),
      sn: 10,
      name: 'Farhan',
      admission_date: '2026-01-01',
      monthly_fee: 1200,
    });

    const l = await s.local();

    // Pause with client id
    const pauseId1 = newId();
    await s.expectSame(l, 'POST', `/students/${studentId}/pause`, {
      id: pauseId1,
      from_month: '2026-05',
      reason: '  Travel  ',
    });
    // Idempotent replay
    await s.expectSame(l, 'POST', `/students/${studentId}/pause`, {
      id: pauseId1,
      from_month: '2026-05',
      reason: 'Travel',
    });
    // Already paused -> 409
    await s.expectSame(l, 'POST', `/students/${studentId}/pause`, {
      id: newId(),
      from_month: '2026-06',
    });
    // Missing / invalid student -> 404
    await s.expectSame(l, 'POST', '/students/999999999999999/pause', {
      id: newId(),
      from_month: '2026-06',
    });
    await s.expectSame(l, 'POST', '/students/bad/pause', {
      id: newId(),
      from_month: '2026-06',
    });

    await s.expectSame(l, 'GET', '/dues?month=2026-05');

    // Resume in 2026-06 -> sets to_month = 2026-05
    await s.expectSame(l, 'POST', `/students/${studentId}/resume`, {
      resume_month: '2026-06',
    });
    await s.expectSame(l, 'GET', '/dues?month=2026-05');
    await s.expectSame(l, 'GET', '/dues?month=2026-06');

    // Resume when not paused -> 404
    await s.expectSame(l, 'POST', `/students/${studentId}/resume`, {
      resume_month: '2026-06',
    });

    // Pause in 2026-08 and resume in 2026-08 -> deletes pause (to_month < from_month)
    const pauseId2 = newId();
    await s.expectSame(l, 'POST', `/students/${studentId}/pause`, {
      id: pauseId2,
      from_month: '2026-08',
    });
    await s.expectSame(l, 'POST', `/students/${studentId}/resume`, {
      resume_month: '2026-08',
    });
    // Deleting that already-deleted pause -> 404
    await s.expectSame(l, 'DELETE', `/pauses/${pauseId2}`);

    // Delete closed pause1
    await s.expectSame(l, 'DELETE', `/pauses/${pauseId1}`);
    await s.expectSame(l, 'DELETE', `/pauses/${pauseId1}`);
    await s.expectSame(l, 'GET', '/dues?month=2026-05');
  });
});
