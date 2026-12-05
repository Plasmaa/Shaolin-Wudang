import { applyPull } from './core.js';

/**
 * Create a sync engine bound to a Dexie replica and fetch implementation.
 * Implements docs/sync.md §5: single-flight lock + rerun flag, ordered push,
 * benign replay handling, photoQueue upload, and pull-when-clear.
 */
export function createSyncEngine({
  db,
  fetchImpl = (...args) => globalThis.fetch(...args),
  onStatusChange,
  onPull,
  onPhotoUploaded,
  onFileUploaded,
} = {}) {
  let running = false;
  let rerun = false;
  let activePromise = null;
  let debounceTimer = null;
  let loopCleanup = null;
  const pullListeners = new Set();
  if (onPull) pullListeners.add(onPull);

  async function readCounts() {
    const [pending, failed, cursorRow, lastSyncRow] = await Promise.all([
      db.outbox.where('status').equals('pending').count(),
      db.outbox.where('status').equals('failed').count(),
      db.meta.get('cursor'),
      db.meta.get('lastSync'),
    ]);
    return {
      online: typeof navigator !== 'undefined' ? navigator.onLine : true,
      pending,
      failed,
      lastSync: lastSyncRow?.value ?? null,
      ready: cursorRow !== undefined && cursorRow.value !== undefined && cursorRow.value !== null,
      initialized: true,
    };
  }

  async function emitStatus(extra = {}) {
    if (!onStatusChange) return;
    const counts = await readCounts();
    onStatusChange({ ...counts, ...extra });
  }

  async function pushOneOp(op) {
    let res;
    try {
      const hasBody = op.body !== null && op.body !== undefined;
      res = await fetchImpl(`/api${op.path}`, {
        method: op.method,
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: hasBody ? JSON.stringify(op.body) : undefined,
      });
    } catch {
      return { outcome: 'network_error' };
    }

    if (res.status === 401) {
      return { outcome: 'unauthorized' };
    }
    if (res.ok) {
      return { outcome: 'ok' };
    }

    const data = await res.json().catch(() => null);
    const code = data?.error || 'unknown_error';

    // Benign replay rules (docs/sync.md §5)
    if (res.status === 404 && op.method === 'DELETE') {
      return { outcome: 'ok' };
    }
    if (
      res.status === 409 &&
      (code === 'already_paused' || code === 'duplicate_tuition_month')
    ) {
      return { outcome: 'ok' };
    }
    if (res.status === 409 && code === 'sn_taken' && op.body?.id != null) {
      try {
        const check = await fetchImpl(`/api/students/${encodeURIComponent(op.body.id)}`, {
          method: 'GET',
          credentials: 'same-origin',
        });
        if (check.status === 401) return { outcome: 'unauthorized' };
        if (check.ok) return { outcome: 'ok' };
      } catch {
        return { outcome: 'network_error' };
      }
    }

    return { outcome: 'failed', error: { status: res.status, code } };
  }

  async function pushPhotos() {
    const photos = await db.photoQueue.toArray();
    photos.sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const entry of photos) {
      let res;
      try {
        res = await fetchImpl(`/api/students/${encodeURIComponent(entry.studentId)}/photo`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': entry.type || entry.blob?.type || 'image/jpeg' },
          body: entry.blob,
        });
      } catch {
        return 'network_error';
      }
      if (res.status === 401) return 'unauthorized';
      if (res.ok) {
        await db.photoQueue.delete(entry.studentId);
        onPhotoUploaded?.(entry.studentId);
      }
    }
    return 'ok';
  }

  /**
   * Upload queued raw files (student documents, product images): PUT entry.blob to entry.path.
   * A 4xx other than 401 can never succeed (bad type, too large, row deleted), so the entry is
   * dropped instead of retried forever; 5xx and network errors keep it for the next run.
   */
  async function pushFiles(uploaded) {
    if (!db.fileQueue) return 'ok';
    const files = await db.fileQueue.toArray();
    files.sort((a, b) => (a.at || 0) - (b.at || 0));
    for (const entry of files) {
      let res;
      try {
        res = await fetchImpl(entry.path, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': entry.type || entry.blob?.type || 'application/octet-stream' },
          body: entry.blob,
        });
      } catch {
        return 'network_error';
      }
      if (res.status === 401) return 'unauthorized';
      if (res.ok || (res.status >= 400 && res.status < 500)) {
        if (!res.ok) console.warn('Dropping queued upload', entry.path, res.status);
        await db.fileQueue.delete(entry.path);
        uploaded.push(entry.path);
      }
    }
    return 'ok';
  }

  async function runOnce() {
    let stopEarly = false;

    // 1. Push pending outbox ops in seq order.
    const ops = await db.outbox.where('status').equals('pending').sortBy('seq');
    for (const op of ops) {
      const result = await pushOneOp(op);
      if (result.outcome === 'network_error') {
        stopEarly = true;
        break;
      }
      if (result.outcome === 'unauthorized') {
        onStatusChange?.({ authRequired: true });
        stopEarly = true;
        break;
      }
      if (result.outcome === 'ok') {
        await db.outbox.delete(op.seq);
      } else {
        await db.outbox.update(op.seq, { status: 'failed', error: result.error });
      }
    }

    if (stopEarly) return { stopEarly: true };

    // 2. Push queued photos.
    const photoOutcome = await pushPhotos();
    if (photoOutcome === 'network_error') {
      return { stopEarly: true };
    }
    if (photoOutcome === 'unauthorized') {
      onStatusChange?.({ authRequired: true });
      return { stopEarly: true };
    }

    // 2b. Push queued files (documents, product images). Their rows were created by outbox ops above.
    // Listeners are told only after the pull below, so the UI never sees a row whose queued
    // file is gone but whose server file_url hasn't arrived yet.
    const uploadedFiles = [];
    const notifyFiles = () => uploadedFiles.forEach((path) => onFileUploaded?.(path));
    const fileOutcome = await pushFiles(uploadedFiles);
    if (fileOutcome === 'network_error') {
      notifyFiles();
      return { stopEarly: true };
    }
    if (fileOutcome === 'unauthorized') {
      notifyFiles();
      onStatusChange?.({ authRequired: true });
      return { stopEarly: true };
    }
    try {
      return await pullIfClear();
    } finally {
      notifyFiles();
    }
  }

  async function pullIfClear() {
    // 3. Pull only if no pending ops remain.
    const remainingPending = await db.outbox.where('status').equals('pending').count();
    if (remainingPending === 0) {
      const needsFullRow = await db.meta.get('needsFullPull');
      const cursorRow = await db.meta.get('cursor');
      const since = needsFullRow?.value ? 0 : (cursorRow?.value ?? 0);

      let pullRes;
      try {
        pullRes = await fetchImpl(`/api/sync/pull?since=${encodeURIComponent(since)}`, {
          method: 'GET',
          credentials: 'same-origin',
        });
      } catch {
        return { stopEarly: true };
      }

      if (pullRes.status === 401) {
        onStatusChange?.({ authRequired: true });
        return { stopEarly: true };
      }
      if (pullRes.ok) {
        const payload = await pullRes.json();
        if (!(await applyPull(db, payload))) {
          // A write was queued mid-pull; push it and pull again rather than overwrite it.
          rerun = true;
          return { stopEarly: false };
        }
        if (needsFullRow?.value) {
          await db.meta.delete('needsFullPull');
        }
        onStatusChange?.({ authRequired: false });
        for (const fn of pullListeners) {
          await fn(payload);
        }
      }
    }

    return { stopEarly: false };
  }

  function syncNow() {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    if (running) {
      rerun = true;
      return activePromise;
    }

    running = true;
    activePromise = (async () => {
      await emitStatus({ syncing: true });
      try {
        while (true) {
          rerun = false;
          const { stopEarly } = await runOnce();
          if (stopEarly || !rerun) {
            rerun = false;
            break;
          }
        }
      } finally {
        running = false;
        await emitStatus({ syncing: false });
      }
    })();

    return activePromise;
  }

  function scheduleSync(ms = 2000) {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      syncNow();
    }, ms);
  }

  async function redownloadAll() {
    await db.meta.put({ key: 'needsFullPull', value: true });
    return syncNow();
  }

  async function retryOp(seq) {
    await db.outbox.update(seq, { status: 'pending', error: null });
    await emitStatus();
    return syncNow();
  }

  async function discardOp(seq) {
    await db.outbox.delete(seq);
    await emitStatus();
    return redownloadAll();
  }

  async function pendingCount() {
    return db.outbox.where('status').equals('pending').count();
  }

  function startSyncLoop() {
    if (loopCleanup) return loopCleanup;

    const onOnline = () => {
      onStatusChange?.({ online: true });
      syncNow();
    };
    const onOffline = () => {
      onStatusChange?.({ online: false });
    };
    const onVisibility = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        (typeof navigator === 'undefined' || navigator.onLine !== false)
      ) {
        syncNow();
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }

    const intervalId = setInterval(() => {
      const online = typeof navigator === 'undefined' || navigator.onLine !== false;
      const visible =
        typeof document === 'undefined' || document.visibilityState === 'visible';
      if (online && visible) {
        syncNow();
      }
    }, 60_000);

    syncNow();

    loopCleanup = () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      clearInterval(intervalId);
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      loopCleanup = null;
    };

    return loopCleanup;
  }

  function addPullListener(fn) {
    pullListeners.add(fn);
    return () => pullListeners.delete(fn);
  }

  return {
    syncNow,
    scheduleSync,
    redownloadAll,
    retryOp,
    discardOp,
    startSyncLoop,
    pendingCount,
    addPullListener,
  };
}

let defaultEngine = null;

export function configureSync(options) {
  defaultEngine = createSyncEngine(options);
  return defaultEngine;
}

function getEngine() {
  if (!defaultEngine) {
    throw new Error('Sync engine is not configured. Import runtime.js or call configureSync().');
  }
  return defaultEngine;
}

export const syncNow = () => getEngine().syncNow();
export const scheduleSync = (ms = 2000) => getEngine().scheduleSync(ms);
export const redownloadAll = () => getEngine().redownloadAll();
export const retryOp = (seq) => getEngine().retryOp(seq);
export const discardOp = (seq) => getEngine().discardOp(seq);
export const startSyncLoop = () => getEngine().startSyncLoop();
export const pendingCount = () => getEngine().pendingCount();
export const addPullListener = (fn) => getEngine().addPullListener(fn);
