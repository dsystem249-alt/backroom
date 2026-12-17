-- Money is always stored as integer cents. Times are ISO-8601 UTC strings.
CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, agent TEXT);
CREATE TABLE devices (id INTEGER PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_seen_at TEXT);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE locations (id INTEGER PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'bin', name TEXT NOT NULL, code TEXT UNIQUE, parent_id INTEGER REFERENCES locations(id), created_at TEXT NOT NULL);

CREATE TABLE imports (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, source TEXT, filename TEXT, status TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, rolled_back_at TEXT);

CREATE TABLE items (
  id INTEGER PRIMARY KEY, internal_id TEXT NOT NULL UNIQUE, sku TEXT, title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '',
  brand TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '', subcategory TEXT NOT NULL DEFAULT '', condition TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '', color TEXT NOT NULL DEFAULT '', attributes TEXT NOT NULL DEFAULT '{}',
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK (reserved >= 0 AND reserved <= quantity),
  sold_count INTEGER NOT NULL DEFAULT 0 CHECK (sold_count >= 0),
  purchase_date TEXT, purchase_cost INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT '',
  target_price INTEGER, min_price INTEGER, min_profit INTEGER,
  weight_oz REAL, length_in REAL, width_in REAL, height_in REAL,
  notes TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]', location_id INTEGER REFERENCES locations(id),
  location TEXT NOT NULL DEFAULT '', upc TEXT NOT NULL DEFAULT '', shipping TEXT NOT NULL DEFAULT '{}',
  import_id INTEGER REFERENCES imports(id), archived_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX items_sku ON items(sku); CREATE INDEX items_created ON items(created_at); CREATE INDEX items_archived ON items(archived_at);

-- Reserved for barcode scanning. UPC/EAN identify a product type; internal codes identify one physical item.
CREATE TABLE item_codes (id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE, kind TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(item_id, kind, value));
CREATE INDEX item_codes_value ON item_codes(value);

