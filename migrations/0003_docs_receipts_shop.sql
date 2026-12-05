-- 0003: student documents (NID / birth certificate), product shop fields, public shop orders,
-- receipt header settings. New synced tables get the same change_log triggers as 0002.

CREATE TABLE student_document (
  id INTEGER PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES student(id) ON DELETE CASCADE,
  label TEXT,
  file_key TEXT,                    -- R2 key under documents/; NULL until the upload lands
  mime TEXT,
  size INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_student_document_student ON student_document(student_id);

ALTER TABLE product ADD COLUMN description TEXT;
ALTER TABLE product ADD COLUMN image_key TEXT; -- R2 key under products/
ALTER TABLE product ADD COLUMN in_shop INTEGER NOT NULL DEFAULT 0 CHECK (in_shop IN (0,1));

CREATE TABLE shop_order (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','completed','cancelled')),
  customer_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  fulfillment TEXT NOT NULL CHECK (fulfillment IN ('delivery','pickup')),
  address TEXT,
  note TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  sale_id INTEGER,                  -- set when completed and recorded as a sale
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_shop_order_status ON shop_order(status);

CREATE TABLE shop_order_item (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES shop_order(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL,
  name TEXT NOT NULL,               -- snapshot at order time
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0)
);
CREATE INDEX idx_shop_order_item_order ON shop_order_item(order_id);

-- Public order throttle (per IP), same pattern as login_attempt.
CREATE TABLE order_attempt (
  id INTEGER PRIMARY KEY,
  ip TEXT NOT NULL,
  at INTEGER NOT NULL               -- unix ms
);
CREATE INDEX idx_order_attempt_ip_at ON order_attempt(ip, at);

INSERT OR IGNORE INTO setting (key, value) VALUES
  ('school_address', ''),
  ('school_phone', '');

-- student_document
CREATE TRIGGER trg_student_document_ai AFTER INSERT ON student_document BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('student_document', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_student_document_au AFTER UPDATE ON student_document BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('student_document', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_student_document_ad AFTER DELETE ON student_document BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('student_document', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- shop_order
CREATE TRIGGER trg_shop_order_ai AFTER INSERT ON shop_order BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('shop_order', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_shop_order_au AFTER UPDATE ON shop_order BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('shop_order', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_shop_order_ad AFTER DELETE ON shop_order BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('shop_order', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- shop_order_item
CREATE TRIGGER trg_shop_order_item_ai AFTER INSERT ON shop_order_item BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('shop_order_item', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_shop_order_item_au AFTER UPDATE ON shop_order_item BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('shop_order_item', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_shop_order_item_ad AFTER DELETE ON shop_order_item BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('shop_order_item', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
