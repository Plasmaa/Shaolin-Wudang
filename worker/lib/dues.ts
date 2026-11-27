import { isMonth } from './dates';

/**
 * Generate tuition charges for `month` ('YYYY-MM') for all eligible active students
 * whose admission month <= `month`, monthly_fee > 0, and without a fee_pause covering `month`.
 * Returns the number of newly inserted charge rows.
 */
export async function generateTuition(db: D1Database, month: string): Promise<number> {
  if (!isMonth(month)) {
    throw new Error(`Invalid month: ${month}`);
  }
  const chargeDate = `${month}-01`;
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO charge (party_id, date, amount, category, month, note)
       SELECT p.id, ?2, s.monthly_fee, 'tuition', ?1, NULL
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
    .bind(month, chargeDate)
    .run();

  return res.meta.changes ?? 0;
}
