-- People: 'admin' looks after Backroom, 'seller' uses it every day with fewer screens.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin';
ALTER TABLE users ADD COLUMN alerts TEXT NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN prefs TEXT NOT NULL DEFAULT '{}';
-- Each person reads and dismisses alerts for themselves, so one can't hide a problem from the other.
CREATE TABLE notification_people (notification_id INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE, user_id INTEGER NOT NULL, read_at TEXT, dismissed_at TEXT, snoozed_until TEXT, PRIMARY KEY (notification_id, user_id));
CREATE TABLE tickets (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, message TEXT NOT NULL, details TEXT NOT NULL DEFAULT '{}', files TEXT NOT NULL DEFAULT '[]', user_id INTEGER, user_name TEXT NOT NULL DEFAULT '', reply_to TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', delivery TEXT NOT NULL DEFAULT 'queued', attempts INTEGER NOT NULL DEFAULT 0, next_try_at TEXT, last_error TEXT, sent_at TEXT, created_at TEXT NOT NULL, closed_at TEXT);