CREATE TABLE photos (id INTEGER PRIMARY KEY, item_id INTEGER REFERENCES items(id), position INTEGER NOT NULL DEFAULT 0, original_file TEXT NOT NULL, file TEXT NOT NULL, width INTEGER, height INTEGER, name TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
CREATE INDEX photos_item ON photos(item_id, position);

CREATE TABLE connections (
  marketplace TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'assisted', status TEXT NOT NULL DEFAULT 'off',
  account TEXT NOT NULL DEFAULT '', credentials TEXT, config TEXT NOT NULL DEFAULT '{}', last_sync_at TEXT, last_ok_at TEXT, last_error TEXT, consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE listings (
  id INTEGER PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES items(id), marketplace TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
  external_id TEXT, url TEXT, title TEXT, description TEXT, price INTEGER, quantity INTEGER, overrides TEXT NOT NULL DEFAULT '{}', meta TEXT NOT NULL DEFAULT '{}',
  live_price INTEGER, live_quantity INTEGER, publish_at TEXT, listed_at TEXT, ended_at TEXT, verified_at TEXT, verified_by TEXT, ended_reason TEXT, error TEXT,
  import_id INTEGER REFERENCES imports(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX listings_item ON listings(item_id); CREATE INDEX listings_status ON listings(status); CREATE INDEX listings_ext ON listings(marketplace, external_id);
CREATE TABLE listing_events (id INTEGER PRIMARY KEY, listing_id INTEGER NOT NULL REFERENCES listings(id), at TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
CREATE INDEX listing_events_l ON listing_events(listing_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY, marketplace TEXT NOT NULL, external_id TEXT NOT NULL, buyer TEXT NOT NULL DEFAULT '', ship_to TEXT NOT NULL DEFAULT '',
  order_status TEXT NOT NULL DEFAULT 'new', payment_status TEXT NOT NULL DEFAULT 'awaiting', fulfillment_status TEXT NOT NULL DEFAULT 'awaiting_payment', payout_status TEXT NOT NULL DEFAULT 'not_eligible',
  sold_at TEXT NOT NULL, paid_at TEXT, ship_by TEXT, shipped_at TEXT, delivered_at TEXT, completed_at TEXT, canceled_at TEXT,
  carrier TEXT NOT NULL DEFAULT '', tracking TEXT NOT NULL DEFAULT '', label_url TEXT, label_file TEXT,
  subtotal INTEGER NOT NULL DEFAULT 0, shipping_charged INTEGER NOT NULL DEFAULT 0, discount INTEGER NOT NULL DEFAULT 0, tax INTEGER NOT NULL DEFAULT 0,
  marketplace_fee INTEGER NOT NULL DEFAULT 0, processing_fee INTEGER NOT NULL DEFAULT 0, fees_estimated INTEGER NOT NULL DEFAULT 1, shipping_cost INTEGER NOT NULL DEFAULT 0, other_cost INTEGER NOT NULL DEFAULT 0,
  refunded INTEGER NOT NULL DEFAULT 0, payout_amount INTEGER, payout_at TEXT, payout_ref TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', url TEXT, meta TEXT NOT NULL DEFAULT '{}',
  import_id INTEGER REFERENCES imports(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(marketplace, external_id)
);
CREATE INDEX orders_sold ON orders(sold_at);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), item_id INTEGER REFERENCES items(id), listing_id INTEGER REFERENCES listings(id),
  title TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL DEFAULT 1, unit_price INTEGER NOT NULL DEFAULT 0, unit_cost INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'reserved' -- reserved | shipped | released | returned | oversold | unmatched | history
);
CREATE INDEX order_items_o ON order_items(order_id); CREATE INDEX order_items_i ON order_items(item_id);
CREATE TABLE order_events (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), at TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '');
CREATE TABLE cases (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL REFERENCES orders(id), kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', reason TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL DEFAULT 0, respond_by TEXT, opened_at TEXT NOT NULL, closed_at TEXT, outcome TEXT NOT NULL DEFAULT '');

CREATE TABLE conversations (id INTEGER PRIMARY KEY, marketplace TEXT NOT NULL, external_id TEXT NOT NULL, buyer TEXT NOT NULL DEFAULT '', item_id INTEGER REFERENCES items(id), url TEXT, unread INTEGER NOT NULL DEFAULT 0, last_at TEXT NOT NULL, snippet TEXT NOT NULL DEFAULT '', can_reply INTEGER NOT NULL DEFAULT 0, UNIQUE(marketplace, external_id));
CREATE TABLE messages (id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL REFERENCES conversations(id), external_id TEXT, direction TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'received', UNIQUE(conversation_id, external_id));
CREATE TABLE templates (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);

CREATE TABLE offers (id INTEGER PRIMARY KEY, marketplace TEXT NOT NULL, external_id TEXT, listing_id INTEGER REFERENCES listings(id), item_id INTEGER REFERENCES items(id), buyer TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL, quantity INTEGER NOT NULL DEFAULT 1, counter_amount INTEGER, status TEXT NOT NULL DEFAULT 'pending', message TEXT NOT NULL DEFAULT '', expires_at TEXT, url TEXT, meta TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(marketplace, external_id));
CREATE TABLE offer_events (id INTEGER PRIMARY KEY, offer_id INTEGER NOT NULL REFERENCES offers(id), at TEXT NOT NULL, event TEXT NOT NULL, amount INTEGER, detail TEXT NOT NULL DEFAULT '');

CREATE TABLE jobs (id INTEGER PRIMARY KEY, type TEXT NOT NULL, marketplace TEXT, listing_id INTEGER REFERENCES listings(id), item_id INTEGER REFERENCES items(id), order_id INTEGER REFERENCES orders(id), payload TEXT NOT NULL DEFAULT '{}', dedupe_key TEXT, status TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 5, priority INTEGER NOT NULL DEFAULT 5, run_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, instructions TEXT, url TEXT, last_error TEXT, result TEXT, created_at TEXT NOT NULL);
CREATE UNIQUE INDEX jobs_dedupe ON jobs(dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('queued','running','needs_you','blocked');
CREATE INDEX jobs_status ON jobs(status, run_at);
CREATE TABLE job_log (id INTEGER PRIMARY KEY, job_id INTEGER NOT NULL REFERENCES jobs(id), at TEXT NOT NULL, message TEXT NOT NULL);
CREATE INDEX job_log_j ON job_log(job_id);

CREATE TABLE automations (key TEXT PRIMARY KEY, enabled INTEGER NOT NULL, config TEXT NOT NULL, last_run_at TEXT, next_run_at TEXT);
CREATE TABLE automation_runs (id INTEGER PRIMARY KEY, key TEXT NOT NULL, at TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL, summary TEXT NOT NULL, actions INTEGER NOT NULL DEFAULT 0);
CREATE INDEX automation_runs_k ON automation_runs(key, at);
CREATE TABLE approvals (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, decided_at TEXT);

CREATE TABLE notifications (id INTEGER PRIMARY KEY, category TEXT NOT NULL, priority TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', dedupe_key TEXT, count INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, read_at TEXT, dismissed_at TEXT, snoozed_until TEXT, resolved_at TEXT, delivered TEXT NOT NULL DEFAULT '');
CREATE INDEX notifications_open ON notifications(dismissed_at, resolved_at, updated_at);
CREATE UNIQUE INDEX notifications_dedupe ON notifications(dedupe_key) WHERE dedupe_key IS NOT NULL AND dismissed_at IS NULL AND resolved_at IS NULL;

CREATE TABLE expenses (id INTEGER PRIMARY KEY, date TEXT NOT NULL, category TEXT NOT NULL, amount INTEGER NOT NULL, vendor TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', miles REAL, receipt_file TEXT, receipt_name TEXT, recurring_id INTEGER, recurring_period TEXT, deleted_at TEXT, created_at TEXT NOT NULL, UNIQUE(recurring_id, recurring_period));
CREATE TABLE recurring_expenses (id INTEGER PRIMARY KEY, category TEXT NOT NULL, amount INTEGER NOT NULL, vendor TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', every TEXT NOT NULL DEFAULT 'month', start_date TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);

CREATE TABLE audit_log (id INTEGER PRIMARY KEY, batch TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER, summary TEXT NOT NULL DEFAULT '', before TEXT, after TEXT, undoable INTEGER NOT NULL DEFAULT 0, undone_at TEXT);
CREATE INDEX audit_batch ON audit_log(batch); CREATE INDEX audit_entity ON audit_log(entity, entity_id);
