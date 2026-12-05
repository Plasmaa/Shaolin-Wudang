# Admin API contract

Base: `/api`. All bodies and responses are JSON unless noted. Every route except `POST /api/auth/login`, `GET|HEAD /api/app/latest`, `GET|HEAD /api/app/download`, any `GET|HEAD /api/shop/*` and `POST /api/shop/orders` requires the `sid` session cookie (401 `{error:"unauthorized"}` otherwise).
Mutating requests (POST/PUT/DELETE) must send `Content-Type: application/json`, except the raw uploads: `PUT /students/:id/photo` and `PUT /product-images/:id/file` (`image/*`) and `PUT /documents/:id/file` (`image/*` or `application/pdf`). Others get 415 `unsupported_media_type`.
Owner-only routes (`/admin-users/*`, `/backups/*`) answer 403 `{error:"forbidden"}` to a session whose role is not `owner` (`requireOwner` in `worker/lib/auth.ts`).

Errors: `{ "error": "<code>", "details"?: any }` with 400 (validation), 401, 403, 404, 409 (conflict), 415, 429.
Lists: `{ "items": [...] }` (+ extra keys where stated).
Client IDs / offline sync: create endpoints accept optional client-generated IDs and are idempotent on them; `GET /api/sync/pull` feeds the offline replica — see `docs/sync.md`.
Money: integer taka. Dates: `YYYY-MM-DD` (Asia/Dhaka). Months: `YYYY-MM`.
Balance (per party) = Σ non-waived charges − Σ txn(in) + Σ txn(out). Positive = they owe the school.
Paid status of a charge = FIFO: a party's credits (Σin − Σout) pay their oldest non-waived charges first (ordered by date, id). `paid` if fully covered, `partial` if partly, else `unpaid`.

## Shared shapes
```
Student = { id, sn, reg_no, name, gender: 'male'|'female'|'other'|null, dob, phone, guardian_name, guardian_phone,
            address, photo_url: string|null, admission_date, monthly_fee, status: 'active'|'left', notes, created_at,
            party_id, belt: {id,name_en,name_bn,color_hex}|null, paused: boolean, balance }
Belt    = { id, name_en, name_bn, color_hex, sort_order, grading_fee, student_count }
Party   = { id, kind: 'student'|'customer'|'other', student_id, name, phone, balance, last_activity: date|null }
Txn     = { id, date, direction: 'in'|'out', amount, category, method: 'cash'|'bkash'|'nagad'|'bank', party_id, party_name, sale_id, note }
Charge  = { id, party_id, date, amount, category: 'tuition'|'admission'|'grading'|'product'|'other', month, sale_id, waived: boolean, note }
ProductImage = { id, url: string|null, sort_order }   // sort_order 0 = main photo; url null until the file upload lands
Product = { id, name_en, name_bn, description: string|null, in_shop: boolean, image_url: string|null, images: ProductImage[], cost_price, sell_price, stock_qty, low_stock_at, active: boolean, low_stock: boolean }
// image_url = url of the first image (by sort_order, id) that has a file, else null. images sorted by sort_order, id. Max 6 per product.
User    = { id, username, role: 'admin'|'owner' }
Document = { id, student_id, label: string|null, mime: string|null, size: int|null, created_at, file_url: string|null }
OrderItem = { id, product_id, name, qty, unit_price }   // name/unit_price are snapshots at order time
Order = { id, status: 'new'|'confirmed'|'completed'|'cancelled', customer_name, phone, fulfillment: 'delivery'|'pickup', delivery_zone: 'inside_dhaka'|'outside_dhaka'|null, delivery_charge, subtotal, address: string|null, note: string|null, total, sale_id: int|null, delivery_txn_id: int|null, created_at, items: OrderItem[] }
// total = subtotal + delivery_charge (all snapshots at order time). Pickup: delivery_zone null, delivery_charge 0.
```
`photo_url` is `/api/photos/<key>` or null. `ProductImage.url` and `Product.image_url` are `/api/shop/image/<key>` or null. `Document.file_url` is `/api/documents/file/<key>` or null (null until the file upload lands).

