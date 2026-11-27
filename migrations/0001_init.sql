-- Shaolin & Wudang admin panel schema (Cloudflare D1 / SQLite)
-- Money: INTEGER taka. Dates: 'YYYY-MM-DD' (Asia/Dhaka). Months: 'YYYY-MM'.

CREATE TABLE admin_user (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,          -- base64 PBKDF2-SHA256
  salt TEXT NOT NULL,               -- base64
  iterations INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE session (
  token_hash TEXT PRIMARY KEY,      -- hex SHA-256 of cookie token
  user_id INTEGER NOT NULL REFERENCES admin_user(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL       -- unix ms
);

CREATE TABLE login_attempt (
  id INTEGER PRIMARY KEY,
  ip TEXT NOT NULL,
  at INTEGER NOT NULL               -- unix ms
);
CREATE INDEX idx_login_attempt_ip_at ON login_attempt(ip, at);

CREATE TABLE student (
  id INTEGER PRIMARY KEY,
  sn INTEGER NOT NULL UNIQUE,
  reg_no TEXT,
  name TEXT NOT NULL,
  gender TEXT CHECK (gender IN ('male','female','other')),
  dob TEXT,
  phone TEXT,
  guardian_name TEXT,
  guardian_phone TEXT,
  address TEXT,
  photo_key TEXT,                   -- R2 key
  admission_date TEXT NOT NULL,
  monthly_fee INTEGER NOT NULL DEFAULT 0 CHECK (monthly_fee >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','left')),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_student_status ON student(status);

CREATE TABLE belt (
  id INTEGER PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  color_hex TEXT NOT NULL DEFAULT '#ffffff',
  sort_order INTEGER NOT NULL DEFAULT 0,
  grading_fee INTEGER NOT NULL DEFAULT 0 CHECK (grading_fee >= 0)
);

CREATE TABLE belt_promotion (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES student(id) ON DELETE CASCADE,
  belt_id INTEGER NOT NULL REFERENCES belt(id),
  date TEXT NOT NULL,
  note TEXT
);
CREATE INDEX idx_promotion_student ON belt_promotion(student_id, date);

CREATE TABLE attendance (
  student_id INTEGER NOT NULL REFERENCES student(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('P','A')),
  PRIMARY KEY (student_id, date)
);
CREATE INDEX idx_attendance_date ON attendance(date);

-- Pause covers month m when from_month <= m AND (to_month IS NULL OR m <= to_month)
CREATE TABLE fee_pause (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES student(id) ON DELETE CASCADE,
  from_month TEXT NOT NULL,
  to_month TEXT,
  reason TEXT
);
CREATE INDEX idx_pause_student ON fee_pause(student_id);

-- Khatabook "people". Every student has exactly one party (kind='student').
CREATE TABLE party (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('student','customer','other')),
  student_id INTEGER UNIQUE REFERENCES student(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  phone TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sale (
  id INTEGER PRIMARY KEY,
  party_id INTEGER REFERENCES party(id),   -- NULL = walk-in
  date TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total >= 0),
  note TEXT
);
CREATE INDEX idx_sale_date ON sale(date);

-- What someone owes (no cash moves). waived=1 rows are excluded from balances.
CREATE TABLE charge (
  id INTEGER PRIMARY KEY,
  party_id INTEGER NOT NULL REFERENCES party(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  category TEXT NOT NULL CHECK (category IN ('tuition','admission','grading','product','other')),
  month TEXT,                              -- set for tuition
  sale_id INTEGER REFERENCES sale(id) ON DELETE CASCADE,
  waived INTEGER NOT NULL DEFAULT 0 CHECK (waived IN (0,1)),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_charge_party ON charge(party_id, date);
CREATE UNIQUE INDEX uq_charge_tuition_month ON charge(party_id, month) WHERE category = 'tuition';

-- Real cash movement = the cashbook.
CREATE TABLE txn (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  amount INTEGER NOT NULL CHECK (amount > 0),
  category TEXT NOT NULL,                  -- category.key
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','bkash','nagad','bank')),
  party_id INTEGER REFERENCES party(id) ON DELETE SET NULL,
  sale_id INTEGER REFERENCES sale(id) ON DELETE CASCADE,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_txn_date ON txn(date);
CREATE INDEX idx_txn_party ON txn(party_id);

CREATE TABLE category (
  id INTEGER PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  key TEXT NOT NULL UNIQUE,
  name_en TEXT NOT NULL,
  name_bn TEXT NOT NULL,
  system INTEGER NOT NULL DEFAULT 0        -- 1 = used by app logic, not deletable
);

CREATE TABLE product (
  id INTEGER PRIMARY KEY,
  name_en TEXT NOT NULL,
  name_bn TEXT,
  cost_price INTEGER NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  sell_price INTEGER NOT NULL DEFAULT 0 CHECK (sell_price >= 0),
  stock_qty INTEGER NOT NULL DEFAULT 0,
  low_stock_at INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1))
);

CREATE TABLE sale_item (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sale(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES product(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  unit_cost INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE stock_move (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES product(id),
  date TEXT NOT NULL,
  qty_delta INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('purchase','sale','adjust')),
  unit_cost INTEGER NOT NULL DEFAULT 0,
  sale_id INTEGER REFERENCES sale(id) ON DELETE CASCADE,
  note TEXT
);
CREATE INDEX idx_stock_move_product ON stock_move(product_id, date);

CREATE TABLE setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Seed data
INSERT INTO belt (name_en, name_bn, color_hex, sort_order, grading_fee) VALUES
  ('White','সাদা','#f5f5f5',1,0),
  ('Yellow','হলুদ','#facc15',2,0),
  ('Orange','কমলা','#f97316',3,0),
  ('Green','সবুজ','#22c55e',4,0),
  ('Blue','নীল','#3b82f6',5,0),
  ('Purple','বেগুনি','#a855f7',6,0),
  ('Brown','বাদামি','#92400e',7,0),
  ('Red','লাল','#dc2626',8,0),
  ('Black','কালো','#111111',9,0);

INSERT INTO category (direction, key, name_en, name_bn, system) VALUES
  ('in','tuition','Tuition fee','টিউশন ফি',1),
  ('in','admission','Admission fee','ভর্তি ফি',1),
  ('in','grading','Grading / belt fee','বেল্ট পরীক্ষার ফি',1),
  ('in','product','Product sale','পণ্য বিক্রি',1),
  ('in','payment','Payment received','টাকা পাওয়া',1),
  ('in','other_in','Other income','অন্যান্য আয়',1),
  ('out','rent','Rent','ভাড়া',0),
  ('out','salary','Salary','বেতন',0),
  ('out','utilities','Utilities','ইউটিলিটি বিল',0),
  ('out','equipment','Equipment','সরঞ্জাম',0),
  ('out','transport','Transport','যাতায়াত',0),
  ('out','stock_purchase','Stock purchase','পণ্য ক্রয়',1),
  ('out','given','Money given','টাকা দেওয়া',1),
  ('out','other_out','Other expense','অন্যান্য খরচ',1);

INSERT INTO setting (key, value) VALUES
  ('school_name','Shaolin & Wudang Kung-Fu School'),
  ('default_monthly_fee','0'),
  ('admission_fee','0'),
  ('whatsapp_country_code','880'),
  ('reminder_template_en','Assalamu Alaikum {name}, your due at {school} is {amount} Tk. Please pay at your earliest convenience. Thank you.'),
  ('reminder_template_bn','আসসালামু আলাইকুম {name}, {school}-এ আপনার বকেয়া {amount} টাকা। অনুগ্রহ করে দ্রুত পরিশোধ করুন। ধন্যবাদ।');
