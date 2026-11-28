import { newId } from '../../shared/ids';
import { isMonth } from './dates';

/**
 * Generate tuition charges for `month` ('YYYY-MM') for all eligible active students
 * whose admission month <= `month`, monthly_fee > 0, and without a fee_pause covering `month`.
 * Returns the number of newly inserted charge rows.
 */
export async function generateTuition(
  db: D1Database,
  month: string,
  idsByParty: Record<string, number> = {},
): Promise<number> {
  if (!isMonth(month)) {
    throw new Error(`Invalid month: ${month}`);
  }
  const chargeDate = `${month}-01`;
  const { results } = await db
    .prepare(
      `SELECT p.id AS party_id, s.monthly_fee AS amount
       FROM student s
       JOIN party p ON p.student_id = s.id
       WHERE s.status = 'active'
         AND s.monthly_fee > 0
         AND substr(s.admission_date, 1, 7) <= ?1
         AND NOT EXISTS (
           SELECT 1
           FROM fee_pause fp
           WHERE fp.student_id = s.id
             AND fp.from_month <= ?1
             AND (fp.to_month IS NULL OR ?1 <= fp.to_month)
         )`,
    )
    .bind(month)
    .all<{ party_id: number; amount: number }>();

  if (results.length === 0) return 0;

  const insertSql = `INSERT OR IGNORE INTO charge (id, party_id, date, amount, category, month, note)
     VALUES (?, ?, ?, ?, 'tuition', ?, NULL)`;
  const batchResults = await db.batch(
    results.map((row) =>
      db
        .prepare(insertSql)
        .bind(idsByParty[String(row.party_id)] ?? newId(), row.party_id, chargeDate, row.amount, month),
    ),
  );

  let created = 0;
  for (const res of batchResults) {
    if ((res.meta.changes ?? 0) > 0) {
      created += 1;
    }
  }
  return created;
}