## Auth (foundation)
- `POST /auth/login` `{username, password}` → `{user: User}` + cookie. 401 `invalid_credentials`. 429 `too_many_attempts` (5 failures / 15 min / IP).
- `POST /auth/logout` → `{ok:true}`
- `GET /auth/me` → `{user: User}` (`role` is `'owner'` or `'admin'`; anything else reads as `'admin'`). 401 `unauthorized`.
- `POST /auth/password` `{current, next}` (next ≥ 8 chars) → `{ok:true}`; 400 `wrong_password`. Ends all of the user's **other** sessions (the current one stays).

## Admin users (owner only)
- `GET /admin-users` → `{items: [{id, username, role, created_at}]}` by id asc.
- `POST /admin-users/:id/password` `{next}` (≥ 8 chars) → `{ok:true}`. Sets a new password and ends every session of that user (when resetting yourself, all sessions except the current one). 404 `not_found` (bad id or no such user), 400 `validation`.
- Non-owner → 403 `forbidden`.

## Students, belts, attendance, photos (unit A)
- `GET /students?status=active|left|all(default active)&q=&belt_id=` → `{items: Student[]}` sorted by name.
- `GET /students/:id` → `{student: Student, pauses: [{id,from_month,to_month,reason}], promotions: [{id,belt_id,name_en,name_bn,color_hex,date,note}]}`
- `POST /students` `{name, admission_date, sn?, reg_no?, gender?, dob?, phone?, guardian_name?, guardian_phone?, address?, monthly_fee?, notes?, admission_fee?: int, belt_id?: int, id?, party_id?, admission_charge_id?, promotion_id?}` → `{student}`. `sn` defaults to max+1. Creates the party. `admission_fee > 0` → charge category `admission` dated admission_date. `belt_id` → initial promotion dated admission_date. 409 `sn_taken`.
- `PUT /students/:id` (any Student editable field) → `{student}`. Syncs party name/phone (phone = guardian_phone || phone).
- `DELETE /students/:id` → `{ok}`; 409 `has_records` if any attendance, charge or txn exists (UI should offer status=left instead).
- `PUT /students/:id/photo` body = raw image bytes, `Content-Type: image/webp|jpeg|png`, ≤ 2 MB → `{photo_url}`. Replaces the key; the old R2 object is kept (R2 is never deleted).
- `GET /photos/:key{.+}` → image bytes, `Cache-Control: private, max-age=86400`.
- `GET /belts` → `{items: Belt[]}` ordered by sort_order.
- `POST /belts` `{name_en, name_bn, color_hex, grading_fee, id?}` → `{belt}`; `PUT /belts/:id`; `DELETE /belts/:id` (409 `in_use`).
- `PUT /belts/order` `{ids: number[]}` → `{ok}`
- `POST /students/:id/promote` `{belt_id, date, note?, charge_fee?: boolean, fee_amount?: int, id?, charge_id?}` → `{promotion}`; `charge_fee` posts charge category `grading` (amount = fee_amount ?? belt.grading_fee).
- `DELETE /promotions/:id` → `{ok}`
- `GET /attendance?date=` (default today) → `{date, items: [{student_id, sn, reg_no, name, gender, admission_date, photo_url, status: 'P'|'A'|null}], summary: {present, absent, total, percent}}`. Items = active students + anyone with a record that date, sorted by name. total = item count; percent = round(present/total*100).
- `PUT /attendance` `{date, marks: [{student_id, status: 'P'|'A'|null}]}` → `{ok, summary}`; null deletes the record.
- `GET /attendance/student/:id?from=&to=` (default last 365 days) → `{items: [{date,status}], summary: {present, absent, percent}, monthly: [{month, present, absent, percent}]}`

