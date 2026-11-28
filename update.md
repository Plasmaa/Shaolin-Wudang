# update.md — project snapshot

## 1. Goal
Public marketing site for Shaolin & Wudang Kung-Fu School Bangladesh, plus a private **offline-first admin panel** at `/admin` for the teacher ("sir"). It replaces MyClass (attendance) and Khatabook (fees, expenses, product sales) and adds analytics. One admin user, mobile-first, English/Bangla. It ships as an installable web app (PWA) and an **Android APK** (a Trusted Web Activity) that works without internet and syncs to Cloudflare D1 automatically.

## 2. Stack
- Frontend: React 19, React Router 7, Vite 7, Tailwind v4 (`src/index.css` `@theme`: `shaolin-gold #d4af37`, `shaolin-dark #1a1a1a`, `shaolin-black #0f0f0f`), `@tanstack/react-query` v5, `recharts` v3 (Dashboard chunk only), **Dexie 4** (IndexedDB replica), **vite-plugin-pwa 2** (Workbox SW).
- Backend: one Cloudflare Worker (Hono 4 + zod 4, TS). D1 binding `DB`, R2 binding `PHOTOS`, Cron `0 0 1 * *`. **Cloudflare only**; GitHub only hosts code and the APK build.
- Android: hand-written TWA project in `android/` (androidbrowserhelper 2.7.4, AGP 8.9.1, Gradle 8.11.1, compile/target SDK 36, minSdk 24, JDK 17). Built in GitHub Actions.
- Tests: vitest 4.1 + `@cloudflare/vitest-pool-workers` 0.23 (miniflare pinned to compat date `2026-08-22`) + `fake-indexeddb` for parity tests.

## 3. Architecture
```
page → src/admin/api.js ─► local handler (src/admin/offline/handlers/*, Dexie replica)
                            reads: always local after first sync
                            writes: apply to replica (+ `_op` tag) and append to `outbox`
                       ─► network only: /auth/*, /analytics/*, /export/*, photos
                            (GET responses cached in `httpCache`, served when offline)
sync.js: push outbox FIFO → real Worker endpoints → photoQueue → GET /api/sync/pull?since=cursor → applyPull
Worker: Hono /api (requireJsonForMutations → requireAuth) → D1; triggers write change_log
SW (dist/client/sw.js): precaches app shell + all chunks; runtime-caches CDN fonts/icons and /api/photos/*
```
- **The contract is `docs/sync.md`.** Read it before touching sync.
- **IDs:** `shared/ids.ts` `newId()` = `Date.now()*1000 + rand(0..999)`, monotonic. The client generates the IDs of the rows it creates. Every create endpoint accepts optional client IDs and is **idempotent** (an existing ID returns 200 with no writes). `POST /dues/generate` accepts `ids: {party_id: charge_id}` so offline-generated tuition charges keep their IDs. The server uses `newId()` for any ID it creates.
- **Change tracking:** `migrations/0002_sync.sql`: `change_log(seq, tbl, row_id, op, at)` filled by AFTER INSERT/UPDATE/DELETE **triggers** on 14 tables. Row keys: attendance `student_id|date`, setting `key`, others `id`. Triggers make `meta.changes` ≥ 2 per insert, so never compare `changes === 1`.
- **Pull:** `worker/routes/sync.ts`. `since=0`, missing, or older than the pruned log returns a full snapshot; otherwise the latest rows plus deletes. The log is pruned after 90 days.
- **Sync rules (`src/admin/offline/sync.js`):**
  - **Push:**
    - Network error: stop.
    - 401: `authRequired`, and the queue is kept.
    - Benign replays count as success: 404 on DELETE, 409 `already_paused`/`duplicate_tuition_month`, `sn_taken` for the same ID.
    - Other errors: the op is marked `failed` and shown on `/admin/sync`, with Retry or Discard (Discard triggers a full re-download).
  - **Pull:** only when no pending ops remain. `applyPull` (`core.js`) re-checks this inside the Dexie transaction and returns false if a write arrived mid-pull, and the engine reruns. It deletes `_op` rows only for ops that are no longer in the outbox.
