# Offline sync contract

The admin panel is **local-first**. Pages call `src/admin/api.js` exactly as before. `api.js` routes each call to a **local handler** that works on an IndexedDB replica (Dexie), and the **sync engine** moves changes between the replica and D1. The server stays authoritative, and conflicts resolve as last write wins.

## 1. IDs
- `newId()` (`shared/ids.ts`): `Date.now() * 1000 + randomInt(0, 999)`, strictly increasing per process (if ≤ last, use last + 1). It's a safe integer until year ~2255.
- The client generates the IDs of every top-level row it creates and sends them to the server. The server uses `newId()` whenever an ID isn't supplied (cron, sale children, stock moves, sale items).
- **Create endpoints accept these optional client IDs** (positive safe integers). Each is **idempotent**: if a row with the given primary `id` already exists, the server returns `200` with the same response shape and has **no side effects**.

| Endpoint | Optional ID fields |
|---|---|
| `POST /students` | `id`, `party_id`, `admission_charge_id`, `promotion_id` |
| `POST /parties` | `id` |
| `POST /charges` | `id` |
| `POST /txns` | `id` |
| `POST /products` | `id` |
| `POST /products/:id/stock` | `txn_id` (idempotent on `txn_id` for purchases; `adjust` has no ID and isn't idempotent, so the client sends it once) |
| `POST /sales` | `id`, `charge_id`, `txn_id` |
| `POST /belts` | `id` |
| `POST /students/:id/promote` | `id`, `charge_id` |
| `POST /students/:id/pause` | `id` |
| `POST /categories` | `id` |

- `POST /dues/generate`, `PUT /attendance` and all `PUT`/`DELETE` routes are already idempotent by nature.

## 2. Server change log and pull
- Table `change_log(seq INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT, row_id TEXT, op TEXT CHECK(op IN ('upsert','delete')), at INTEGER)`. It's filled by AFTER INSERT/UPDATE/DELETE triggers on the synced tables.
- **Synced tables** and their row keys:

| Table | Row key |
|---|---|
| `student`, `party`, `belt`, `belt_promotion`, `fee_pause`, `charge`, `txn`, `category`, `product`, `stock_move`, `sale`, `sale_item` | `id` |
| `attendance` | `student_id || '|' || date` |
| `setting` | `key` |

- Never synced: `admin_user`, `session`, `login_attempt`, `change_log`.
- `GET /api/sync/pull?since=<seq>` (auth required) returns:
```json
{
  "cursor": 123,
  "full": false,
  "tables": { "student": [ {"id": 1, "...all columns": "..."} ], "attendance": [ ... ] },
  "deletes": [ { "tbl": "charge", "row_id": "1750000000000123" } ]
}
```
  - `since` missing or `0`, or older than the oldest retained `seq`, returns `full: true`. `tables` then holds **every row of every synced table** and `deletes` is empty.
  - Otherwise it returns the **current** rows for every key with an `upsert` after `since`. A key whose latest op is `delete` goes in `deletes`.
  - `cursor` is the max `seq` at read time; for an empty log it's `0`.
  - Rows are raw table rows (all columns, SQL names). Booleans stay `0`/`1` and money stays integer taka.
  - Change-log rows older than 90 days are pruned opportunistically.

## 3. Client storage (`src/admin/offline/db.js`, Dexie)
- One store per synced table with the **same name and columns**. Primary keys: `id`, `[student_id+date]` for `attendance`, `key` for `setting`.
- Each row may carry `_op` (the `opId` of the pending local op that **created** it). Rows coming from the server never have `_op`.
- `outbox`: `++seq, opId, method, path, body (JSON), status ('pending'|'failed'), error, createdAt`
- `meta`: `key` → value. Keys: `cursor`, `lastSync`, `user`.
- `httpCache`: `path` → `{ data, at }`. Last network GET responses for non-local routes (analytics).
- `photoQueue`: `studentId` → `{ blob, type, at }`.

## 4. Local handlers (`src/admin/offline/handlers/*.js`)
```js
// register in src/admin/offline/handlers/index.js
export default [
  ['GET', '/students', listStudents],
  ['GET', '/students/:id', getStudent],
  ['POST', '/students', createStudent],
  // ...
];

// handler signature
async function handler({ params, query, body, db, ctx }) -> responseJson
// throw new ApiError(status, code, details?)  (from src/admin/offline/errors.js)
```
- **Response shapes must match `docs/api.md` exactly.** Parity tests compare them deep-equal with the server, after normalizing key order.
- **`ctx` provides:**
  - `newId()`
  - `today()` / `currentMonth()` (Asia/Dhaka, from `shared/dates.ts`)
  - `enqueue(method, path, body)`: appends an outbox op and returns `opId`
  - `opId`: the ID the next `enqueue` will use, for tagging created rows `_op`
- **Write handlers** must, in one Dexie transaction:
  1. Validate like the server and throw the same error codes, at least for the ones the UI handles: `sn_taken`, `insufficient_stock`, `walk_in_must_pay_full`, `already_paused`, `has_records`, `in_use`, `linked_to_sale`, `is_student`, `duplicate_tuition_month`, `system`, `key_taken`.
  2. Fill in every client ID (`body.id ?? ctx.newId()` and so on).
  3. Apply the change to the replica, mirroring server side effects (party for a student, admission charge, stock decrement, sale charge/txn, and so on). Tag created rows `_op: ctx.opId`.
  4. Call `ctx.enqueue(method, path, bodyWithIds)` with the **server path and full body**.
  5. Return the same response the server would.
- **Read handlers** compute from the replica using `shared/ledger.ts` (`allocateFifo`) and `shared/dates.ts`. `photo_url` is `/api/photos/<photo_key>` or null.
- **Not local**, so they use the network, with GET responses cached in `httpCache` and served from it offline: `/auth/*`, `/analytics/*`, `/export/*`, `PUT /students/:id/photo` (see photos).
  - `/settings` and `/categories` **are** local, like everything else. `POST /auth/password` while offline throws `ApiError(503, 'offline')`.

## 5. Sync engine (`src/admin/offline/sync.js`)
**Triggers:** app start, `online` event, 2 s after any enqueue (debounced), every 60 s while online and visible, `visibilitychange` → visible. One run at a time (lock). A run requested during a run schedules one more.

**Run:**
1. **Push.** Take outbox ops with `status='pending'` in `seq` order and `fetch` them to the network with the stored method, path and body.
   - `2xx`: delete the op.
   - Network failure: stop the run (stay offline).
   - `401`: stop and set `status.authRequired = true`.
   - Benign replay codes count as success: `404` on DELETE, `409 already_paused`, `409 duplicate_tuition_month`, `409 sn_taken` only when the student `id` already exists server-side (the server returns 200 for an idempotent replay instead; this is a safety net).
   - Any other `4xx`/`5xx`: set `status='failed'`, store `error = {status, code}`, and continue with the next op.
2. **Photo uploads:** push each `photoQueue` entry with `PUT /students/:id/photo`, then delete the entry.
3. **Pull,** only if no `pending` ops remain:
   - `GET /api/sync/pull?since=cursor`.
   - If `full`, clear all synced stores first.
   - Upsert rows, apply deletes, then **delete every row that still has `_op`**: leftovers of confirmed ops whose server rows have different IDs or were rejected.
   - Store `cursor` and `lastSync`.
4. Update `status`.

**Failed ops:** shown on `/admin/sync`.
- **Retry** sets the op back to pending and runs sync.
- **Discard** deletes the op and runs a **full re-download** (`cursor = 0`) to drop its local effects.

**Logout:** blocked with a warning while any op is pending. On logout, clear all stores and `meta`.

## 6. Status (`src/admin/offline/status.js`)
`useSyncStatus()` → `{ online, syncing, pending, failed, lastSync, authRequired, ready }`. `ready` = the first full pull has completed (the panel shows a "Downloading data…" screen before that). `syncNow()` and `redownloadAll()` are exported.