## Ledger, cashbook, products, dues (unit B)
- `GET /parties?kind=&q=` → `{items: Party[], totals: {receivable, advance}}` (receivable = Σ positive balances, advance = Σ |negative|). Sorted by balance desc.
- `POST /parties` `{kind:'customer'|'other', name, phone?, id?}` → `{party}`; `PUT /parties/:id` `{name?, phone?}`; `DELETE /parties/:id` (409 `has_records` or `is_student`).
- `GET /parties/:id/statement` → `{party: Party, entries: [{type:'charge'|'txn', id, date, amount, effect:'debit'|'credit', category, method, month, note, waived, sale_id, paid_status?: 'paid'|'partial'|'unpaid', running_balance}]}` oldest first. debit = charge or txn out; credit = txn in. Waived charges listed with effect 'debit' but don't change running_balance.
- `POST /charges` `{party_id, date, amount, category, month?, note?, id?}` → `{charge}` (409 `duplicate_tuition_month`).
- `PUT /charges/:id` `{amount?, date?, note?, waived?: boolean}` → `{charge}`; `DELETE /charges/:id` → `{ok}` (409 `linked_to_sale`).
- `GET /txns?from=&to=&direction=&category=&method=&party_id=` → `{items: Txn[] (date desc, id desc), totals: {in, out, net}, opening_balance}` (opening = net of all txns before `from`, 0 if no from).
- `POST /txns` `{date, direction, amount, category, method, party_id?, note?, id?}` → `{txn}`; `PUT /txns/:id`; `DELETE /txns/:id` (409 `linked_to_sale`).
- `GET /products?active=1|0|all(default 1)` → `{items: Product[]}`
- `POST /products` `{name_en, name_bn?, description?: string|null (≤1000), in_shop?: boolean (default false), cost_price, sell_price, stock_qty?, low_stock_at?, id?}` → `{product}` (`images: []`; add photos with the gallery routes); `PUT /products/:id` (same fields except id/stock_qty, plus `active`) → `{product}`; `DELETE /products/:id` (sets active=0 if it has moves or sales, else deletes the row and its `product_image` rows into the trash, kind `product`; R2 files stay) → `{ok}`. Empty `name_bn`/`description` are stored as null.
- **Photo gallery** (max 6 per product; the first by `sort_order` is the main photo). Photo rows are created first (JSON, offline-capable), then the bytes are uploaded with a raw PUT, like documents. The old `PUT /products/:id/image` no longer exists.
  - `POST /products/:id/images` `{id?}` → `201 {image: {id, product_id, url: null, sort_order}}`; `sort_order` = max + 1 (0 for the first). Idempotent on `id`: existing row → `200 {image}`. 404 `not_found`, 409 `too_many_images` (already 6).
  - `PUT /product-images/:id/file` body = raw image bytes, `Content-Type: image/webp|jpeg|png`, ≤ 2 MB → `{image: {id, product_id, url, sort_order}}`. Stores a new R2 object `products/<product_id>-<uuid>.<ext>`; a replaced file stays in R2. 415 `unsupported_media_type`, 404 `not_found`, 400 `validation` (empty body), 400 `file_too_large`. Network-only via `fileQueue` (see `docs/sync.md`).
  - `DELETE /product-images/:id` → `{ok}`; row goes to the trash (kind `product_image`), the R2 file stays. 404 `not_found`.
  - `PUT /products/:id/images/order` `{ids: number[]}` → `{product}`. `ids` must be exactly the product's image ids (each once, any order); `sort_order` becomes the index. 400 `validation` otherwise, 404 `not_found`.
