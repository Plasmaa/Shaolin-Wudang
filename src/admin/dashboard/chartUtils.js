import { fmtMoney, fmtNum } from '../i18n/index.jsx';

export const CHART_COLORS = {
  bg: '#0f0f0f',
  card: '#1a1a1a',
  gold: '#d4af37',
  income: '#34d399',
  expense: '#f87171',
  profit: '#d4af37',
  grid: '#2a2a2a',
  axis: '#9ca3af',
  beltStroke: '#444444',
  noBelt: '#94a3b8',
};

export const CATEGORICAL_PALETTE = [
  '#d4af37',
  '#60a5fa',
  '#34d399',
  '#f87171',
  '#a78bfa',
  '#fb923c',
  '#f472b6',
  '#94a3b8',
];

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export function todayDhaka(now = Date.now()) {
  return new Date(now + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

function shiftMonthStart(yyyyMm, deltaMonths) {
  const [y, m] = yyyyMm.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
  const year = dt.getUTCFullYear();
  const month = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

export function getPresetRange(preset, now = Date.now()) {
  const today = todayDhaka(now);
  const ym = today.slice(0, 7);
  const year = today.slice(0, 4);

  switch (preset) {
    case 'this_month':
      return { from: `${ym}-01`, to: today };
    case 'last_3_months':
      return { from: shiftMonthStart(ym, -2), to: today };
    case 'this_year':
      return { from: `${year}-01-01`, to: today };
    case 'last_12_months':
    default:
      return { from: shiftMonthStart(ym, -11), to: today };
  }
}

export function daysBetween(from, to) {
  if (!from || !to) return 0;
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return 0;
  return Math.floor((end - start) / 86_400_000) + 1;
}

export function formatShortMonth(ym, lang = 'en') {
  if (!ym) return '';
  const dt = new Date(`${ym}-01T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return ym;
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC',
  }).format(dt);
}

export function formatShortDay(ymd, lang = 'en') {
  if (!ymd) return '';
  const dt = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return ymd;
  return new Intl.DateTimeFormat(lang === 'bn' ? 'bn-BD' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(dt);
}

export function formatPeriodTick(period, group, lang = 'en') {
  if (!period) return '';
  if (group === 'day' || period.length === 10) {
    return formatShortDay(period, lang);
  }
  return formatShortMonth(period, lang);
}

export function truncateLabel(text, max = 14) {
  const s = String(text ?? '');
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

export function formatAxisMoney(value, lang = 'en') {
  return fmtMoney(value, lang);
}

export function formatAxisNum(value, lang = 'en') {
  return fmtNum(value, lang);
}

export function formatAxisPercent(value, lang = 'en') {
  return `${fmtNum(value, lang)}%`;
}
