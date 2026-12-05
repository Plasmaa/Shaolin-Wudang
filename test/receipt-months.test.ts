import { describe, expect, it } from 'vitest';
import { formatReceiptNo, receiptCoverage } from '../src/admin/lib/receiptMonths.js';

function charge(
  id: number,
  date: string,
  amount: number,
  month: string | null = null,
  opts: { category?: string; waived?: boolean } = {},
) {
  return {
    type: 'charge' as const,
    id,
    date,
    amount,
    effect: 'debit' as const,
    category: opts.category ?? 'tuition',
    method: null,
    month,
    note: null,
    waived: Boolean(opts.waived),
    sale_id: null,
  };
}

function txn(
  id: number,
  date: string,
  amount: number,
  effect: 'credit' | 'debit' = 'credit',
) {
  return {
    type: 'txn' as const,
    id,
    date,
    amount,
    effect,
    category: effect === 'credit' ? 'tuition' : 'given',
    method: 'cash',
    month: null,
    note: null,
    waived: false,
    sale_id: null,
  };
}

describe('receiptCoverage', () => {
  it('handles one payment exactly covering one month', () => {
    const entries = [
      charge(1, '2026-01-01', 1500, '2026-01'),
      txn(101, '2026-01-05', 1500, 'credit'),
    ];

    expect(receiptCoverage(entries, 101)).toEqual({
      months: [{ month: '2026-01', amount_applied: 1500, status: 'paid' }],
      other_amount: 0,
      balanceAfter: 0,
    });
  });

  it('handles a partial payment', () => {
    const entries = [
      charge(1, '2026-01-01', 1500, '2026-01'),
      txn(101, '2026-01-05', 600, 'credit'),
    ];

    expect(receiptCoverage(entries, 101)).toEqual({
      months: [{ month: '2026-01', amount_applied: 600, status: 'partial' }],
      other_amount: 0,
      balanceAfter: 900,
    });
  });

  it('handles one payment covering 3 months', () => {
    const entries = [
      charge(1, '2026-01-01', 1500, '2026-01'),
      charge(2, '2026-02-01', 1500, '2026-02'),
      charge(3, '2026-03-01', 1500, '2026-03'),
      txn(101, '2026-03-05', 4500, 'credit'),
    ];

    expect(receiptCoverage(entries, 101)).toEqual({
      months: [
        { month: '2026-01', amount_applied: 1500, status: 'paid' },
        { month: '2026-02', amount_applied: 1500, status: 'paid' },
        { month: '2026-03', amount_applied: 1500, status: 'paid' },
      ],
      other_amount: 0,
      balanceAfter: 0,
    });
  });

  it('handles a second payment finishing a partial month and spilling into the next', () => {
    const entries = [
      charge(1, '2026-01-01', 1500, '2026-01'),
      charge(2, '2026-02-01', 1500, '2026-02'),
      txn(101, '2026-01-05', 600, 'credit'),
      txn(102, '2026-02-05', 1400, 'credit'),
    ];

    expect(receiptCoverage(entries, 102)).toEqual({
      months: [
        { month: '2026-01', amount_applied: 900, status: 'paid' },
        { month: '2026-02', amount_applied: 500, status: 'partial' },
      ],
      other_amount: 0,
      balanceAfter: 1000,
    });
  });

  it('ignores waived charges', () => {
    const entries = [
      charge(1, '2026-01-01', 1500, '2026-01', { waived: true }),
      charge(2, '2026-02-01', 1500, '2026-02'),
      txn(101, '2026-02-05', 1500, 'credit'),
    ];

    expect(receiptCoverage(entries, 101)).toEqual({
      months: [{ month: '2026-02', amount_applied: 1500, status: 'paid' }],
      other_amount: 0,
      balanceAfter: 0,
    });
  });

  it('accounts for an out txn (refund) reducing prior credit', () => {
    const entries = [
      charge(1, '2026-01-01', 1500, '2026-01'),
      charge(2, '2026-02-01', 1500, '2026-02'),
      txn(101, '2026-01-05', 1500, 'credit'),
      txn(102, '2026-01-10', 500, 'debit'), // refund reduces net credit to 1000
      txn(103, '2026-02-05', 1000, 'credit'),
    ];

    expect(receiptCoverage(entries, 103)).toEqual({
      months: [
        { month: '2026-01', amount_applied: 500, status: 'paid' },
        { month: '2026-02', amount_applied: 500, status: 'partial' },
      ],
      other_amount: 0,
      balanceAfter: 1000,
    });
  });

  it('tracks non-tuition charges in other_amount separately from tuition months', () => {
    const entries = [
      charge(1, '2026-01-01', 1000, null, { category: 'admission' }),
      charge(2, '2026-01-02', 1500, '2026-01'),
      txn(101, '2026-01-05', 2500, 'credit'),
    ];

    expect(receiptCoverage(entries, 101)).toEqual({
      months: [{ month: '2026-01', amount_applied: 1500, status: 'paid' }],
      other_amount: 1000,
      balanceAfter: 0,
    });
  });
});

describe('receiptCoverage balance', () => {
  it('ignores charges billed after the payment that it did not cover', () => {
    const entries = [
      charge(1, '2026-01-01', 1000, '2026-01'),
      txn(101, '2026-01-10', 1000),
      charge(2, '2026-02-01', 1000, '2026-02'),
    ];
    expect(receiptCoverage(entries, 101).balanceAfter).toBe(0);
  });

  it('counts future months a payment covered in advance (no fake advance)', () => {
    const entries = [
      txn(101, '2026-12-05', 2000),
      charge(1, '2027-01-01', 1500, '2027-01'),
      charge(2, '2027-02-01', 1500, '2027-02'),
    ];
    const cov = receiptCoverage(entries, 101);
    expect(cov.months.map((m) => m.month)).toEqual(['2027-01', '2027-02']);
    expect(cov.balanceAfter).toBe(1000);
  });

  it('shows a real advance when credit exceeds every charge', () => {
    const entries = [charge(1, '2026-01-01', 1000, '2026-01'), txn(101, '2026-01-10', 1500)];
    expect(receiptCoverage(entries, 101).balanceAfter).toBe(-500);
  });
});

describe('formatReceiptNo', () => {
  it('formats numeric ids deterministically in base36', () => {
    expect(formatReceiptNo(36)).toBe('R-10');
    expect(formatReceiptNo(1770000000123)).toBe(`R-${BigInt(1770000000123).toString(36).toUpperCase()}`);
  });
});