- **Conflicts:** last write wins (one phone is the main device).
- **Money model:**
  - `charge` = what someone owes (`waived=1` is excluded). `txn` = real cash, and it is the cashbook.
  - Balance = Σcharge − Σtxn(in) + Σtxn(out). Paid status is FIFO (`shared/ledger.ts allocateFifo`).
  - Every student has one `party`.
- **Tuition:** `generateTuition` (`worker/lib/dues.ts`) runs from the cron and the button, and is idempotent via `uq_charge_tuition_month`. Pause/resume: `fee_pause(from_month, to_month NULL=open)`.
- **Dates:** Asia/Dhaka via `shared/dates.ts`. Money is INTEGER taka.

## 4. File map
- `docs/api.md` (endpoint shapes), `docs/sync.md` (offline contract).
- `migrations/0001_init.sql` (schema and seeds), `0002_sync.sql` (change_log and triggers).
- `shared/`: `ids.ts`, `dates.ts`, `ledger.ts`. Pure TS, imported by both the Worker and the browser.
- `worker/index.ts` (wiring and cron), `worker/lib/` (`auth.ts` PBKDF2 + `sid` cookie + throttle; `http.ts` `parse`/`err`/`clientIdSchema`; `ledger.ts` `partyBalances`; `dues.ts`; `dates.ts` re-export).
- `worker/routes/`: auth, students (and photos), belts, attendance, ledger, cashbook, products (and sales), dues, analytics, export, settings, **sync**.
- `src/admin/offline/`:
  - `core.js` (Dexie schema `SYNCED_STORES`, handler registry via `import.meta.glob('./handlers/*.js')`, `createLocalApi`, `applyPull`)
  - `errors.js`
  - `runtime.js` (browser singletons, `logoutAndReset`)
  - `sync.js`
  - `status.js` (`useSyncStatus`)
  - `photos.js` (`usePhoto`)
  - `handlers/`: `students`, `belts`, `attendance`, `settings`, `products`, `ledger`, `cashbook`, `dues`, and `_common.js` (helpers; no default export).
- `src/admin/api.js`: local first, then network. `uploadPhoto` queues the blob in `photoQueue` and returns an object-URL preview.
- `src/admin/AdminApp.jsx`: AuthGate. Online it uses `/auth/me`; offline it uses `meta.user`. It shows "Downloading your data…" until the first full pull, starts the sync loop, shows the session-expired banner, and has lazy routes including `/admin/sync`.
- `src/admin/Layout.jsx`: sidebar/bottom tabs and the sync pill. `pages/Sync.jsx`: pending/failed ops, Sync now, Re-download.
- `src/admin/pages/*`, `students/`, `money/`, `dashboard/`: the UI. Pages only call `api.js` and are unaware of offline mode.
- `src/pwa/UpdatePrompt.jsx` ("New version available → Reload"); `vite.config.js` (PWA config, `manifest: false`).
- `public/admin-manifest.webmanifest` (scope `/admin/`, start `/admin/attendance`), `public/icons/`, `public/.well-known/assetlinks.json` (package `bd.shaolinwudang.admin` and the release cert SHA-256), `public/_headers` (immutable `/assets/*`).
- `android/`: TWA project. The host is defined once in `app/build.gradle` (`twaHost`). `README.md` covers the build and domain changes.
- `.github/workflows/android.yml`: on `android-v*` tags or manual dispatch, builds and signs the release APK and uploads the `shaolin-wudang-admin-apk` artifact.
- `test/`: 15 files, 58 tests. These cover the API, sync (`sync.test.ts`), the sync engine, and **parity tests** (`parity-*.test.ts`, via `test/helpers/parity.ts`) that require each local handler to return exactly the server's response.
- `keys/` (**gitignored, never commit**): `shaolin-wudang-release.p12`, `keystore-password.txt`, `cert.pem`.

