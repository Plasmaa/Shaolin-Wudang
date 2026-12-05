-- 0004: product photo gallery, delivery charges, owner role, recycle bin.
-- ADDITIVE ONLY: never DROP / DELETE business data in a migration (see test/migrations-safety.test.ts).

CREATE TABLE product_image (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES product(id),
  file_key TEXT,                    -- R2 key under products/; NULL until the upload lands
  sort_order INTEGER NOT NULL DEFAULT 0, -- 0 = main photo
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_product_image_product ON product_image(product_id, sort_order);

-- Carry over the single image from 0003 (product.image_key stays, unused).
INSERT INTO product_image (id, product_id, file_key, sort_order)
  SELECT id, id, image_key, 0 FROM product WHERE image_key IS NOT NULL; -- reuse the product id (unique, JS-safe)

ALTER TABLE shop_order ADD COLUMN delivery_zone TEXT CHECK (delivery_zone IN ('inside_dhaka','outside_dhaka'));
ALTER TABLE shop_order ADD COLUMN delivery_charge INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_order ADD COLUMN subtotal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shop_order ADD COLUMN delivery_txn_id INTEGER;
UPDATE shop_order SET subtotal = total;

ALTER TABLE admin_user ADD COLUMN role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin','owner'));

-- Recycle bin: every delete stores the removed rows here; restore re-inserts them. Never purged.
CREATE TABLE trash (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,               -- student | party | charge | txn | sale | product | belt | promotion | pause | category | document | product_image
  label TEXT NOT NULL,
  payload TEXT NOT NULL,            -- JSON {rows: {table: [row, ...]}, effects?: {...}}
  deleted_at TEXT NOT NULL DEFAULT (datetime('now')),
  restored_at TEXT
);
CREATE INDEX idx_trash_deleted ON trash(restored_at, deleted_at);

INSERT OR IGNORE INTO setting (key, value) VALUES
  ('delivery_charge_inside_dhaka', '80'),
  ('delivery_charge_outside_dhaka', '140');

INSERT OR IGNORE INTO category (direction, key, name_en, name_bn, system) VALUES
  ('in', 'delivery', 'Delivery charge', 'ডেলিভারি চার্জ', 1);

-- product_image
CREATE TRIGGER trg_product_image_ai AFTER INSERT ON product_image BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('product_image', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_product_image_au AFTER UPDATE ON product_image BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('product_image', CAST(NEW.id AS TEXT), 'upsert', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
CREATE TRIGGER trg_product_image_ad AFTER DELETE ON product_image BEGIN
  INSERT INTO change_log (tbl, row_id, op, at)
  VALUES ('product_image', CAST(OLD.id AS TEXT), 'delete', CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;
