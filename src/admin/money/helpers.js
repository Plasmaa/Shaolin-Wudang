import { useQuery } from '@tanstack/react-query';
import { get } from '../api.js';
import { fmtMoney, fmtNum } from '../i18n/index.jsx';
import { fillTemplate, waLink } from '../lib/whatsapp.js';

const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000;

export const PAYMENT_METHODS = ['cash', 'bkash', 'nagad', 'bank'];

export const CHARGE_CATEGORIES = ['other', 'tuition', 'admission', 'grading', 'product'];

/** Current date in Asia/Dhaka (UTC+6) as YYYY-MM-DD. */
export function todayDhaka(now = Date.now()) {
  return new Date(now + DHAKA_OFFSET_MS).toISOString().slice(0, 10);
}

/** Current month in Asia/Dhaka (UTC+6) as YYYY-MM. */
export function currentMonthDhaka(now = Date.now()) {
  return todayDhaka(now).slice(0, 7);
}

/** Return previous YYYY-MM month string. */
export function prevMonth(m) {
  const [yStr, mStr] = String(m).split('-');
  let y = Number(yStr);
  let mo = Number(mStr) - 1;
  if (mo === 0) {
    mo = 12;
    y -= 1;
  }
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}`;
}

/** Return next YYYY-MM month string. */
export function nextMonth(m) {
  const [yStr, mStr] = String(m).split('-');
  let y = Number(yStr);
  let mo = Number(mStr) + 1;
  if (mo === 13) {
    mo = 1;
    y += 1;
  }
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}`;
}

/** Return { from, to } inclusive YYYY-MM-DD bounds for a YYYY-MM month. */
export function monthRange(m) {
  const [yStr, mStr] = String(m).split('-');
  const y = Number(yStr);
  const mo = Number(mStr);
  const lastDay = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  return { from: `${m}-01`, to: lastDay };
}

/** Fetch categories from GET /categories. */
export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: () => get('/categories'),
    staleTime: 60_000,
  });
}

/** Fetch settings from GET /settings. */
export function useSettings() {
  return useQuery({
    queryKey: ['settings'],
    queryFn: () => get('/settings'),
    staleTime: 60_000,
  });
}

/** Resolve category display label in the active UI language. */
export function categoryLabel(categories, key, lang, t) {
  const cat = categories?.find((c) => c.key === key);
  if (cat) {
    return lang === 'bn' && cat.name_bn ? cat.name_bn : cat.name_en;
  }
  const fallback = t(`money.chargeCategories.${key}`);
  return fallback !== `money.chargeCategories.${key}` ? fallback : key || '';
}

/** Build WhatsApp click-to-chat URL using reminder templates from settings. */
export function buildReminderWaUrl({ phone, name, amount, settings = {}, lang = 'en' }) {
  if (!phone) return '';
  const defaultEn =
    'Assalamu Alaikum {name}, your due at {school} is {amount} Tk. Please pay at your earliest convenience. Thank you.';
  const defaultBn =
    'আসসালামু আলাইকুম {name}, {school}-এ আপনার বকেয়া {amount} টাকা। অনুগ্রহ করে দ্রুত পরিশোধ করুন। ধন্যবাদ।';

  const tpl =
    lang === 'bn'
      ? settings.reminder_template_bn || settings.reminder_template_en || defaultBn
      : settings.reminder_template_en || settings.reminder_template_bn || defaultEn;

  const school = settings.school_name || 'Shaolin & Wudang Kung-Fu School';
  const countryCode = settings.whatsapp_country_code || '880';
  const msg = fillTemplate(tpl, {
    name: name || '',
    amount: fmtNum(Math.round(Number(amount) || 0), lang),
    school,
  });
  return waLink(phone, msg, countryCode);
}

/** Build WhatsApp click-to-chat URL with a tuition payment receipt summary. */
export function buildReceiptWaUrl({
  phone,
  name,
  amount,
  monthsText = '',
  receiptNo = '',
  settings = {},
  lang = 'en',
  t,
}) {
  const school = settings.school_name || 'Shaolin & Wudang Kung-Fu School';
  const countryCode = settings.whatsapp_country_code || '880';
  const formattedAmt = fmtMoney(Math.round(Number(amount) || 0), lang);
  const vars = {
    school,
    name: name || '',
    amount: formattedAmt,
    months: monthsText,
    receiptNo,
  };
  let msg;
  if (typeof t === 'function') {
    msg = t(monthsText ? 'receipt.waSummary' : 'receipt.waSummaryPlain', vars);
  } else {
    const defaultTpl =
      lang === 'bn'
        ? monthsText
          ? 'আসসালামু আলাইকুম, {school}: {name}-এর {months}-এর জন্য {amount} পেমেন্ট গৃহীত হয়েছে। রসিদ নং: {receiptNo}। ধন্যবাদ।'
          : 'আসসালামু আলাইকুম, {school}: {name}-এর {amount} পেমেন্ট গৃহীত হয়েছে। রসিদ নং: {receiptNo}। ধন্যবাদ।'
        : monthsText
          ? 'Assalamu Alaikum, {school}: Payment of {amount} received for {name} ({months}). Receipt No: {receiptNo}. Thank you.'
          : 'Assalamu Alaikum, {school}: Payment of {amount} received for {name}. Receipt No: {receiptNo}. Thank you.';
    msg = fillTemplate(defaultTpl, vars);
  }
  // No (valid) phone: open WhatsApp with the text and let the user pick the chat.
  return (phone && waLink(phone, msg, countryCode)) || `https://wa.me/?text=${encodeURIComponent(msg)}`;
}

/** Translate common API error codes into localized messages. */
export function getApiErrorMessage(err, t) {
  const code = err?.code;
  if (code) {
    const key = `money.errors.${code}`;
    const translated = t(key);
    if (translated !== key) return translated;
  }
  return t('common.error');
}

/** Invalidate all money/ledger-related query caches after mutations. */
export function invalidateMoneyQueries(qc, { partyId, productId } = {}) {
  qc.invalidateQueries({ queryKey: ['parties'] });
  if (partyId !== undefined && partyId !== null) {
    qc.invalidateQueries({ queryKey: ['party', String(partyId)] });
  } else {
    qc.invalidateQueries({ queryKey: ['party'] });
  }
  qc.invalidateQueries({ queryKey: ['txns'] });
  qc.invalidateQueries({ queryKey: ['dues'] });
  qc.invalidateQueries({ queryKey: ['products'] });
  if (productId !== undefined && productId !== null) {
    qc.invalidateQueries({ queryKey: ['product-moves', String(productId)] });
  } else {
    qc.invalidateQueries({ queryKey: ['product-moves'] });
  }
  qc.invalidateQueries({ queryKey: ['sales'] });
  qc.invalidateQueries({ queryKey: ['analytics'] });
  qc.invalidateQueries({ queryKey: ['students'] });
}

/** Build query string from non-empty params. */
export function qs(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') {
      sp.set(k, String(v));
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}
