# Admin API contract

Base: `/api`. All bodies and responses are JSON unless noted. Every route except `POST /api/auth/login`, `GET /api/app/latest`, and `GET /api/app/download` requires the `sid` session cookie (401 `{error:"unauthorized"}` otherwise).
Mutating requests (POST/PUT/DELETE) must send `Content-Type: application/json`, except the photo upload (`image/*`). Others get 415.

Errors: `{ "error": "<code>", "details"?: any }` with 400 (validation), 401, 404, 409 (conflict), 415, 429.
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
Product = { id, name_en, name_bn, cost_price, sell_price, stock_qty, low_stock_at, active: boolean, low_stock: boolean }
```
`photo_url` is `/api/photos/<key>` or null.

## Auth (foundation)
- `POST /auth/login` `{username, password}` → `{user:{id,username}}` + cookie. 401 `invalid_credentials`. 429 `too_many_attempts` (5 failures / 15 min / IP).
- `POST /auth/logout` → `{ok:true}`
- `GET /auth/me` → `{user}`
- `POST /auth/password` `{current, next}` (next ≥ 8 chars) → `{ok:true}`; 400 `wrong_password`

## Students, belts, attendance, photos (unit A)
- `GET /students?status=active|left|all(default active)&q=&belt_id=` → `{items: Student[]}` sorted by name.
- `GET /students/:id` → `{student: Student, pauses: [{id,from_month,to_month,reason}], promotions: [{id,belt_id,name_en,name_bn,color_hex,date,note}]}`
- `POST /students` `{name, admission_date, sn?, reg_no?, gender?, dob?, phone?, guardian_name?, guardian_phone?, address?, monthly_fee?, notes?, admission_fee?: int, belt_id?: int, id?, party_id?, admission_charge_id?, promotion_id?}` → `{student}`. `sn` defaults to max+1. Creates the party. `admission_fee > 0` → charge category `admission` dated admission_date. `belt_id` → initial promotion dated admission_date. 409 `sn_taken`.
- `PUT /students/:id` (any Student editable field) → `{student}`. Syncs party name/phone (phone = guardian_phone || phone).
- `DELETE /students/:id` → `{ok}`; 409 `has_records` if any attendance, charge or txn exists (UI should offer status=left instead).
- `PUT /students/:id/photo` body = raw image bytes, `Content-Type: image/webp|jpeg|png`, ≤ 2 MB → `{photo_url}`. Replaces and deletes the old R2 object.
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
- `POST /products` `{name_en, name_bn?, cost_price, sell_price, stock_qty?, low_stock_at?, id?}`; `PUT /products/:id`; `DELETE /products/:id` (sets active=0 if it has moves, else deletes) → `{ok}`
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
- `GET /settings` → `{settings: {key: value}}`; `PUT /settings` `{key: value, ...}` (only known keys) → `{settings}`
- `GET /categories` → `{items: [{id, direction, key, name_en, name_bn, system}]}`; `POST /categories` `{direction, key, name_en, name_bn, id?}`; `PUT /categories/:id` `{name_en?, name_bn?}`; `DELETE /categories/:id` (409 `system` or `in_use`).

## App updates (public)
- `GET /app/latest` → reads R2 `app/latest.json`; returns `{versionCode, versionName, size, url: '/api/app/download'}` with `Cache-Control: no-cache`, or 404 `not_found` if missing.
- `GET /app/download` → streams R2 `app/shaolin-wudang-admin.apk` with `Content-Type: application/vnd.android.package-archive`, `Content-Disposition: attachment; filename="shaolin-wudang-admin-<versionName>.apk"`, `Content-Length`, and `Cache-Control: no-cache`, or 404 `not_found` if missing.
