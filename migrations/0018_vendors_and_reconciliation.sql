-- Vendor Directory, Buy-on-Order Sourcing Queue, Private Expense Receipts & CSV Reconciliation

CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  contact_name TEXT NOT NULL DEFAULT '',
  whatsapp TEXT NOT NULL DEFAULT '',
  city_market TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT 'bank',
  payment_account TEXT NOT NULL DEFAULT '',
  tax_status TEXT NOT NULL DEFAULT 'cnic',
  tax_id_no TEXT NOT NULL DEFAULT '',
  swap_policy TEXT NOT NULL DEFAULT '',
  lead_days INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE product_costings ADD COLUMN vendor_id TEXT NOT NULL DEFAULT '';
ALTER TABLE product_costings ADD COLUMN vendor_name TEXT NOT NULL DEFAULT '';
ALTER TABLE product_costings ADD COLUMN vendor_sku TEXT NOT NULL DEFAULT '';
ALTER TABLE product_costings ADD COLUMN inbound_pickup_pkr INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS order_sourcing (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL DEFAULT 1,
  vendor_id TEXT NOT NULL DEFAULT '',
  vendor_name TEXT NOT NULL DEFAULT '',
  vendor_sku TEXT NOT NULL DEFAULT '',
  wholesale_cost_pkr INTEGER NOT NULL DEFAULT 0,
  inbound_pickup_pkr INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'to_buy',
  expense_id TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_order_sourcing_order ON order_sourcing(order_id);

CREATE TABLE IF NOT EXISTS expense_receipts (
  id TEXT PRIMARY KEY,
  expense_id TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reconciliation_entries (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  batch_label TEXT NOT NULL DEFAULT '',
  order_id TEXT NOT NULL DEFAULT '',
  tracking_number TEXT NOT NULL DEFAULT '',
  expected_pkr INTEGER NOT NULL DEFAULT 0,
  actual_pkr INTEGER NOT NULL DEFAULT 0,
  variance_pkr INTEGER NOT NULL DEFAULT 0,
  flag TEXT NOT NULL DEFAULT 'ok',
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recon_order ON reconciliation_entries(order_id);
