-- Storefront layout & seasonal campaign presets
CREATE TABLE IF NOT EXISTS storefront_layout (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  config_json TEXT NOT NULL,
  active_preset TEXT NOT NULL DEFAULT 'default',
  updated_at TEXT NOT NULL
);
