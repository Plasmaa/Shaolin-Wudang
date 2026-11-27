/** Normalize Bangladesh phone number to digits (8801XXXXXXXXX). */
export function normalizeBdPhone(phone, countryCode = '880') {
  const raw = String(phone ?? '').replace(/[\s\-().]/g, '');
  if (!raw) return '';
  const digits = raw.replace(/^\+/, '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) {
    return `${countryCode}${digits.slice(1)}`;
  }
  if (digits.startsWith(countryCode)) {
    return digits;
  }
  return digits;
}

/** Build a WhatsApp click-to-chat URL for a phone number and message text. */
export function waLink(phone, text = '', countryCode = '880') {
  const normalized = normalizeBdPhone(phone, countryCode);
  if (!normalized) return '';
  const base = `https://wa.me/${normalized}`;
  return text ? `${base}?text=${encodeURIComponent(text)}` : base;
}

/** Replace {key} placeholders in a template string with vars. */
export function fillTemplate(tpl, vars = {}) {
  return String(tpl ?? '').replace(/\{(\w+)\}/g, (_, k) =>
    vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : `{${k}}`,
  );
}