## 5. Conventions
- **Changing any endpoint means changing three things:** the Worker route, the matching local handler, and a parity test. Response shapes must match exactly.
- New create endpoints must accept client IDs and be idempotent. New synced tables need triggers in a new migration, `SYNCED_STORES` in `core.js`, and pull support.
- Write handlers run in one Dexie transaction: fill IDs, apply side effects, tag created rows `_op`, call `ctx.enqueue(method, serverPath, bodyWithIds)`, and return the server shape.
- Worker: zod `parse()`, bound params only, and `db.batch()` for atomic writes. Errors are `{error:'snake_code'}`.
- Frontend: JS, every string through `t()` (en + real Bangla), formatters for numbers and dates, mobile-first. No `backdrop-blur` on fixed bars.
- `student.reg_no` is labelled "NID / Birth Certificate". Date inputs open via `showPicker()` on click (`AdminApp.jsx`) and use dark color-scheme CSS.

## 6. Commands
- `npm install`; `npm run db:migrate:local`; `npm run dev` (port 5173, SW disabled in dev). To test offline and the SW: `npm run build && npx vite preview --port 5198`.
- `npm test`, `npm run lint`, `npx tsc -p worker --noEmit`, `npm run build`.
- **Deploy:** `npm run db:migrate:remote` **first**, then `npx wrangler deploy` (or `npm run deploy`).
- **APK:** `git tag android-vX.Y.Z && git push origin android-vX.Y.Z` (or Actions → "Build Android TWA APK" → Run). Download the artifact from the run. The APK is only needed for app-shell changes (host, icons, package); web changes reach the app automatically.
- Admin user: `npm run create-admin`, then `wrangler d1 execute DB --remote --file=.admin-seed.sql`, then delete the file.

## 7. Config & secrets
- Runtime: bindings `DB`, `PHOTOS`, `ASSETS`. No runtime secrets.
- GitHub Actions secrets (repo Plasmaa/Shaolin-Wudang is **public**; secrets stay private): `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.
- The release key is local only, in `keys/` (gitignored). **The user must back it up.** Losing it means updating the app requires an uninstall/reinstall.
- Gitignored: `keys/`, `*.p12`, `*.jks`, `.admin-seed.sql`, `.dev.vars*`, `.env*`, `.wrangler/`, `.playwright-mcp/`.

## 8. Current state (2026-11-28)
- Live at https://shaolin-wudang.zarifpious.workers.dev with migrations 0001 and 0002 applied remotely. Production data is still empty, and admin user `admin` exists.
- The offline end-to-end test passed against the production build in Playwright:
  1. Log in, the first sync completes, and the SW takes control.
  2. Offline: save attendance and create a student, then reload while offline. The app boots from the SW, the data shows, and the pill reads "Offline · 2 pending".
  3. Online: the outbox drains, the pill shows "✓ Synced", and D1 has the student under the client ID.
- The signed APK builds in Actions (run for tag `android-v1.0.0-build3`). It hasn't yet been installed on a real phone (the user still has to do that test).
- Bundles: admin shell 367 KB (Dexie and handlers), Dashboard 512 KB. The SW precaches 34 entries (~1.7 MB).
- All work is merged into `main` (fast-forward on 2026-11-28). Deploys are manual (`wrangler deploy`), so pushing to `main` deploys nothing by itself.

## 9. Next steps / gotchas
- When the custom domain arrives:
  1. Change `twaHost` in `android/app/build.gradle`.
  2. Make `assetlinks.json` available on the new domain.
  3. Rebuild and reinstall the APK.
- The TWA needs Chrome on the phone. App data lives in Chrome's site storage; clearing Chrome data deletes unsynced changes. `navigator.storage.persist()` is requested.
- Before the first sync, sir must be online once to log in. Sessions last 30 days (sliding). After expiry, the queue is kept until he logs in again.
- Offline-generated sale items and stock moves get local IDs that the next pull replaces. Don't build features that reference those IDs while offline.
- Gotchas carried over: a concurrent oversell can silently skip the stock decrement; a password change doesn't revoke other sessions; the CSV export isn't formula-injection safe; the cron runs 06:00 Dhaka on the 1st.
- Ideas: payment receipts, a parent portal, an SMS gateway (declined for now), migrating to `@cloudflare/vitest-plugin`, and bumping GitHub Actions to Node 24-based versions (setup-java v5).
