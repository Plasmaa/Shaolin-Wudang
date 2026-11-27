# update.md — project snapshot

## 1. Goal
Public marketing site for Shaolin & Wudang Kung-Fu School Bangladesh, plus a private admin panel at `/admin` for the teacher. The panel replaces two apps: MyClass (daily attendance) and Khatabook (fees, expenses, product sales). It also adds analytics. It has a single admin user, is mobile-first, and has an English/Bangla toggle.

## 2. Stack
- Frontend: React 19, React Router 7, Vite 7, Tailwind v4 (via `@tailwindcss/vite`, theme in `src/index.css` `@theme`: `shaolin-gold #d4af37`, `shaolin-dark #1a1a1a`, `shaolin-black #0f0f0f`). Admin also uses `@tanstack/react-query` v5 and `recharts` v3 (Dashboard chunk only).
- Backend: one Cloudflare Worker (Hono 4 + zod 4, TypeScript), D1 (SQLite) binding `DB`, R2 binding `PHOTOS`, Cron `0 0 1 * *`. **Cloudflare only.** No other services.
- Build/dev: `@cloudflare/vite-plugin` (Vite dev runs the Worker with local D1/R2), wrangler 4.
- Tests: vitest 4.1 + `@cloudflare/vitest-pool-workers` 0.23. The vitest config pins miniflare `compatibilityDate: '2026-08-22'` because the bundled workerd is older than the wrangler `compatibility_date` 2026-11-01. The package is now renamed `@cloudflare/vitest-plugin`; migrate later.

## 3. Architecture
```
Browser SPA ── / , /about (public, eager)  ── /admin/* (lazy AdminApp, each page lazy)
     │ fetch /api/* with cookie `sid`
Worker (assets.run_worker_first: /api/*, SPA fallback for everything else)
  Hono app basePath /api → middleware: requireJsonForMutations → requireAuth (except POST /api/auth/login)
  routes/* → D1 (DB) / R2 (PHOTOS)
  scheduled() → generateTuition(DB, currentMonthDhaka())
```
- **Money model:**
  - `charge` = what a party owes. No cash moves. `waived=1` rows are excluded.
  - `txn` = real cash in/out. This *is* the cashbook.
  - Party balance = Σcharge − Σtxn(in) + Σtxn(out). A positive balance means they owe the school.
  - Every student has exactly one `party` (kind `student`). Other ledger people are `customer`/`other`.
- **Paid status:** FIFO. Credits pay the oldest charges first (`allocateFifo` in `worker/lib/ledger.ts`). The dues page and statements both use it.
- **Monthly tuition:**
  - `generateTuition(db, month)` (`worker/lib/dues.ts`) is a single `INSERT OR IGNORE … SELECT`. It covers active students with `monthly_fee>0` whose admission month ≤ month and who have no `fee_pause` covering the month.
  - The partial unique index `uq_charge_tuition_month(party_id, month) WHERE category='tuition'` makes it idempotent, so waived months are never re-created.
  - It runs from the cron and from the `POST /api/dues/generate` button.
- **Pause/resume:** `fee_pause(from_month, to_month NULL = open)`. Resume sets `to_month = prevMonth(resume_month)`, or deletes the pause if that would end before `from_month`.
- **Sales:** one `db.batch()` (a D1 transaction) writes sale, items, stock moves, `product.stock_qty`, a `charge` (if party), and a `txn in` (paid now). New ids are referenced via `(SELECT MAX(id) FROM sale)`, which is safe inside the batch. Walk-ins must pay in full. Deleting a sale restores stock, and FK cascades remove the linked charge/txn/moves.
- **Dates:** everything is Asia/Dhaka (UTC+6, no DST) via `worker/lib/dates.ts` (`todayDhaka`, `currentMonthDhaka`, `prevMonth`, `nextMonth`, `monthsBetween`). Money is INTEGER taka.

