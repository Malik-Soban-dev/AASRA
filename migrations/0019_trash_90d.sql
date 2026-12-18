-- 90-day Trash retention support for Orders
ALTER TABLE orders ADD COLUMN trashed_at TEXT;
ALTER TABLE orders ADD COLUMN pre_trash_status TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_trashed_at ON orders(status, trashed_at);
