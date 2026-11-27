const API_BASE = '/api';

/**
 * Call the backend JSON/binary API under /api.
 * Automatically redirects to /admin/login on 401 for non-/auth/* routes.
 */
export async function api(path, { method = 'GET', body, raw = false, headers = {} } = {}) {
  const upperMethod = method.toUpperCase();
  const reqHeaders = { ...headers };
  let reqBody = body;

  if (raw) {
    if (body instanceof Blob && body.type && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = body.type;
    }
  } else {
    const isMutation =
      upperMethod === 'POST' ||
      upperMethod === 'PUT' ||
      upperMethod === 'DELETE' ||
      upperMethod === 'PATCH';
    if ((isMutation || body !== undefined) && !reqHeaders['Content-Type']) {
      reqHeaders['Content-Type'] = 'application/json';
    }
    if (body !== undefined && typeof body !== 'string') {
      reqBody = JSON.stringify(body);
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: upperMethod,
    credentials: 'same-origin',
    headers: reqHeaders,
    body: upperMethod === 'GET' || upperMethod === 'HEAD' ? undefined : reqBody,
  });

  if (res.status === 401 && !path.startsWith('/auth/')) {
    if (typeof window !== 'undefined' && window.location.pathname !== '/admin/login') {
      window.location.assign('/admin/login');
    }
  }

  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => null);
  } else if (!raw) {
    data = await res.text().catch(() => null);
  }

  if (!res.ok) {
    const err = new Error(data?.error || res.statusText || 'Request failed');
    err.status = res.status;
    err.code = data?.error || 'unknown_error';
    err.details = data?.details;
    throw err;
  }

  return raw && !contentType.includes('application/json') ? res : data;
}

export const get = (path) => api(path, { method: 'GET' });
export const post = (path, body) => api(path, { method: 'POST', body });
export const put = (path, body) => api(path, { method: 'PUT', body });
export const del = (path, body) => api(path, { method: 'DELETE', body });

/** Upload raw student photo bytes (image/webp, image/jpeg, image/png). */
export function uploadPhoto(studentId, blob) {
  return api(`/students/${studentId}/photo`, {
    method: 'PUT',
    body: blob,
    raw: true,
    headers: {
      'Content-Type': blob.type || 'image/jpeg',
    },
  });
}
