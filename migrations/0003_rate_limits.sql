-- Worker-side per-IP rate limiting buckets (works on Cloudflare Free plan).
-- Stores 60-second fixed-window counters keyed by "<METHOD>:<PATH>:<IP>".

CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
