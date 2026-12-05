// Minimal standalone fetch helper for the owner area (no admin/offline imports).
// Never throws: resolves to { ok, status, data, error } where error is the API error code.
export async function api(method, path, body) {
  try {
    const isRead = method === 'GET' || method === 'HEAD';
    // The Worker requires application/json on every mutation, even body-less ones (logout).
    const res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: isRead ? undefined : { 'Content-Type': 'application/json' },
      body: isRead ? undefined : JSON.stringify(body ?? {}),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data, error: data?.error || null };
  } catch {
    return { ok: false, status: 0, data: null, error: 'network' };
  }
}

export function errorMessage(res) {
  if (res.status === 0) return 'No internet connection. Please try again.';
  if (res.status === 403) return 'This action is only for the owner account.';
  if (res.status === 429) return 'Too many attempts. Please wait a few minutes and try again.';
  return 'Something went wrong. Please try again.';
}

export function formatDate(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Dhaka',
  }).format(dt);
}

export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round((n / 1024) * 10) / 10} KB`;
  return `${Math.round((n / (1024 * 1024)) * 100) / 100} MB`;
}
