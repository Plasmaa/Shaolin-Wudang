-- Change-tracking approach: SQLite AFTER INSERT / AFTER UPDATE / AFTER DELETE triggers
-- on all 14 synced tables writing to change_log. Verified compatible with both
-- `wrangler d1 migrations apply` and `@cloudflare/vitest-pool-workers` (`readD1Migrations` / `applyD1Migrations`).

CREATE TABLE change_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  tbl TEXT NOT NULL,
  row_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
  at INTEGER NOT NULL
);

CREATE INDEX idx_change_log_tbl_row_seq ON change_log(tbl, row_id, seq);
CREATE INDEX idx_change_log_at ON change_log(at);

-- student
CREATE TRIGGER trg_student_ai AFTER INSERT ON student BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('student', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_student_au AFTER UPDATE ON student BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('student', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_student_ad AFTER DELETE ON student BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('student', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- party
CREATE TRIGGER trg_party_ai AFTER INSERT ON party BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('party', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_party_au AFTER UPDATE ON party BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('party', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_party_ad AFTER DELETE ON party BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('party', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- belt
CREATE TRIGGER trg_belt_ai AFTER INSERT ON belt BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('belt', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_belt_au AFTER UPDATE ON belt BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('belt', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_belt_ad AFTER DELETE ON belt BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('belt', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- belt_promotion
CREATE TRIGGER trg_belt_promotion_ai AFTER INSERT ON belt_promotion BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('belt_promotion', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_belt_promotion_au AFTER UPDATE ON belt_promotion BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('belt_promotion', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_belt_promotion_ad AFTER DELETE ON belt_promotion BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('belt_promotion', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- fee_pause
CREATE TRIGGER trg_fee_pause_ai AFTER INSERT ON fee_pause BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('fee_pause', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_fee_pause_au AFTER UPDATE ON fee_pause BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('fee_pause', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_fee_pause_ad AFTER DELETE ON fee_pause BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('fee_pause', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- charge
CREATE TRIGGER trg_charge_ai AFTER INSERT ON charge BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('charge', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_charge_au AFTER UPDATE ON charge BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('charge', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_charge_ad AFTER DELETE ON charge BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('charge', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- txn
CREATE TRIGGER trg_txn_ai AFTER INSERT ON txn BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('txn', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_txn_au AFTER UPDATE ON txn BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('txn', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_txn_ad AFTER DELETE ON txn BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('txn', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- category
CREATE TRIGGER trg_category_ai AFTER INSERT ON category BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('category', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_category_au AFTER UPDATE ON category BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('category', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_category_ad AFTER DELETE ON category BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('category', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- product
CREATE TRIGGER trg_product_ai AFTER INSERT ON product BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('product', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_product_au AFTER UPDATE ON product BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('product', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_product_ad AFTER DELETE ON product BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('product', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- stock_move
CREATE TRIGGER trg_stock_move_ai AFTER INSERT ON stock_move BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('stock_move', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_stock_move_au AFTER UPDATE ON stock_move BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('stock_move', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_stock_move_ad AFTER DELETE ON stock_move BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('stock_move', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- sale
CREATE TRIGGER trg_sale_ai AFTER INSERT ON sale BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('sale', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_sale_au AFTER UPDATE ON sale BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('sale', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_sale_ad AFTER DELETE ON sale BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('sale', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- sale_item
CREATE TRIGGER trg_sale_item_ai AFTER INSERT ON sale_item BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('sale_item', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_sale_item_au AFTER UPDATE ON sale_item BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('sale_item', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_sale_item_ad AFTER DELETE ON sale_item BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('sale_item', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- attendance (composite key student_id|date)
CREATE TRIGGER trg_attendance_ai AFTER INSERT ON attendance BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('attendance', NEW.student_id || '|' || NEW.date, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_attendance_au AFTER UPDATE ON attendance BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('attendance', NEW.student_id || '|' || NEW.date, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_attendance_ad AFTER DELETE ON attendance BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('attendance', OLD.student_id || '|' || OLD.date, 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

-- setting (keyed by key)
CREATE TRIGGER trg_setting_ai AFTER INSERT ON setting BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('setting', NEW.key, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_setting_au AFTER UPDATE ON setting BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('setting', NEW.key, 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_setting_ad AFTER DELETE ON setting BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('setting', OLD.key, 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
