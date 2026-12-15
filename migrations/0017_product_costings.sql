-- Saved Product Value & Margin Rate Sheet

CREATE TABLE IF NOT EXISTS product_costings (
  sku TEXT PRIMARY KEY,
  product_name TEXT NOT NULL,
  sourcing_type TEXT NOT NULL DEFAULT 'inhouse',
  cost_pkr INTEGER NOT NULL DEFAULT 0,
  karigar_pkr INTEGER NOT NULL DEFAULT 0,
  finishing_pkr INTEGER NOT NULL DEFAULT 0,
  packaging_pkr INTEGER NOT NULL DEFAULT 0,
  ads_pkr INTEGER NOT NULL DEFAULT 0,
  courier_charged_pkr INTEGER NOT NULL DEFAULT 0,
  courier_actual_pkr INTEGER NOT NULL DEFAULT 0,
  return_buffer_pct REAL NOT NULL DEFAULT 0,
  vendor_tax_status TEXT NOT NULL DEFAULT 'cnic',
  selling_price_pkr INTEGER NOT NULL DEFAULT 0,
  net_profit_pkr INTEGER NOT NULL DEFAULT 0,
  margin_pct REAL NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
