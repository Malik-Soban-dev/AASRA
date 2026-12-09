-- Product Reviews & Fit Ratings + Back-in-Stock ("Notify Me") Alerts

CREATE TABLE IF NOT EXISTS product_reviews (
  id TEXT PRIMARY KEY,
  product_slug TEXT NOT NULL,
  author_name TEXT NOT NULL,
  author_email TEXT NOT NULL,
  order_id TEXT NOT NULL DEFAULT '',
  verified_purchase INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  fit TEXT NOT NULL DEFAULT 'true' CHECK (fit IN ('small', 'true', 'large')),
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_reviews_slug_status ON product_reviews(product_slug, status, created_at DESC);

CREATE TABLE IF NOT EXISTS stock_alerts (
  id TEXT PRIMARY KEY,
  product_slug TEXT NOT NULL,
  product_name TEXT NOT NULL DEFAULT '',
  sku TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL,
  contact_phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'notified')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  notified_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_stock_alerts_sku_status ON stock_alerts(sku, status, created_at DESC);
