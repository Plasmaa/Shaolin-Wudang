/**
 * Balance per party = SUM(non-waived charge.amount) - SUM(txn in) + SUM(txn out).
 * Positive balance means the party owes the school.
 */
export const BALANCE_SQL = `
SELECT
  p.id AS party_id,
  COALESCE(c.charges, 0) - COALESCE(t.net_in, 0) AS balance
FROM party p
LEFT JOIN (
  SELECT party_id, SUM(amount) AS charges
  FROM charge
  WHERE waived = 0
  GROUP BY party_id
) c ON c.party_id = p.id
LEFT JOIN (
  SELECT party_id, SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END) AS net_in
  FROM txn
  WHERE party_id IS NOT NULL
  GROUP BY party_id
) t ON t.party_id = p.id
`;

const CHUNK_SIZE = 90;

/** Compute balances for all parties or a specific list of party IDs. */
export async function partyBalances(
  db: D1Database,
  partyIds?: number[],
): Promise<Map<number, number>> {
  const result = new Map<number, number>();

  if (partyIds === undefined) {
    const { results } = await db
      .prepare(BALANCE_SQL)
      .all<{ party_id: number; balance: number }>();
    for (const row of results) {
      result.set(row.party_id, Number(row.balance) || 0);
    }
    return result;
  }

  if (partyIds.length === 0) return result;

  for (let i = 0; i < partyIds.length; i += CHUNK_SIZE) {
    const chunk = partyIds.slice(i, i + CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const sql = `${BALANCE_SQL} WHERE p.id IN (${placeholders})`;
    const { results } = await db
      .prepare(sql)
      .bind(...chunk)
      .all<{ party_id: number; balance: number }>();
    for (const row of results) {
      result.set(row.party_id, Number(row.balance) || 0);
    }
  }

  return result;
}

export interface FifoChargeInput {
  id: number;
  date: string;
  amount: number;
  waived?: number | boolean;
}

export type FifoStatus = 'paid' | 'partial' | 'unpaid';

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
