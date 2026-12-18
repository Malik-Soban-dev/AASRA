-- Real-time product viewer presence tracking for PDP live viewer counter
CREATE TABLE IF NOT EXISTS product_viewers (
  slug TEXT NOT NULL,
  viewer_id TEXT NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (slug, viewer_id)
);

CREATE INDEX IF NOT EXISTS idx_product_viewers_seen ON product_viewers (slug, last_seen);
