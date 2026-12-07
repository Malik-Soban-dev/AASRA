-- Custom and overridden categories/subcategories managed from /admin.
-- Rows here extend or override data/catalog/{women,men}/*.json.

CREATE TABLE IF NOT EXISTS catalog_categories (
  id                 TEXT PRIMARY KEY,
  gender             TEXT NOT NULL,
  category           TEXT NOT NULL,
  label              TEXT NOT NULL,
  subcategories_json TEXT NOT NULL DEFAULT '[]',
  visible            INTEGER NOT NULL DEFAULT 1,
  updated_at         TEXT NOT NULL
);