## 4. File map
- `wrangler.jsonc`: Worker config. D1 `shaolin-wudang` (id `af5eba6c-…`, APAC), R2 bucket `shaolin-wudang-photos`.
- `migrations/0001_init.sql`: full schema plus seeds (9 belts en/bn, income/expense categories with `system=1` for app-used keys, settings incl. WhatsApp templates).
- `docs/api.md`: **the API contract.** Frontend and backend both follow it. Update it first when changing endpoints.
- `worker/index.ts`: app wiring, onError/notFound, cron handler. `worker/env.ts`: `Env`, `AppEnv`.
- `worker/lib/`:
  - `auth.ts`: PBKDF2-SHA256 100k iterations (the Workers max), session token sha256-hashed in `session`, cookie `sid` (HttpOnly, Secure, SameSite=Strict, 30d, sliding), login throttle (5 failures / 15 min / IP in `login_attempt`), JSON-only mutations (415) except photo upload.
  - `http.ts`: `parse(zodSchema, data)` (400 `validation`) and `err()`.
  - `ledger.ts`: `partyBalances`, `allocateFifo`.
  - `dues.ts`: `generateTuition`.
  - `dates.ts`.
- `worker/routes/`:
  - `auth.ts`
  - `students.ts`: students CRUD, photo upload/serve via `/api/photos/:key`.
  - `belts.ts`: belts, promote, promotions.
  - `attendance.ts`
  - `ledger.ts`: parties, statement, charges.
  - `cashbook.ts`: txns.
  - `products.ts`: products, stock-in, sales.
  - `dues.ts`: dues, generate, pause/resume.
  - `analytics.ts`
  - `export.ts`: CSV with BOM.
  - `settings.ts`: settings and categories.
- `scripts/create-admin.mjs`: prompts for username/password and writes `.admin-seed.sql` (gitignored) to apply with `wrangler d1 execute`.
- `test/*.test.ts`: 8 files, 31 tests. `test/apply-migrations.ts` applies migrations per run.
- `src/App.jsx`: `PublicLayout` (Header/Outlet/Footer) for `/`, `/about`. `/admin/*` lazy-loads `src/admin/AdminApp.jsx`.
- `src/admin/` (shell files):
  - `AdminApp.jsx`: QueryClient, LangProvider, AuthGate (`/auth/me`), lazy routes.
  - `Layout.jsx`: sidebar on md+, bottom tabs on mobile.
  - `api.js`: `api/get/post/put/del/uploadPhoto`. Redirects to `/admin/login` on 401.
  - `components/ui.jsx`: shared primitives (Button, Input, Modal, Card, Badge, Avatar, MoneyText, ConfirmDialog…).
  - `lib/whatsapp.js`: `waLink`, `fillTemplate`.
  - `i18n/index.jsx`: `useT`, `useLang`, `fmtMoney`/`fmtDate`/`fmtNum`/`fmtMonth`. Dictionaries: `common.js`, `students.js`, `money.js`, `dashboard.js`, each `{en, bn}`.
- `src/admin/pages/` (helpers live in `students/`, `money/`, `dashboard/`):
  - Attendance (MyClass-style P/A toggles, batch save)
  - Students, StudentForm (client-side photo resize to ≤400px WebP)
  - StudentDetail (tabs: profile, attendance calendar, belts, fees/pause)
  - Belts
  - Khata, PartyStatement ("You gave" / "You got")
  - Cashbook
  - Products (stock + sales/cart)
  - Dues (month view, generate, waive, pause, WhatsApp reminders sheet)
  - Dashboard (KPIs and charts)
  - Settings (fees, templates, categories, password, CSV export)
  - More, Login

## 5. Conventions
- Worker: zod-validate every input with `parse()`. Bound params only; `IN (…)` placeholders are generated, never values. Use `db.batch()` for atomic multi-writes. Errors are `{error:'snake_code', details?}`. Lists are `{items}`.
- Frontend: JS (not TS), function components, react-query, every visible string goes through `t()` with real Bangla in the matching i18n file. Numbers and dates go through the formatters. Mobile-first with tap targets ≥44px.
- i18n is split per module so parallel work doesn't collide. Add keys to the module's own file.
- Photos are private: served only through the authenticated `/api/photos/*` route, never public R2.
- `student.reg_no` is labelled **"NID / Birth Certificate"** in the UI (`attendance.regPrefix`, `students.form.regNo` in `src/admin/i18n/students.js`); the DB column keeps the name `reg_no`. The CSV header is `nid_or_birth_certificate`.
- Date inputs: `src/index.css` sets `color-scheme: dark` and a gold calendar icon. `AdminApp.jsx` has a document click listener calling `showPicker()` on date/month/time inputs, because desktop Chromium only opens the picker from its icon (this was the "date selection not working" bug).
- Performance rules: public images are WebP in `src/assets` (the hero is one `<picture>`, so only one variant downloads). Font Awesome loads non-blocking (fontawesome+solid+brands only, SRI-pinned). The Noto Sans Bengali font is injected only by `AdminApp`. `public/_headers` makes `/assets/*` immutable for a year. Don't use `backdrop-blur` on fixed/sticky bars (janky on Android). Admin pages are `React.lazy`, and key chunks prefetch 2 s after load.

