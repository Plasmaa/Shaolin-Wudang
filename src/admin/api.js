import { offlineError } from './offline/errors.js';
import { notifyFileChange, notifyPhotoChange } from './offline/photos.js';
import { db, local } from './offline/runtime.js';
import { scheduleSync } from './offline/sync.js';

const API_BASE = '/api';

/**
 * Attach non-enumerable offline metadata to a shallow copy of cached JSON data
 * so `Object.keys`, spreads, arrays, and JSON serialization are unaffected.
 */
function attachCachedMeta(data, at) {
  if (data == null || typeof data !== 'object') return data;
  const copy = Array.isArray(data) ? data.slice() : { ...data };
  Object.defineProperty(copy, '__cachedAt', {
    value: at,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(copy, '__offline', {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return copy;
}

/**
 * Call the backend JSON/binary API under /api, routing matched endpoints to local
 * IndexedDB handlers first and falling back to the network for auth/analytics/export/photos.
 * Automatically redirects to /admin/login on 401 for non-/auth/* routes.
 */
export async function api(path, { method = 'GET', body, raw = false, headers = {} } = {}) {
  const upperMethod = method.toUpperCase();

  if (!raw) {
    let parsedBody = body;
    if (typeof body === 'string') {
      try {
        parsedBody = JSON.parse(body);
      } catch {
        parsedBody = body;
      }
    }
    const localResult = await local.handle(upperMethod, path, parsedBody);
    if (localResult.matched) {
      return localResult.data;
    }
  }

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

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: upperMethod,
      credentials: 'same-origin',
      headers: reqHeaders,
      body: upperMethod === 'GET' || upperMethod === 'HEAD' ? undefined : reqBody,
    });
  } catch {
    if (upperMethod === 'GET' && !raw && !path.startsWith('/auth/')) {
      const cached = await db.httpCache.get(path).catch(() => null);
      if (cached) {
        return attachCachedMeta(cached.data, cached.at);
      }
    }
    const err = offlineError();
    err.offline = true;
    throw err;
  }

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

  if (
    upperMethod === 'GET' &&
    !raw &&
    !path.startsWith('/auth/') &&
    contentType.includes('application/json') &&
    data !== null
  ) {
    await db.httpCache.put({ path, data, at: Date.now() }).catch(() => {});
  }

  return raw && !contentType.includes('application/json') ? res : data;
}

export const get = (path) => api(path, { method: 'GET' });
export const post = (path, body) => api(path, { method: 'POST', body });
export const put = (path, body) => api(path, { method: 'PUT', body });
export const del = (path, body) => api(path, { method: 'DELETE', body });

/**
 * Queue raw file bytes for a PUT to `path` (e.g. `/api/documents/:id/file`, `/api/products/:id/image`).
 * Uploaded by the sync engine after the outbox drains; one pending file per path (a newer one replaces it).
 * Returns an immediate object-URL preview.
 */
export async function queueUpload(path, blob) {
  await db.fileQueue.put({ path, blob, type: blob?.type || 'application/octet-stream', at: Date.now() });
  notifyFileChange(path);
  scheduleSync(2000);
  const previewUrl =
    typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : '';
  return { preview_url: previewUrl };
}

/** Queue raw student photo bytes (image/webp, image/jpeg, image/png) for sync and return an immediate preview URL. */
export async function uploadPhoto(studentId, blob) {
  const id = Number(studentId);
  await db.photoQueue.put({
    studentId: id,
    blob,
    type: blob?.type || 'image/jpeg',
    at: Date.now(),
  });
  notifyPhotoChange(id);
  scheduleSync(2000);
  const photoUrl =
    typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(blob) : '';
  return { photo_url: photoUrl };
}
