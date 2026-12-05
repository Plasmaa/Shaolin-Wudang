/**
 * Offline core: IndexedDB replica schema, local handler router and pull application.
 * Contract: docs/sync.md. Environment-agnostic (browser, or tests with fake-indexeddb).
 */
import Dexie from 'dexie';
import { newId } from '../../../shared/ids';
import { todayDhaka, currentMonthDhaka } from '../../../shared/dates';
import { ApiError } from './errors.js';

/** Synced tables → Dexie store definition (primary key first). `_op` marks optimistic rows. */
export const SYNCED_STORES = {
  student: 'id, sn, status, _op',
  party: 'id, student_id, kind, _op',
  belt: 'id, sort_order, _op',
  belt_promotion: 'id, student_id, belt_id, _op',
  attendance: '[student_id+date], date, student_id, _op',
  fee_pause: 'id, student_id, _op',
  charge: 'id, party_id, sale_id, category, month, _op',
  txn: 'id, party_id, sale_id, date, _op',
  category: 'id, &key, _op',
  product: 'id, _op',
  stock_move: 'id, product_id, sale_id, _op',
  sale: 'id, party_id, date, _op',
  sale_item: 'id, sale_id, product_id, _op',
  setting: 'key, _op',
  student_document: 'id, student_id, _op',
  shop_order: 'id, status, _op',
  shop_order_item: 'id, order_id, _op',
  product_image: 'id, product_id, _op',
};
export const SYNCED_TABLES = Object.keys(SYNCED_STORES);

const LOCAL_STORES = {
  outbox: '++seq, opId, status',
  meta: 'key',
  httpCache: 'path',
  photoQueue: 'studentId',
  fileQueue: 'path',
};

// Dexie v1 schema, frozen: v2 adds the documents/shop stores and fileQueue.
const V1_STORES = {
  student: 'id, sn, status, _op',
  party: 'id, student_id, kind, _op',
  belt: 'id, sort_order, _op',
  belt_promotion: 'id, student_id, belt_id, _op',
  attendance: '[student_id+date], date, student_id, _op',
  fee_pause: 'id, student_id, _op',
  charge: 'id, party_id, sale_id, category, month, _op',
  txn: 'id, party_id, sale_id, date, _op',
  category: 'id, &key, _op',
  product: 'id, _op',
  stock_move: 'id, product_id, sale_id, _op',
  sale: 'id, party_id, date, _op',
  sale_item: 'id, sale_id, product_id, _op',
  setting: 'key, _op',
  outbox: '++seq, opId, status',
  meta: 'key',
  httpCache: 'path',
  photoQueue: 'studentId',
};

// Dexie v2 schema, frozen: v3 adds product_image.
const V2_STORES = {
  ...V1_STORES,
  student_document: 'id, student_id, _op',
  shop_order: 'id, status, _op',
  shop_order_item: 'id, order_id, _op',
  fileQueue: 'path',
};

const forceFullPull = (tx) => tx.table('meta').put({ key: 'needsFullPull', value: true });

/** Open the replica. Pass `indexedDB`/`IDBKeyRange` to use a non-global implementation (tests). */
export function openDb({ name = 'sw-admin', indexedDB, IDBKeyRange } = {}) {
  const db = new Dexie(name, indexedDB ? { indexedDB, IDBKeyRange } : undefined);
  db.version(1).stores(V1_STORES);
  // v2: new synced tables and new product columns. Existing replicas only hold an incremental
  // cursor, so force one full snapshot to backfill rows that changed before the upgrade.
  // Every schema change = a new version whose upgrade forces one full pull (see docs/sync.md §3).
  db.version(2).stores(V2_STORES).upgrade(forceFullPull);
  db.version(3).stores({ ...SYNCED_STORES, ...LOCAL_STORES }).upgrade(forceFullPull);
  return db;
}

// ---- handler registry -------------------------------------------------------------------------
// Each handlers/*.js module default-exports an array of [method, pattern, handler].
const modules = import.meta.glob('./handlers/*.js', { eager: true });

