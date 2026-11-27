const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

/** Current date in Asia/Dhaka (UTC+6, no DST) as YYYY-MM-DD. */
export function todayDhaka(now = Date.now()): string {
  return new Date(now + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Current month in Asia/Dhaka (UTC+6, no DST) as YYYY-MM. */
export function currentMonthDhaka(now = Date.now()): string {
  return todayDhaka(now).slice(0, 7);
}

/** Validate YYYY-MM-DD calendar date. */
export function isDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/** Validate YYYY-MM month string. */
export function isMonth(s: string): boolean {
  if (!MONTH_RE.test(s)) return false;
  const m = Number(s.slice(5, 7));
  return m >= 1 && m <= 12;
}

/** Return the previous YYYY-MM month. */
export function prevMonth(m: string): string {
  if (!isMonth(m)) throw new Error(`Invalid month: ${m}`);
  let year = Number(m.slice(0, 4));
  let month = Number(m.slice(5, 7)) - 1;
  if (month === 0) {
    month = 12;
    year -= 1;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** Return the next YYYY-MM month. */
export function nextMonth(m: string): string {
  if (!isMonth(m)) throw new Error(`Invalid month: ${m}`);
  let year = Number(m.slice(0, 4));
  let month = Number(m.slice(5, 7)) + 1;
  if (month === 13) {
    month = 1;
    year += 1;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** Return inclusive list of YYYY-MM strings from a to b (empty if a > b). */
export function monthsBetween(a: string, b: string): string[] {
  if (!isMonth(a) || !isMonth(b) || a > b) return [];
  const out: string[] = [];
  let cur = a;
  while (cur <= b) {
    out.push(cur);
    cur = nextMonth(cur);
  }
  return out;
}
