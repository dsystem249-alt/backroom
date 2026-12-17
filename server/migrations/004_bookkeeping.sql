-- Store each increase in the marketplace's cumulative refund separately.
-- Old records have only a total. Keep their date source visible for review.
CREATE TABLE refund_entries (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  amount INTEGER NOT NULL,
  date_source TEXT NOT NULL
);
CREATE INDEX refund_entries_at ON refund_entries(at);
CREATE INDEX refund_entries_order ON refund_entries(order_id);
INSERT INTO refund_entries(order_id, at, amount, date_source)
SELECT id, coalesce(canceled_at,
  (SELECT max(at) FROM order_events WHERE order_id=orders.id AND event IN ('Refunded in full','Partly refunded')),
  paid_at, sold_at), refunded, 'Legacy total'
FROM orders WHERE refunded > 0;

CREATE TRIGGER refund_import AFTER INSERT ON orders WHEN NEW.refunded > 0
BEGIN
  INSERT INTO refund_entries(order_id, at, amount, date_source)
  VALUES (NEW.id, coalesce(NEW.paid_at, NEW.sold_at), NEW.refunded, 'Payment or sale date');
END;

CREATE TRIGGER refund_change AFTER UPDATE OF refunded ON orders WHEN NEW.refunded != OLD.refunded
BEGIN
  INSERT INTO refund_entries(order_id, at, amount, date_source)
  VALUES (NEW.id, NEW.updated_at, NEW.refunded - OLD.refunded, 'Recorded date');
END;

ALTER TABLE order_items ADD COLUMN cost_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN restocked_at TEXT;

-- Keep the closing value of stock for each day it changes, including years
-- when the server is off at midnight. Dates before installation stay unknown.
CREATE TABLE stock_values (day TEXT PRIMARY KEY, cost INTEGER NOT NULL);
INSERT INTO stock_values SELECT date('now','localtime'), coalesce(sum(quantity * purchase_cost), 0)
  FROM items WHERE archived_at IS NULL;

CREATE TRIGGER stock_added AFTER INSERT ON items
BEGIN
  INSERT OR REPLACE INTO stock_values VALUES (date('now','localtime'),
    coalesce((SELECT cost FROM stock_values ORDER BY day DESC LIMIT 1), 0)
    + CASE WHEN NEW.archived_at IS NULL THEN NEW.quantity * NEW.purchase_cost ELSE 0 END);
END;
CREATE TRIGGER stock_changed AFTER UPDATE OF quantity, purchase_cost, archived_at ON items
BEGIN
  INSERT OR REPLACE INTO stock_values VALUES (date('now','localtime'),
    coalesce((SELECT cost FROM stock_values ORDER BY day DESC LIMIT 1), 0)
    - CASE WHEN OLD.archived_at IS NULL THEN OLD.quantity * OLD.purchase_cost ELSE 0 END
    + CASE WHEN NEW.archived_at IS NULL THEN NEW.quantity * NEW.purchase_cost ELSE 0 END);
END;
CREATE TRIGGER stock_removed AFTER DELETE ON items
BEGIN
  INSERT OR REPLACE INTO stock_values VALUES (date('now','localtime'),
    coalesce((SELECT cost FROM stock_values ORDER BY day DESC LIMIT 1), 0)
    - CASE WHEN OLD.archived_at IS NULL THEN OLD.quantity * OLD.purchase_cost ELSE 0 END);
END;
