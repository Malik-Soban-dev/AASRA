-- Live catalog overrides and custom products managed from /admin.
-- Rows here overlay (or extend) the build-time catalog from data/products.json.

CREATE TABLE IF NOT EXISTS catalog_products (
  id            TEXT PRIMARY KEY,
  slug          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  gender        TEXT NOT NULL,
  category      TEXT NOT NULL,
  subcategory   TEXT,
  price_pkr     INTEGER NOT NULL,
  description   TEXT,
  fabric        TEXT,
  care          TEXT,
  badge         TEXT,
  visible       INTEGER NOT NULL DEFAULT 1,
  images_json   TEXT NOT NULL DEFAULT '[]',
  variants_json TEXT NOT NULL DEFAULT '[]',
  updated_at    TEXT NOT NULL
);
