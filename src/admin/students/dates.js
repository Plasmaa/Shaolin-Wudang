const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

/** Current date in Asia/Dhaka (UTC+6) as YYYY-MM-DD. */
export function todayDhaka(now = Date.now()) {
  return new Date(now + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Current month in Asia/Dhaka (UTC+6) as YYYY-MM. */
export function currentMonthDhaka(now = Date.now()) {
  return todayDhaka(now).slice(0, 7);
}

/** Shift a YYYY-MM-DD date string by delta days. */
export function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

/** Shift a YYYY-MM month string by delta months. */
export function shiftMonth(monthStr, delta) {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return dt.toISOString().slice(0, 7);
}

/** Last calendar date (YYYY-MM-DD) of a YYYY-MM month. */
export function endOfMonth(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m, 0));
  return dt.toISOString().slice(0, 10);
}

/** Return { daysInMonth, firstWeekday } (0=Sun..6=Sat) for a YYYY-MM month. */
export function getMonthCalendar(monthStr) {
  const [y, m] = monthStr.split('-').map(Number);
  const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { daysInMonth, firstWeekday };
}
