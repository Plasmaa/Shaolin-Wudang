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
