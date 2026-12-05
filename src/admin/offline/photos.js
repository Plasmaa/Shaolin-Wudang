import { useEffect, useState } from 'react';

let boundDb = null;
const listeners = new Set();

export function bindPhotosDb(db) {
  boundDb = db;
}

export function notifyPhotoChange(studentId) {
  const normalized = studentId != null && studentId !== '' ? Number(studentId) : null;
  for (const fn of listeners) {
    fn(normalized);
  }
}

/**
 * Resolve a student's display photo URL.
 * Prefers any queued local photo blob in db.photoQueue (creating and revoking an object URL),
 * otherwise falls back to `fallbackUrl` (e.g. `/api/photos/...`).
 */
export function usePhoto(studentId, fallbackUrl) {
  const normalizedId = studentId != null && studentId !== '' ? Number(studentId) : null;
  const validId = normalizedId != null && Number.isFinite(normalizedId) ? normalizedId : null;
  const [queued, setQueued] = useState(null);

  useEffect(() => {
    if (validId == null || !boundDb) {
      return undefined;
    }

    let active = true;
    let objectUrl = null;

    const revoke = () => {
      if (objectUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };

    const load = async () => {
      try {
        const entry = await boundDb.photoQueue.get(validId);
        if (!active) return;
        revoke();
        if (entry?.blob && typeof URL !== 'undefined' && URL.createObjectURL) {
          objectUrl = URL.createObjectURL(entry.blob);
          setQueued({ id: validId, url: objectUrl });
        } else {
          setQueued(null);
        }
      } catch {
        if (active) setQueued(null);
      }
    };

    load();

    const onChange = (changedId) => {
      if (changedId == null || changedId === validId) {
        load();
      }
    };
    listeners.add(onChange);

    return () => {
      active = false;
      listeners.delete(onChange);
      revoke();
    };
  }, [validId, fallbackUrl]);

  const activeQueuedUrl = validId != null && queued?.id === validId ? queued.url : null;
  return activeQueuedUrl || fallbackUrl || null;
}

// ---- generic queued files (fileQueue, keyed by upload path) ----------------------------------
const fileListeners = new Set();

export function notifyFileChange(path) {
  for (const fn of fileListeners) fn(path ?? null);
}

/**
 * Resolve a file URL that may still be waiting in db.fileQueue.
 * Returns `{ url, pending }`: an object URL for the queued blob (pending=true) when `uploadPath`
 * is queued, otherwise `fallbackUrl` (pending=false). Re-checks when the queue changes.
 */
export function useQueuedFile(uploadPath, fallbackUrl) {
  const [queued, setQueued] = useState(null);

  useEffect(() => {
    if (!uploadPath || !boundDb?.fileQueue) return undefined;
    let active = true;
    let objectUrl = null;
    const revoke = () => {
      if (objectUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        URL.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };
    const load = async () => {
      try {
        const entry = await boundDb.fileQueue.get(uploadPath);
        if (!active) return;
        revoke();
        if (entry?.blob && typeof URL !== 'undefined' && URL.createObjectURL) {
          objectUrl = URL.createObjectURL(entry.blob);
          setQueued({ path: uploadPath, url: objectUrl, type: entry.type });
        } else {
          setQueued(null);
        }
      } catch {
        if (active) setQueued(null);
      }
    };
    load();
    const onChange = (changed) => {
      if (changed == null || changed === uploadPath) load();
    };
    fileListeners.add(onChange);
    return () => {
      active = false;
      fileListeners.delete(onChange);
      revoke();
    };
  }, [uploadPath]);

  if (uploadPath && queued?.path === uploadPath) {
    return { url: queued.url, pending: true, type: queued.type };
  }
  return { url: fallbackUrl || null, pending: false, type: null };
}