- `POST /products/:id/stock` `{date, qty, reason: 'purchase'|'adjust', unit_cost?, method?, note?, txn_id?}` → `{product}`. purchase: qty>0, posts txn out category `stock_purchase` amount qty*unit_cost (if >0) and updates cost_price. adjust: qty may be negative, no money.
- `GET /products/:id/moves` → `{items: [{id,date,qty_delta,reason,unit_cost,sale_id,note}]}`
- `GET /sales?from=&to=` → `{items: [{id, date, party_id, party_name, total, paid, note, items: [{product_id, name_en, name_bn, qty, unit_price}]}]}`
- `POST /sales` `{date, party_id: number|null, items: [{product_id, qty, unit_price}], paid, method, note?, id?, charge_id?, txn_id?}` → `{sale}`. One D1 batch: sale, sale_items, stock_moves(-qty), product.stock_qty, charge(category product, amount total) when party_id set, txn in (category product, amount paid) when paid>0. 400 `insufficient_stock` (details: product ids), 400 `walk_in_must_pay_full`.
- `DELETE /sales/:id` → `{ok}` restores stock; cascades charge/txn.
- `GET /dues?month=` (default current) → `{month, items: [{student_id, party_id, name, sn, photo_url, phone, guardian_phone, monthly_fee, charge_id, amount, waived, paused, status: 'paid'|'partial'|'unpaid'|'waived'|'paused'|'not_generated', balance}], totals: {expected, collected, outstanding}}` for active students (+ any student with a tuition charge that month).
- `POST /dues/generate` `{month}` → `{created}` (calls `generateTuition`).
- `POST /students/:id/pause` `{from_month, reason?, id?}` → `{pause}`; 409 `already_paused`.
- `POST /students/:id/resume` `{resume_month}` → `{pause}` (sets to_month = month before resume_month).
- `DELETE /pauses/:id` → `{ok}`

## Analytics, export, settings (unit C)
All analytics take `from`, `to` (dates; default: first day of 11 months ago → today).
- `GET /analytics/summary` → `{active_students, paused_students, today: {present, absent, total, percent}, month: {income, expense, profit}, outstanding, low_stock}`
- `GET /analytics/attendance?from&to&group=day|month` → `{series: [{period, present, absent, percent}], ranking: [{student_id, name, photo_url, present, absent, percent}]}` (ranking: active students, percent desc).
- `GET /analytics/students?from&to` → `{admissions: [{month, count}], belts: [{belt_id, name_en, name_bn, color_hex, count}] (no-belt = belt_id null), status: {active, left, paused}}`
- `GET /analytics/finance?from&to` → `{monthly: [{month, income, expense, profit}], income_by_category: [{category, amount}], expense_by_category: [{category, amount}], by_method: [{method, in, out}], top_debtors: [{party_id, name, balance}] (top 10)}`. income = txn in; expense = txn out excluding category `given`.
- `GET /analytics/products?from&to` → `{items: [{product_id, name_en, name_bn, qty, revenue, cost, margin}]}`
- `GET /export/:table` table ∈ students|attendance|charges|txns|products|sales → `text/csv; charset=utf-8` with BOM, `Content-Disposition: attachment`.
- `GET /settings` → `{settings: {key: value}}`; `PUT /settings` `{key: value, ...}` (only known keys) → `{settings}`. Receipt header keys: `school_name`, `school_address` (≤ 200 chars), `school_phone` (≤ 40 chars); both new keys default to `''` (migration 0003). Delivery keys (migration 0004): `delivery_charge_inside_dhaka` (default `'80'`), `delivery_charge_outside_dhaka` (default `'140'`); integer taka 0-10000, number or digit string, stored as string. Unknown keys → 400 `validation`.
- System category `delivery` (direction `in`, `system: true`, migration 0004) is used for delivery-charge transactions of completed shop orders.
- `GET /categories` → `{items: [{id, direction, key, name_en, name_bn, system}]}`; `POST /categories` `{direction, key, name_en, name_bn, id?}`; `PUT /categories/:id` `{name_en?, name_bn?}`; `DELETE /categories/:id` (409 `system` or `in_use`).

