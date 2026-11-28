import { useSyncExternalStore } from 'react';

let boundDb = null;
let onlineListenersBound = false;

let state = {
  online: typeof navigator !== 'undefined' ? navigator.onLine : true,
  syncing: false,
  pending: 0,
  failed: 0,
  lastSync: null,
  authRequired: false,
  ready: false,
  initialized: false,
};

const listeners = new Set();

function emit() {
  for (const fn of listeners) {
    fn();
  }
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getSyncStatus() {
  return state;
}

export function setSyncStatus(patch) {
  let changed = false;
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.is(state[k], v)) {
      changed = true;
      break;
    }
  }
  if (!changed) return state;
  state = { ...state, ...patch };
  emit();
  return state;
}

export async function refreshSyncStatus(db = boundDb) {
  if (!db) return state;
  const [pending, failed, cursorRow, lastSyncRow] = await Promise.all([
    db.outbox.where('status').equals('pending').count(),
    db.outbox.where('status').equals('failed').count(),
    db.meta.get('cursor'),
    db.meta.get('lastSync'),
  ]);
  return setSyncStatus({
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    pending,
    failed,
    lastSync: lastSyncRow?.value ?? null,
    ready: cursorRow !== undefined && cursorRow.value !== undefined && cursorRow.value !== null,
    initialized: true,
  });
}

export function bindStatusDb(db) {
  boundDb = db;
  if (!onlineListenersBound && typeof window !== 'undefined') {
    onlineListenersBound = true;
    window.addEventListener('online', () => setSyncStatus({ online: true }));
    window.addEventListener('offline', () => setSyncStatus({ online: false }));
  }
  return refreshSyncStatus(db);
}

export function clearAuthRequired() {
  setSyncStatus({ authRequired: false });
}

export function useSyncStatus() {
  return useSyncExternalStore(subscribe, getSyncStatus, getSyncStatus);
}
