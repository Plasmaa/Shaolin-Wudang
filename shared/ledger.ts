export interface FifoChargeInput {
  id: number;
  date: string;
  amount: number;
  waived?: number | boolean;
}

export interface BalanceChargeInput {
  amount: number;
  waived?: number | boolean;
}

export interface BalanceTxnInput {
  direction: 'in' | 'out';
  amount: number;
}

export type FifoStatus = 'paid' | 'partial' | 'unpaid';

/**
 * Compute party balance = SUM(non-waived charges) - SUM(txn in) + SUM(txn out).
 * Positive balance means the party owes the school.
 */
export function computeBalance(
  charges: BalanceChargeInput[],
  txns: BalanceTxnInput[],
): number {
  let balance = 0;
  for (const c of charges) {
    if (!c.waived) balance += c.amount;
  }
  for (const t of txns) {
    balance += t.direction === 'in' ? -t.amount : t.amount;
  }
  return balance;
}

/**
 * Allocate total credit (SUM txn in - SUM txn out) across non-waived charges
 * ordered oldest first by (date, id).
 */
export function allocateFifo(
  charges: FifoChargeInput[],
  credit: number,
): Map<number, FifoStatus> {
  const statuses = new Map<number, FifoStatus>();
  const nonWaived = charges
    .filter((c) => !c.waived)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

  let remaining = Math.max(0, credit);
  for (const ch of nonWaived) {
    if (ch.amount === 0) {
      statuses.set(ch.id, 'paid');
    } else if (remaining >= ch.amount) {
      statuses.set(ch.id, 'paid');
      remaining -= ch.amount;
    } else if (remaining > 0) {
      statuses.set(ch.id, 'partial');
      remaining = 0;
    } else {
      statuses.set(ch.id, 'unpaid');
    }
  }
  return statuses;
}
