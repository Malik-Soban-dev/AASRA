-- Founder Finance, Expense / Karigar Vouchers & FBR Tax Ledger

CREATE TABLE IF NOT EXISTS business_expenses (
  id TEXT PRIMARY KEY,
  expense_date TEXT NOT NULL,
  category TEXT NOT NULL,
  vendor_name TEXT NOT NULL,
  vendor_tax_status TEXT NOT NULL DEFAULT 'cnic',
  vendor_id_no TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT 'bank',
  payment_ref TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  amount_pkr INTEGER NOT NULL,
  deductible_pct INTEGER NOT NULL DEFAULT 100,
  order_id TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL DEFAULT '',
  receipt_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_expenses_date ON business_expenses(expense_date);
CREATE INDEX IF NOT EXISTS idx_expenses_category ON business_expenses(category);

CREATE TABLE IF NOT EXISTS finance_settings (
  id TEXT PRIMARY KEY,
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