## 6. Commands
- `npm install`
- `npm run dev`: Vite with the Worker, local D1/R2 under `.wrangler/`. Run `npm run db:migrate:local` first.
- `npm run create-admin`, then `npx wrangler d1 execute DB --local|--remote --file=.admin-seed.sql`, then delete the file.
- `npm test` (vitest), `npm run lint`, `npm run build` (outputs `dist/client` + `dist/shaolin_wudang`), `npx tsc -p worker --noEmit`.
- First deploy:
  1. `npx wrangler login`
  2. `npx wrangler d1 create shaolin-wudang` and put the id into `wrangler.jsonc`
  3. `npx wrangler r2 bucket create shaolin-wudang-photos`
  4. `npm run db:migrate:remote`
  5. Create the admin (remote)
  6. `npm run deploy`

  Optionally connect the GitHub repo in Workers Builds (build `npm run build`, deploy `npx wrangler deploy`).
- Custom domain later: Workers → Settings → Domains & Routes. No code change is needed.

## 7. Config & secrets
- Bindings: `DB` (D1), `PHOTOS` (R2), `ASSETS`. No env vars or secrets are used at runtime.
- The admin password lives only as a PBKDF2 hash in D1. `.admin-seed.sql`, `.dev.vars*`, `.env*`, `.wrangler/` and `.playwright-mcp/` are gitignored.

## 8. Current state
- **Deployed 2026-11-27** to https://shaolin-wudang.zarifpious.workers.dev (Cloudflare account of the repo owner). Remote D1 is migrated, the admin user `admin` exists (password given to the user out-of-band; change it in Settings), and production data is empty. Live smoke test passed: public pages 200, `/api/*` 401 without cookie, login works. Also verified locally:
  - lint, build and tsc are clean, and 31/31 tests pass
  - an API smoke test (students, attendance, dues, payments, part-paid sale, analytics) passed
  - Playwright at 390px and 1280px: all 13 admin pages render, Bangla works, and there were 0 console errors
- Bundles: public `index` 251 KB, admin shell 106 KB, Dashboard (recharts) 511 KB, loaded only on that route.
- Not yet committed. The GitHub Pages workflow was deleted, and the old `base: '/Shaolin-Wudang/'` was removed.

## 9. Next steps / gotchas
- Redeploy with `npm run deploy`. New migrations: add `migrations/000N_*.sql` and run `npm run db:migrate:remote` **before** deploying code that needs them.
- Optional: connect the GitHub repo in Workers Builds for auto-deploy on push. Attach the custom domain when bought.
- **Gotcha:** `POST /sales` uses `UPDATE … WHERE stock_qty >= ?`. Under a concurrent oversell the update silently no-ops while the sale is still recorded. This is acceptable with one admin. Add a check if more users are ever added.
- **Gotcha:** changing the password doesn't revoke other sessions. Logging out deletes only the current session.
- **Gotcha:** the CSV export doesn't neutralise leading `=`/`+` (formula injection). The data is admin-entered only.
- **Gotcha:** the cron runs at 00:00 UTC = 06:00 Dhaka on the 1st. The dues page "Generate" button reruns it safely.
- Ideas: payment receipts, a student/parent read-only portal, an SMS gateway (needs a non-Cloudflare provider; the user declined it for now), migrating to `@cloudflare/vitest-plugin`, and optimising public-site images (teacher-mobile.png is 788 KB).
