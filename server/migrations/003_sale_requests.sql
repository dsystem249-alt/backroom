-- A phone can lose the response after the database commits a sale.
CREATE TABLE sale_requests (
  request_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE
);
