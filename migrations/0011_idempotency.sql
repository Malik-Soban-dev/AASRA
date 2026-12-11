-- Idempotency guards for checkout session creation (prevents duplicate pending orders & stock holds)
-- and transactional email deduplication (prevents duplicate emails on retries/failover races)
CREATE TABLE IF NOT EXISTS checkout_idempotency (
  key TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  response_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS email_idempotency (
  key TEXT PRIMARY KEY,
  event_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  message_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
