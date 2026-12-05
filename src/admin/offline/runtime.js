import { createLocalApi, openDb } from './core.js';
import { bindPhotosDb, notifyFileChange, notifyPhotoChange } from './photos.js';
import { bindStatusDb, refreshSyncStatus, setSyncStatus } from './status.js';
import { configureSync, scheduleSync } from './sync.js';

export const db = openDb();

export const local = createLocalApi({
  db,
  onEnqueue: () => {
    refreshSyncStatus(db);
    scheduleSync(2000);
  },
});

bindStatusDb(db);
bindPhotosDb(db);
configureSync({
  db,
  onStatusChange: setSyncStatus,
  onPhotoUploaded: notifyPhotoChange,
  onFileUploaded: notifyFileChange,
});

if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
  navigator.storage.persist().catch(() => {});
}

/**
 * Clear all local Dexie data and reload to /admin/login.
 * Calls /api/auth/logout first when online (ignoring network errors).
 */
export async function logoutAndReset(queryClient) {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } catch {
      // Ignore network errors on logout
    }
  }
  if (queryClient) {
    queryClient.clear();
  }
  try {
    db.close();
    await db.delete();
  } catch {
    // Ignore IndexedDB deletion errors
  }
  if (typeof window !== 'undefined') {
    window.location.assign('/admin/login');
  }
}