function compile(pattern) {
  const keys = [];
  const source = pattern
    .split('/')
    .map((seg) => {
      if (seg.startsWith(':')) {
        keys.push(seg.slice(1));
        return '([^/]+)';
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { regex: new RegExp(`^${source}$`), keys };
}

const ROUTES = Object.values(modules)
  .flatMap((m) => m.default || [])
  .map(([method, pattern, handler]) => ({ method, pattern, handler, ...compile(pattern) }));

/** Find the local route for METHOD + path (path relative to /api, may include a query string). */
export function matchRoute(method, fullPath) {
  const [path, qs = ''] = fullPath.split('?');
  for (const r of ROUTES) {
    if (r.method !== method.toUpperCase()) continue;
    const m = r.regex.exec(path);
    if (!m) continue;
    const params = {};
    r.keys.forEach((k, i) => {
      params[k] = decodeURIComponent(m[i + 1]);
    });
    return { route: r, params, query: Object.fromEntries(new URLSearchParams(qs)) };
  }
  return null;
}

/**
 * Local API over a replica. `handle()` returns `{ matched: false }` when no local handler exists
 * (caller should use the network), otherwise `{ matched: true, data }` or throws ApiError.
 */
export function createLocalApi({ db, onEnqueue } = {}) {
  async function handle(method, fullPath, body) {
    const hit = matchRoute(method, fullPath);
    if (!hit) return { matched: false };
    const opId = crypto.randomUUID();
    let enqueued = false;
    const ctx = {
      opId,
      newId,
      today: () => todayDhaka(),
      currentMonth: () => currentMonthDhaka(),
      async enqueue(m, p, b) {
        await db.outbox.add({
          opId,
          method: m.toUpperCase(),
          path: p,
          body: b ?? null,
          status: 'pending',
          error: null,
          createdAt: Date.now(),
        });
        enqueued = true;
      },
    };
    const data = await hit.route.handler({
      params: hit.params,
      query: hit.query,
      body: body ?? {},
      db,
      ctx,
    });
    if (enqueued && onEnqueue) onEnqueue(opId);
    return { matched: true, data };
  }
  return { db, handle };
}

/** Parse a change_log row key back into the Dexie primary key for `tbl`. */
export function keyFor(tbl, rowId) {
  if (tbl === 'setting') return rowId;
  if (tbl === 'attendance') {
    const i = rowId.indexOf('|');
    return [Number(rowId.slice(0, i)), rowId.slice(i + 1)];
  }
  return Number(rowId);
}

/**
 * Apply a GET /api/sync/pull payload (docs/sync.md §2, §5.3).
 * Returns false (and changes nothing) if a local write was queued while the pull was in flight:
 * applying it then would revert that write, so the caller simply syncs again.
 */
export async function applyPull(db, payload) {
  const stores = SYNCED_TABLES.map((t) => db.table(t));
  return db.transaction('rw', [...stores, db.meta, db.outbox], async () => {
    if ((await db.outbox.where('status').equals('pending').count()) > 0) return false;
    // Rows of ops still in the outbox (failed ones) keep their optimistic state until discarded.
    const liveOps = new Set((await db.outbox.toArray()).map((o) => o.opId));
    if (payload.full) {
      for (const t of SYNCED_TABLES) await db.table(t).clear();
    }
    for (const [tbl, rows] of Object.entries(payload.tables || {})) {
      if (SYNCED_STORES[tbl] && rows.length) await db.table(tbl).bulkPut(rows);
    }
    for (const d of payload.deletes || []) {
      if (SYNCED_STORES[d.tbl]) await db.table(d.tbl).delete(keyFor(d.tbl, d.row_id));
    }
    // Optimistic rows of confirmed ops that the server did not return under the same key.
    for (const t of SYNCED_TABLES) {
      await db
        .table(t)
        .filter((row) => row._op != null && !liveOps.has(row._op))
        .delete();
    }
    await db.meta.bulkPut([
      { key: 'cursor', value: payload.cursor },
      { key: 'lastSync', value: Date.now() },
    ]);
    return true;
  });
}

export { ApiError };