## Student documents (NID, birth certificate, ...)
Files live in R2 under `documents/<student_id>-<uuid>.<ext>`. A document row is created first (JSON, offline-capable), then its file is uploaded with a raw PUT.
- `GET /students/:id/documents` → `{items: Document[]}` newest first (id desc). 404 `not_found` (no such student).
- `POST /students/:id/documents` `{label?: string|null (≤60, blank → null), id?}` → `201 {document}` (`file_url` null). Idempotent on `id`: existing row → `200 {document}`. 404 `not_found`.
- `PUT /documents/:id/file` body = raw bytes, `Content-Type: image/jpeg|png|webp` or `application/pdf`, ≤ 5 MB → `{document}` with `mime`, `size`, `file_url`. A replaced file stays in R2. 404 `not_found`, 415 `unsupported_media_type`, 400 `validation` (empty body), 400 `file_too_large`. Network-only.
- `DELETE /documents/:id` → `{ok}`; row goes to the trash (kind `document`), the R2 object stays; 404 `not_found`.
- `GET /documents/file/:key{.+}` → file bytes (`Content-Type` from R2, `Content-Disposition: inline`, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`). Auth required. 404 `not_found` if the key doesn't start with `documents/` or the object is missing. Network-only.

## Shop (public, no auth)
Exempt from `requireAuth` in `worker/index.ts` (all `GET|HEAD /api/shop/*` and `POST /api/shop/orders`). Shows products with `active = 1 AND in_shop = 1`. Prices, stock and delivery charges always come from the DB, never from the request.
- `GET /shop/products` → `{items: [{id, name_en, name_bn, description, sell_price, in_stock: boolean, image_url}]}` sorted by name; `Cache-Control: public, max-age=60`. `in_stock` = stock_qty > 0 (exact stock is not exposed). `image_url` = first image with a file, else null.
- `GET /shop/products/:id` → `{product: {id, name_en, name_bn, description, sell_price, in_stock, image_url, images: string[]}}` (`images` = URLs of all photos that have a file, in gallery order; `image_url` = `images[0] ?? null`); `Cache-Control: public, max-age=60`. 404 `not_found` for a bad id or a product that is missing, inactive or not `in_shop`.
- `GET /shop/config` → `{delivery: {inside_dhaka, outside_dhaka}}` (integer taka from the `delivery_charge_*` settings; defaults 80 / 140 if a value is missing or invalid); `Cache-Control: public, max-age=60`.
- `GET|HEAD /shop/image/:key{.+}` → image bytes (`Cache-Control: public, max-age=86400`, `nosniff`); HEAD returns headers only. 404 `not_found` if the key doesn't start with `products/`, contains `..`, or is missing.
- `POST /shop/orders` `{customer_name (1-80), phone, fulfillment: 'delivery'|'pickup', delivery_zone?: 'inside_dhaka'|'outside_dhaka'|null, address?, note?: ≤300, items: [{product_id, qty: 1-20}] (1-20 lines), website?}` → `201 {order: {id, subtotal, delivery_charge, total}}`.
  - `phone`: Bangladeshi mobile `01[3-9]xxxxxxxx`, optional `+88`/`88` prefix, spaces and dashes stripped; stored normalized to the 11-digit form.
  - `address` is required (≤ 300) when `fulfillment = 'delivery'`; stored null for pickup.
  - `delivery_zone` is required when `fulfillment = 'delivery'` (else 400 `validation`); stored null for pickup. A client-sent charge is ignored: `delivery_charge` = the matching `delivery_charge_*` setting for delivery (defaults 80 / 140), 0 for pickup.
  - `website` is a honeypot: if non-blank, nothing is stored and the response is a fake `201 {order: {id: 0, subtotal: 0, delivery_charge: 0, total: 0}}`.
  - Duplicate `product_id` lines are merged. `subtotal` = Σ qty × DB `sell_price`; `total` = `subtotal` + `delivery_charge`. Order starts `status: 'new'`, `sale_id: null`; no stock is deducted until the admin records a sale.
  - 400 `validation` (bad body/phone/address). 429 `too_many_orders`: ≥ 5 orders per IP (`CF-Connecting-IP`) in the last hour, tracked in `order_attempt` (old rows pruned opportunistically). 409 `unavailable` `{details: {product_ids: number[]}}` if any product is missing, inactive, not `in_shop`, or merged qty > stock.

## Orders (admin)
- `GET /orders?status=new|confirmed|completed|cancelled|all(default all)` → `{items: Order[], counts: {new, confirmed, completed, cancelled}}` newest first (created_at desc, id desc). `counts` covers all orders regardless of the filter. 400 `validation` for an unknown status.
- `PUT /orders/:id` `{status, sale_id?: int|null, delivery_txn_id?: int|null}` → `{order: Order}`. `sale_id` (link to the recorded sale) and `delivery_txn_id` (link to the txn, category `delivery`, that recorded the delivery charge) are only allowed with `status: 'completed'` (else 400 `validation`); omitted on completed keeps the existing one; any other status clears both to null. Items, zone, charge and totals are never edited. 404 `order_not_found` (also for a non-numeric id).

## Recycle bin
Every DELETE route (students, parties, charges, txns, sales, products without moves/sales, belts, promotions, pauses, categories, documents, product images) first writes the removed rows to table `trash` in the same D1 batch; response shapes are unchanged. `kind` ∈ student | party | charge | txn | sale | product | belt | promotion | pause | category | document | product_image. A student entry carries its party, promotions, pauses and documents; a sale entry carries its items, stock moves, charge and txns plus a stock effect. Entries are never purged. Network-only (not synced).
- `GET /trash?status=deleted|restored|all(default deleted)` → `{items: [{id, kind, label, deleted_at, restored_at: string|null, counts: {<table>: rowCount}}]}` (deleted_at desc, id desc). 400 `validation` for another status.
- `POST /trash/:id/restore` → `{ok:true}`. Re-inserts the rows parent-first with their original ids in one batch, re-applies stock effects (a restored sale takes its stock again), sets `restored_at`. 404 `not_found` (also non-numeric id), 409 `already_restored`, 409 `restore_conflict` `{details: {message}}` (a constraint fails, e.g. the `sn` or `key` is now taken, a parent is missing; or the payload is corrupt). Nothing is changed on failure.

## Backups (owner only)
Full-database snapshot as gzipped JSON `{version: 1, created_at, tables: {<table>: Row[]}}` in R2 `backups/<name>`. Tables `d1_migrations`, `session`, `login_attempt`, `order_attempt`, `change_log` are left out. `name` is `YYYY-MM-DD.json.gz` (Asia/Dhaka date), or `YYYY-MM-DD-HHmmss.json.gz` (+ `-N`) if that key exists: a backup never overwrites or deletes another. Backups are kept forever. A cron (`0 21 * * *` UTC = 03:00 Dhaka, `wrangler.jsonc`, handled in `scheduled()` of `worker/index.ts`) runs one nightly; the `0 0 1 * *` cron still generates tuition.
- `GET /backups` → `{items: [{name, size, uploaded: ISO string}]}` newest first.
- `GET /backups/:name` → the gzip file (`Content-Type: application/gzip`, `Content-Disposition: attachment`, `Cache-Control: private, no-store`). 404 `not_found` if `name` doesn't match `^[0-9-]+\.json\.gz$` or is missing.
- `POST /backups` (body ignored, must still be sent as JSON) → `201 {backup: {name, size, rows}}` (`rows` = total rows over all tables).
- Restore is offline: `node scripts/backup-to-sql.mjs <file.json.gz> [out.sql]` turns a backup into `INSERT` statements, parents first, to run against a fresh D1.

## Data safety
- Migrations from `0003` on are additive only: create tables, add columns/indexes/triggers, seed with `INSERT OR IGNORE`; never `DROP`, `TRUNCATE`, `REPLACE` or `DELETE` of business data (`test/migrations-safety.test.ts` enforces it; only `session`, `login_attempt`, `order_attempt` may be pruned).
- Deletes go to the trash and can be restored (see Recycle bin). Product delete with stock moves/sales only deactivates.
- R2 objects (photos, product images, documents, backups) are never deleted by the app, not on delete and not when a file is replaced.
- Nightly backups are kept forever; restore with `scripts/backup-to-sql.mjs`.

## App updates (public)
- `GET /app/latest` → reads R2 `app/latest.json`; returns `{versionCode, versionName, size, url: '/api/app/download'}` with `Cache-Control: no-cache`, or 404 `not_found` if missing.
- `GET /app/download` → streams R2 `app/shaolin-wudang-admin.apk` with `Content-Type: application/vnd.android.package-archive`, `Content-Disposition: attachment; filename="shaolin-wudang-admin-<versionName>.apk"`, `Content-Length`, and `Cache-Control: no-cache`, or 404 `not_found` if missing.
