-- WhatsApp Notification Control Center + Abandoned Cart & Incomplete Order Recovery

CREATE TABLE IF NOT EXISTS whatsapp_settings (
  id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS whatsapp_logs (
  id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL,
  provider TEXT NOT NULL,
  to_phone_masked TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wa_logs_created ON whatsapp_logs(created_at);

CREATE TABLE IF NOT EXISTS abandoned_carts (
  token TEXT PRIMARY KEY,
  session_key TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  items_json TEXT NOT NULL DEFAULT '[]',
  subtotal INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'PKR',
  status TEXT NOT NULL DEFAULT 'open',
  recovered_order_id TEXT,
  reminded_count INTEGER NOT NULL DEFAULT 0,
  last_reminded_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abandoned_status_updated ON abandoned_carts(status, updated_at);
CREATE INDEX IF NOT EXISTS idx_abandoned_email ON abandoned_carts(email);
CREATE INDEX IF NOT EXISTS idx_abandoned_phone ON abandoned_carts(phone);
